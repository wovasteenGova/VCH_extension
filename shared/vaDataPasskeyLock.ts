// Optional passkey lock that hides saved VA data in the popup and from VCH pages until the
// user opens it with Windows Hello, a device passkey, or a passkey saved in the browser.
// It is a viewing gate: the data itself is not encrypted.

/** Kept from the earlier ratings-only lock, so passkeys set up there keep working. */
export const VA_DATA_LOCK_CREDENTIAL_KEY = 'vch_ratings_lock_credential_id'
export const VA_DATA_LOCK_TRANSPORTS_KEY = 'vch_ratings_lock_credential_transports'
/** Set while saved VA data is open. Session storage clears it when the browser closes or the extension reloads. */
export const VA_DATA_UNLOCKED_SESSION_KEY = 'vch-va-passkey-unlocked-v1'
/** Set when the user turns down the passkey offer. Kept from the ratings-only lock's offer. */
export const VA_PASSKEY_OFFER_DISMISSED_KEY = 'vch-va-ratings-passkey-setup-dismissed'

const DEFAULT_PASSKEY_TRANSPORTS: AuthenticatorTransport[] = [
  'internal',
  'hybrid',
  'usb',
  'nfc',
  'ble'
]

export type VaDataLockState = {
  hasCredential: boolean
  unlocked: boolean
  offerDismissed: boolean
}

function extensionRpId() {
  if (typeof window === 'undefined') return 'vch-extension'

  const { protocol, hostname } = window.location
  if (protocol === 'chrome-extension:' || protocol === 'moz-extension:') {
    return hostname
  }

  return hostname || 'localhost'
}

function bufferToBase64url(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64urlToBuffer(value: string) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
  const binary = atob(padded + pad)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

function passkeyErrorMessage(error: unknown, fallback: string) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return 'Passkey prompt was closed or timed out. Try again when ready.'
    }
    if (error.name === 'SecurityError') {
      return 'This browser blocked the passkey request. Try Edge or Chrome, or choose a different passkey option.'
    }
    if (error.name === 'InvalidStateError') {
      return 'A passkey is already set up for this extension.'
    }
    if (error.message) return error.message
  }

  if (error instanceof Error && error.message) return error.message
  return fallback
}

function readCredentialTransports(value: unknown): AuthenticatorTransport[] {
  if (!Array.isArray(value)) return DEFAULT_PASSKEY_TRANSPORTS
  const allowed = new Set<AuthenticatorTransport>(DEFAULT_PASSKEY_TRANSPORTS)
  const transports = value.filter(
    (entry): entry is AuthenticatorTransport =>
      typeof entry === 'string' && allowed.has(entry as AuthenticatorTransport)
  )
  return transports.length ? transports : DEFAULT_PASSKEY_TRANSPORTS
}

function credentialTransports(credential: PublicKeyCredential) {
  const response = credential.response as AuthenticatorAttestationResponse
  if (typeof response.getTransports === 'function') {
    const transports = response.getTransports()
    if (transports.length) return transports
  }
  return DEFAULT_PASSKEY_TRANSPORTS
}

function isCredentialId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function isVaDataPasskeySupported() {
  return typeof PublicKeyCredential !== 'undefined'
    && typeof navigator.credentials?.create === 'function'
    && typeof navigator.credentials?.get === 'function'
}

export async function readVaDataLockState(): Promise<VaDataLockState> {
  const [local, session] = await Promise.all([
    browser.storage.local.get([VA_DATA_LOCK_CREDENTIAL_KEY, VA_PASSKEY_OFFER_DISMISSED_KEY]),
    browser.storage.session.get(VA_DATA_UNLOCKED_SESSION_KEY)
  ])
  return {
    hasCredential: isCredentialId(local[VA_DATA_LOCK_CREDENTIAL_KEY]),
    unlocked: session[VA_DATA_UNLOCKED_SESSION_KEY] === true,
    offerDismissed: local[VA_PASSKEY_OFFER_DISMISSED_KEY] === true
  }
}

/** True when a passkey is set up and saved VA data has not been opened with it since the browser started. */
export async function isVaDataHidden() {
  const state = await readVaDataLockState()
  return state.hasCredential && !state.unlocked
}

function markUnlocked() {
  return browser.storage.session.set({ [VA_DATA_UNLOCKED_SESSION_KEY]: true })
}

export function lockVaData() {
  return browser.storage.session.remove(VA_DATA_UNLOCKED_SESSION_KEY)
}

export function dismissVaPasskeyOffer() {
  return browser.storage.local.set({ [VA_PASSKEY_OFFER_DISMISSED_KEY]: true })
}

export async function registerVaDataPasskey() {
  if (!isVaDataPasskeySupported()) {
    throw new Error('Passkeys are not supported in this browser.')
  }

  let credential: PublicKeyCredential | null

  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: {
          name: 'VCH Web Extension',
          id: extensionRpId()
        },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'vch-saved-va-data',
          displayName: 'VCH saved VA data'
        },
        pubKeyCredParams: [
          { alg: -7, type: 'public-key' },
          { alg: -257, type: 'public-key' }
        ],
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'required'
        },
        attestation: 'none',
        timeout: 60_000
      }
    }) as PublicKeyCredential | null
  } catch (error) {
    throw new Error(passkeyErrorMessage(error, 'Could not create a passkey.'))
  }

  if (!credential) {
    throw new Error('Passkey setup was cancelled.')
  }

  await browser.storage.local.set({
    [VA_DATA_LOCK_CREDENTIAL_KEY]: bufferToBase64url(credential.rawId),
    [VA_DATA_LOCK_TRANSPORTS_KEY]: credentialTransports(credential)
  })
  await markUnlocked()
}

async function verifyVaDataPasskey() {
  if (!isVaDataPasskeySupported()) {
    throw new Error('Passkeys are not supported in this browser.')
  }

  const stored = await browser.storage.local.get([
    VA_DATA_LOCK_CREDENTIAL_KEY,
    VA_DATA_LOCK_TRANSPORTS_KEY
  ])
  const credentialId = stored[VA_DATA_LOCK_CREDENTIAL_KEY]
  if (!isCredentialId(credentialId)) {
    throw new Error('Set up a passkey first.')
  }

  let assertion: Credential | null
  try {
    assertion = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: extensionRpId(),
        allowCredentials: [{
          id: base64urlToBuffer(credentialId),
          type: 'public-key',
          transports: readCredentialTransports(stored[VA_DATA_LOCK_TRANSPORTS_KEY])
        }],
        userVerification: 'required',
        timeout: 60_000
      }
    })
  } catch (error) {
    throw new Error(passkeyErrorMessage(error, 'Could not verify your passkey.'))
  }
  if (!assertion) throw new Error('Passkey verification failed.')
}

export async function unlockVaDataWithPasskey() {
  await verifyVaDataPasskey()
  await markUnlocked()
}

/** Asks for the passkey first, so someone else using the browser cannot turn the lock off. */
export async function removeVaDataPasskey() {
  await verifyVaDataPasskey()
  await browser.storage.local.remove([VA_DATA_LOCK_CREDENTIAL_KEY, VA_DATA_LOCK_TRANSPORTS_KEY])
  await lockVaData()
}
