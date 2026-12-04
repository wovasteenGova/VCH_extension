import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyVaCacheMutation, establishVaCacheOwner, isRecentVaDeviceSync, readVaDeviceCache, VA_CACHE_OWNER_KEY, VA_DEVICE_CACHE_STORAGE_KEY } from '../shared/vaDeviceCache'
import { bindPendingVaTrackAutoSync, hasLocalDataConsent } from '../shared/privacyConsent'
import { discardLegacyVaVault, prepareVaLocalCache, readVaVaultRecord, readVaVaultStatus, unlockLegacyVaVault, VA_VAULT_CONFIG_KEY } from '../shared/vaLocalVault'

vi.mock('../shared/privacyConsent', () => ({ bindPendingVaTrackAutoSync: vi.fn(), hasLocalDataConsent: vi.fn(async () => true), revokeCloudConsent: vi.fn() }))
let stored: Record<string, unknown>
let session: Record<string, unknown>
const passphrase = 'synthetic-test-passphrase'
const legacyClaim = { id: 'legacy-private-claim', title: 'Legacy claim' }
const receipt = 'vch-va-letter-status:account-a'

function storageArea(data: Record<string, unknown>) {
  return {
    get: vi.fn(async (key: string | string[] | null) => {
      const keys = key === null ? Object.keys(data) : Array.isArray(key) ? key : [key]
      return structuredClone(Object.fromEntries(keys.filter(name => name in data).map(name => [name, data[name]])))
    }),
    remove: vi.fn(async (key: string | string[]) => {
      for (const name of Array.isArray(key) ? key : [key]) delete data[name]
    }),
    set: vi.fn(async (value: Record<string, unknown>) => { Object.assign(data, structuredClone(value)) })
  }
}

function replaceAll(area: Record<string, unknown>, next: Record<string, unknown>) {
  for (const key of Object.keys(area)) delete area[key]
  Object.assign(area, next)
}

/** Encrypts records the way builds before the passkey lock did when a passphrase was set. */
async function legacyPassphraseCopy(records: Record<string, unknown>) {
  const encoder = new TextEncoder()
  const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const secret = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 },
    secret,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  )
  const seal = async (name: string, value: unknown) => {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(name) }, key, encoder.encode(JSON.stringify(value)))
    return { version: 1, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)) }
  }
  const sealed: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(records)) sealed[name] = await seal(name, value)
  sealed[VA_VAULT_CONFIG_KEY] = { id: 'legacy-vault', salt: base64(salt), check: await seal(VA_VAULT_CONFIG_KEY, 'VCH VA cache v1') }
  return sealed
}

beforeEach(() => {
  stored = {
    [VA_CACHE_OWNER_KEY]: { accountId: 'account-a', epoch: 'epoch-a' },
    [VA_DEVICE_CACHE_STORAGE_KEY]: { claims: [legacyClaim], lastSyncedAt: '2026-11-01T12:00:00Z' },
    [receipt]: ['legacy-letter:184']
  }
  session = {}
  vi.mocked(hasLocalDataConsent).mockResolvedValue(true)
  vi.stubGlobal('browser', { storage: { local: storageArea(stored), session: storageArea(session) } })
})

