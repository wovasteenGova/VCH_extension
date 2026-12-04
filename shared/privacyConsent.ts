import { readHubAccessToken } from './hubSessionRead'
import { withVaVaultLock } from './vaLocalVault'
import { VA_DATA_LOCK_CREDENTIAL_KEY, VA_DATA_LOCK_TRANSPORTS_KEY } from './vaDataPasskeyLock'

export const PRIVACY_CONSENT_KEY = 'vch-privacy-consent-v1'
export const HUB_BOOKMARK_CACHE_KEY = 'vch-hub-bookmarks-v1'
export type CloudScope = 'track' | 'ratings' | 'letters'
/**
 * autoSyncTrackOwnerEpoch: auto-upload claims and appeals from this VA.gov account (its cache owner epoch).
 * autoSyncWhenVaLinked: auto-upload was chosen before any VA.gov account was read in this browser;
 * it attaches to the first one read (see bindPendingVaTrackAutoSync). Nothing uploads until then.
 */
export type VaProfileCloudApproval = { acceptedAt: string, autoSyncTrackOwnerEpoch?: string, autoSyncWhenVaLinked?: true }
type Consent = {
  localAcceptedAt?: string
  cloud?: Partial<Record<CloudScope, { accountId: string, acceptedAt: string }>>
  profileApprovals?: Record<string, string | VaProfileCloudApproval>
}

async function readConsent(): Promise<Consent> {
  const stored = await browser.storage.local.get(PRIVACY_CONSENT_KEY)
  const value = stored[PRIVACY_CONSENT_KEY]
  return value && typeof value === 'object' ? value as Consent : {}
}

function withConsentWrite<T>(write: () => Promise<T>) {
  return globalThis.navigator?.locks?.request('vch-va-consent', write) ?? write()
}

export async function hasLocalDataConsent() {
  try { return Boolean((await readConsent()).localAcceptedAt) } catch { return false }
}

export function acceptLocalDataAccess() {
  return withConsentWrite(async () => {
    const current = await readConsent()
    await browser.storage.local.set({ [PRIVACY_CONSENT_KEY]: { ...current, localAcceptedAt: new Date().toISOString() } })
  })
}

// This is an account binding, not authentication. VCH verifies the token on every import.
async function currentHubAccountId() {
  const token = await readHubAccessToken()
  if (!token) return null
  try {
    const segment = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(segment.padEnd(Math.ceil(segment.length / 4) * 4, '=')))
    return typeof payload.sub === 'string' && payload.sub ? payload.sub : null
  } catch { return null }
}

function profileApproval(consent: Consent, accountId: string): VaProfileCloudApproval | null {
  const stored = consent.profileApprovals?.[accountId]
  const acceptedAt = typeof stored === 'string' ? stored : stored?.acceptedAt
  const time = Date.parse(acceptedAt ?? '')
  if (!consent.localAcceptedAt || !acceptedAt || !(time > 0 && time <= Date.now())) return null
  // Earlier approvals can still authorize manual saves. Auto-sync needs a VA cache owner.
  const ownerEpoch = typeof stored === 'object' ? stored.autoSyncTrackOwnerEpoch : undefined
  if (typeof ownerEpoch === 'string' && ownerEpoch) return { acceptedAt, autoSyncTrackOwnerEpoch: ownerEpoch }
  if (typeof stored === 'object' && stored.autoSyncWhenVaLinked === true) return { acceptedAt, autoSyncWhenVaLinked: true }
  return { acceptedAt }
}

export async function readVaProfileCloudApproval(accountId: string) {
  try {
    if (await currentHubAccountId() === accountId) return profileApproval(await readConsent(), accountId)
  } catch { /* No valid signed-in approval. */ }
  return null
}

export async function hasVaProfileCloudApproval(accountId: string) {
  return Boolean(await readVaProfileCloudApproval(accountId))
}

export async function hasCloudConsent(scope: CloudScope, expectedAccountId?: string) {
  try {
    const consent = await readConsent()
    const accountId = await currentHubAccountId()
    if (!accountId || (expectedAccountId && accountId !== expectedAccountId)) return false
    if (profileApproval(consent, accountId)) return true
    const grant = consent.cloud?.[scope]
    const age = grant ? Date.now() - Date.parse(grant.acceptedAt) : NaN
    return Boolean(consent.localAcceptedAt && grant?.accountId === accountId && age >= 0 && age < 30 * 24 * 60 * 60 * 1000)
  } catch { return false }
}

