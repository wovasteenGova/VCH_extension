import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissVaPasskeyOffer,
  isVaDataHidden,
  lockVaData,
  readVaDataLockState,
  VA_DATA_LOCK_CREDENTIAL_KEY,
  VA_DATA_UNLOCKED_SESSION_KEY
} from '../shared/vaDataPasskeyLock'

let local: Record<string, unknown>
let session: Record<string, unknown>

function storageArea(data: Record<string, unknown>) {
  return {
    get: vi.fn(async (key: string | string[]) => {
      const keys = Array.isArray(key) ? key : [key]
      return Object.fromEntries(keys.filter(name => name in data).map(name => [name, data[name]]))
    }),
    remove: vi.fn(async (key: string | string[]) => {
      for (const name of Array.isArray(key) ? key : [key]) delete data[name]
    }),
    set: vi.fn(async (value: Record<string, unknown>) => { Object.assign(data, value) })
  }
}

beforeEach(() => {
  local = {}
  session = {}
  vi.stubGlobal('browser', { storage: { local: storageArea(local), session: storageArea(session) } })
})

describe('optional passkey lock for saved VA data', () => {
  it('is off by default, so saved data shows without a passkey', async () => {
    expect(await readVaDataLockState()).toEqual({ hasCredential: false, unlocked: false, offerDismissed: false })
    expect(await isVaDataHidden()).toBe(false)
  })

  it('hides saved data when a passkey is set up until it is opened in this browser session', async () => {
    // Passkeys set up for the earlier ratings-only lock use the same key, so they keep working.
    local[VA_DATA_LOCK_CREDENTIAL_KEY] = 'credential-id'
    expect(await isVaDataHidden()).toBe(true)
    session[VA_DATA_UNLOCKED_SESSION_KEY] = true
    expect(await isVaDataHidden()).toBe(false)
    await lockVaData()
    expect(await isVaDataHidden()).toBe(true)
  })

  it('a browser restart clears the open state, not the passkey', async () => {
    local[VA_DATA_LOCK_CREDENTIAL_KEY] = 'credential-id'
    session[VA_DATA_UNLOCKED_SESSION_KEY] = true
    for (const key of Object.keys(session)) delete session[key]
    expect(await readVaDataLockState()).toMatchObject({ hasCredential: true, unlocked: false })
  })

  it('remembers when the passkey offer is turned down', async () => {
    await dismissVaPasskeyOffer()
    expect((await readVaDataLockState()).offerDismissed).toBe(true)
    expect(await isVaDataHidden()).toBe(false)
  })
})