describe('VA cache correctness', () => {
  it('preserves parallel dataset writes through the worker queue', async () => {
    await Promise.all([
      applyVaCacheMutation({ field: 'claims', value: [{ id: 'claim-1', title: 'Claim' }], ownerEpoch: 'epoch-a' }),
      applyVaCacheMutation({ field: 'appeals', value: [{ id: 'appeal-1' }], ownerEpoch: 'epoch-a' }),
      applyVaCacheMutation({ field: 'ratings', value: { combinedRating: 70, rows: [] }, ownerEpoch: 'epoch-a' })
    ])
    const cache = await readVaDeviceCache()
    expect(cache.claims.map(claim => claim.id)).toEqual(expect.arrayContaining(['claim-1', legacyClaim.id]))
    expect(cache.appeals[0]!.id).toBe('appeal-1')
    expect(cache.ratings!.combinedRating).toBe(70)
  })

  it('refuses cache writes after access is revoked', async () => {
    const before = structuredClone(stored)
    vi.mocked(hasLocalDataConsent).mockResolvedValue(false)
    expect(await applyVaCacheMutation({ field: 'claims', value: [{ id: 'private' }] })).toBe(false)
    expect(stored).toEqual(before)
    expect((await readVaDeviceCache()).claims).toEqual([])
  })

  it('rejects malformed mutations and does not treat future cache timestamps as fresh', async () => {
    expect(await applyVaCacheMutation({ field: 'ratings', value: {} })).toBe(false)
    expect(isRecentVaDeviceSync(new Date(Date.now() + 100_000).toISOString())).toBe(false)
    expect(isRecentVaDeviceSync(new Date(Date.now() - 1_000).toISOString())).toBe(true)
  })

  it('clears another veteran’s cache and rejects late writes from that account', async () => {
    const epoch = await establishVaCacheOwner('account-b')
    expect(epoch).toBeTruthy()
    expect(stored[VA_DEVICE_CACHE_STORAGE_KEY]).toBeUndefined()
    expect(stored[receipt]).toBeUndefined()
    expect(await applyVaCacheMutation({ field: 'claims', value: [{ id: 'old-private-claim' }], ownerEpoch: 'epoch-a' })).toBe(false)
    expect(await applyVaCacheMutation({ field: 'claims', value: [{ id: 'new-claim' }], ownerEpoch: epoch })).toBe(true)
    expect((await readVaDeviceCache()).claims.map(row => row.id)).toEqual(['new-claim'])
  })

  it('attaches a pending automatic upload to the VA.gov account it reads', async () => {
    expect(await establishVaCacheOwner('account-a')).toBe('epoch-a')
    expect(bindPendingVaTrackAutoSync).toHaveBeenLastCalledWith('epoch-a')
    replaceAll(stored, {})
    const epoch = await establishVaCacheOwner('account-first')
    expect(epoch).toBeTruthy()
    expect(bindPendingVaTrackAutoSync).toHaveBeenLastCalledWith(epoch)
  })

  it('caches the letter index for its verified VA account without refreshing other datasets', async () => {
    const lastSyncedAt = '2026-11-01T12:00:00Z'
    const value = [{ documentUuid: 'decision', document_type: '184' }]
    expect(await applyVaCacheMutation({ field: 'letters', value, ownerEpoch: 'epoch-a' })).toBe(true)
    expect(await readVaDeviceCache()).toMatchObject({ lastSyncedAt, letters: { rows: value } })
    await establishVaCacheOwner('account-b')
    expect(await applyVaCacheMutation({ field: 'letters', value, ownerEpoch: 'epoch-a' })).toBe(false)
    expect((await readVaDeviceCache()).letters).toBeNull()
  })

  it('keeps saved VA data in local storage, so it is still there after the browser restarts', async () => {
    expect(await readVaVaultStatus()).toBe('ready')
    const letters = [{ documentUuid: 'kept-letter', document_type: '184' }]
    expect(await applyVaCacheMutation({ field: 'letters', value: letters, ownerEpoch: 'epoch-a' })).toBe(true)
    expect(JSON.stringify(stored)).toContain('kept-letter')
    expect(session[VA_DEVICE_CACHE_STORAGE_KEY]).toBeUndefined()

    replaceAll(session, {})
    expect(await readVaDeviceCache()).toMatchObject({ claims: [legacyClaim], letters: { rows: letters } })
    expect(await readVaVaultRecord(receipt)).toEqual(['legacy-letter:184'])
  })

  it('moves VA data an earlier build kept in session storage into local storage', async () => {
    const earlier = structuredClone(stored)
    replaceAll(stored, { theme: 'dark' })
    replaceAll(session, { ...earlier, 'vch-va-vault-unlocked-v1': { id: 'old', key: 'old' } })
    await prepareVaLocalCache()
    expect(session).toEqual({})
    expect(stored).toEqual({ theme: 'dark', ...earlier })
    expect((await readVaDeviceCache()).claims).toEqual([legacyClaim])
  })

  it('unlocks a passphrase copy from an earlier build once, then keeps it without the passphrase', async () => {
    const sealed = await legacyPassphraseCopy(stored)
    // A record sealed under another name cannot be read, so the unlock drops it.
    sealed['vch-va-profile-sync:account-a'] = sealed[receipt]
    replaceAll(stored, sealed)
    expect(await readVaVaultStatus()).toBe('locked')
    expect((await readVaDeviceCache()).claims).toEqual([])
    expect(await applyVaCacheMutation({ field: 'claims', value: [{ id: 'new-claim' }], ownerEpoch: 'epoch-a' })).toBe(false)
    expect(await establishVaCacheOwner('account-b')).toBeNull()

    await expect(unlockLegacyVaVault('incorrect-passphrase')).rejects.toThrow('Check your passphrase')
    expect(stored).toEqual(sealed)

    await unlockLegacyVaVault(passphrase)
    expect(await readVaVaultStatus()).toBe('ready')
    expect(stored[VA_VAULT_CONFIG_KEY]).toBeUndefined()
    expect(stored['vch-va-profile-sync:account-a']).toBeUndefined()
    expect((await readVaDeviceCache()).claims).toEqual([legacyClaim])
    expect(await readVaVaultRecord(receipt)).toEqual(['legacy-letter:184'])
    expect(await applyVaCacheMutation({ field: 'claims', value: [{ id: 'new-claim' }], ownerEpoch: 'epoch-a' })).toBe(true)
  })

  it('starting fresh deletes the passphrase copy and leaves other settings alone', async () => {
    replaceAll(stored, { ...await legacyPassphraseCopy(stored), theme: 'dark' })
    await discardLegacyVaVault()
    expect(stored).toEqual({ theme: 'dark' })
    expect(await readVaVaultStatus()).toBe('ready')
    expect((await readVaDeviceCache()).claims).toEqual([])
  })
})