function updateAccountApproval(
  expectedAccountId: string,
  update: (consent: Consent) => Consent
) {
  return withConsentWrite(async () => {
    const accountId = await currentHubAccountId()
    const consent = await readConsent()
    if (!accountId || !consent.localAcceptedAt) throw new Error('Enable VA data access and sign in to VCH first.')
    if (expectedAccountId !== accountId) throw new Error('Your VCH account changed. Review the destination account and approve again.')
    const next = update(consent)
    if (next !== consent) await browser.storage.local.set({ [PRIVACY_CONSENT_KEY]: next })
  })
}

/** Called only when the user clicks Approve sync in VA Profile. */
export function approveVaProfileCloudSave(accountId: string) {
  return updateAccountApproval(accountId, consent => {
    if (profileApproval(consent, accountId)) return consent
    return {
      ...consent,
      profileApprovals: {
        ...consent.profileApprovals,
        [accountId]: { acceptedAt: new Date().toISOString() }
      }
    }
  })
}

/** ownerEpoch: the VA.gov account to upload from; 'when-linked': the first one read in this browser; null: off. */
export function setVaProfileTrackAutoSync(accountId: string, ownerEpoch: string | 'when-linked' | null) {
  return updateAccountApproval(accountId, consent => {
    const approval = profileApproval(consent, accountId)
    if (!approval) throw new Error('Approve sync for this account first.')
    const { acceptedAt } = approval
    const next: VaProfileCloudApproval = ownerEpoch === 'when-linked'
      ? { acceptedAt, autoSyncWhenVaLinked: true }
      : ownerEpoch ? { acceptedAt, autoSyncTrackOwnerEpoch: ownerEpoch } : { acceptedAt }
    if (approval.autoSyncTrackOwnerEpoch === next.autoSyncTrackOwnerEpoch
      && approval.autoSyncWhenVaLinked === next.autoSyncWhenVaLinked) return consent
    return { ...consent, profileApprovals: { ...consent.profileApprovals, [accountId]: next } }
  })
}

/**
 * Attach auto-upload chosen before VA.gov sign-in to the VA.gov account just read. Safe for the
 * first account only: a different VA.gov account later clears the cache and revokes every approval.
 */
export function bindPendingVaTrackAutoSync(ownerEpoch: string) {
  return withConsentWrite(async () => {
    const consent = await readConsent()
    const approvals = { ...consent.profileApprovals }
    let changed = false
    for (const accountId of Object.keys(approvals)) {
      const approval = profileApproval(consent, accountId)
      if (!approval?.autoSyncWhenVaLinked) continue
      approvals[accountId] = { acceptedAt: approval.acceptedAt, autoSyncTrackOwnerEpoch: ownerEpoch }
      changed = true
    }
    if (changed) await browser.storage.local.set({ [PRIVACY_CONSENT_KEY]: { ...consent, profileApprovals: approvals } })
  })
}

export function revokeVaProfileCloudApproval(accountId: string) {
  return updateAccountApproval(accountId, consent => {
    const profileApprovals = { ...consent.profileApprovals }
    delete profileApprovals[accountId]
    const cloud = { ...consent.cloud }
    for (const scope of ['track', 'ratings', 'letters'] as const) {
      if (cloud[scope]?.accountId === accountId) delete cloud[scope]
    }
    return { ...consent, profileApprovals, cloud }
  })
}

export function revokeCloudConsent() {
  return withConsentWrite(async () => {
    const consent = await readConsent()
    await browser.storage.local.set({ [PRIVACY_CONSENT_KEY]: { ...consent, cloud: {}, profileApprovals: {} } })
  })
}

export function clearVaDataAndConsent() {
  return withVaVaultLock(() => withConsentWrite(async () => {
    // Revoke before removing data so an in-flight refresh cannot silently refill the cache.
    await browser.storage.local.remove(PRIVACY_CONSENT_KEY)
    const stored = await browser.storage.local.get(null)
    await browser.storage.local.remove(Object.keys(stored).filter(key => key.startsWith('vch-va-') || key === HUB_BOOKMARK_CACHE_KEY
      || key === VA_DATA_LOCK_CREDENTIAL_KEY || key === VA_DATA_LOCK_TRANSPORTS_KEY))
    await browser.storage.session?.clear()
  }))
}
