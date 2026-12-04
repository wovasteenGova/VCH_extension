// Saved VA data lives in extension local storage, so it stays after the browser restarts
// or the extension updates. A passkey can hide it (see vaDataPasskeyLock.ts); nothing here encrypts it.
//
// Earlier builds kept it in session storage by default, or encrypted it with a passphrase.
// The passphrase copy stays unreadable ("locked") until the user enters the passphrase once
// or starts fresh; after that the passphrase is not used again.
export const VA_VAULT_CONFIG_KEY = 'vch-va-vault-v1'
/** Held the passphrase key in earlier builds. */
const VA_VAULT_SESSION_KEY = 'vch-va-vault-unlocked-v1'

const PASSPHRASE_CHECK = 'VCH VA cache v1'
const PBKDF2_ITERATIONS = 600_000
const encoder = new TextEncoder()
const decoder = new TextDecoder()

type SealedRecord = { version: 1, iv: string, ciphertext: string }
type VaultConfig = { id: string, salt: string, check: SealedRecord }
/** "locked": a passphrase copy from an earlier build is waiting to be unlocked once. */
export type VaVaultStatus = 'ready' | 'locked'

export function withVaVaultLock<T>(task: () => Promise<T>) {
  return globalThis.navigator?.locks?.request('vch-va-local-vault', task) ?? task()
}

function decode(base64: string) {
  return Uint8Array.from(atob(base64), byte => byte.charCodeAt(0))
}

async function unseal(name: string, value: SealedRecord, key: CryptoKey): Promise<unknown> {
  if (value?.version !== 1 || typeof value.iv !== 'string' || typeof value.ciphertext !== 'string') {
    throw new Error('The saved VA data is in an unsupported format.')
  }
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(value.iv), additionalData: encoder.encode(name) },
    key,
    decode(value.ciphertext)
  )
  return JSON.parse(decoder.decode(clear))
}

async function readConfig() {
  return (await browser.storage.local.get(VA_VAULT_CONFIG_KEY))[VA_VAULT_CONFIG_KEY] as VaultConfig | undefined
}

export async function readVaVaultStatus(): Promise<VaVaultStatus> {
  return await readConfig() ? 'locked' : 'ready'
}

function isVaRecord(name: string) {
  return name === 'vch-va-device-cache-v1' || name === 'vch-va-cache-owner-v1'
    || name.startsWith('vch-va-letter-status:') || name.startsWith('vch-va-profile-sync:')
}

/** Move VA data an earlier build left in session storage into local storage. */
export function prepareVaLocalCache() {
  return withVaVaultLock(async () => {
    await browser.storage.session.remove(VA_VAULT_SESSION_KEY)
    if (await readConfig()) return
    const session = await browser.storage.session.get(null)
    const names = Object.keys(session).filter(isVaRecord)
    if (!names.length) return
    await browser.storage.local.set(Object.fromEntries(names.map(name => [name, session[name]])))
    await browser.storage.session.remove(names)
  })
}

/** Decrypt a passphrase copy from an earlier build once, then keep it without the passphrase. */
export function unlockLegacyVaVault(passphrase: string) {
  return withVaVaultLock(async () => {
    const config = await readConfig()
    if (!config) return
    if (!passphrase || passphrase.length > 1024) throw new Error('Enter your passphrase.')
    const secret = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: decode(config.salt), iterations: PBKDF2_ITERATIONS },
      secret,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    const verified = await unseal(VA_VAULT_CONFIG_KEY, config.check, key).catch(() => null)
    if (verified !== PASSPHRASE_CHECK) throw new Error('Could not unlock saved VA data. Check your passphrase.')
    const local = await browser.storage.local.get(null)
    const names = Object.keys(local).filter(isVaRecord)
    const records: Record<string, unknown> = {}
    for (const name of names) {
      const value = await unseal(name, local[name] as SealedRecord, key).catch(() => undefined)
      if (value !== undefined) records[name] = value
    }
    await browser.storage.local.set(records)
    await browser.storage.local.remove([VA_VAULT_CONFIG_KEY, ...names.filter(name => !(name in records))])
  })
}

/** Start fresh without the passphrase: delete the encrypted copy from an earlier build. */
export function discardLegacyVaVault() {
  return withVaVaultLock(async () => {
    const local = await browser.storage.local.get(null)
    await browser.storage.local.remove([VA_VAULT_CONFIG_KEY, ...Object.keys(local).filter(isVaRecord)])
  })
}

export async function readVaVaultRecord<T>(name: string): Promise<T | undefined> {
  if (await readConfig()) return undefined
  return (await browser.storage.local.get(name))[name] as T | undefined
}

/** Call within withVaVaultLock so a reset cannot race the write. */
export async function writeVaVaultRecord(name: string, value: unknown) {
  if (await readConfig()) return false
  await browser.storage.local.set({ [name]: value })
  return true
}
