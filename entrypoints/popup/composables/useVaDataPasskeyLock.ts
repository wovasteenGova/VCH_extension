import {
  dismissVaPasskeyOffer,
  isVaDataPasskeySupported,
  lockVaData,
  readVaDataLockState,
  registerVaDataPasskey,
  removeVaDataPasskey,
  unlockVaDataWithPasskey,
  VA_DATA_LOCK_CREDENTIAL_KEY,
  VA_DATA_UNLOCKED_SESSION_KEY,
  VA_PASSKEY_OFFER_DISMISSED_KEY
} from '@/shared/vaDataPasskeyLock'

// One shared state for the whole popup, kept in step with storage so another popup
// window, or Data controls, locking or unlocking updates every view.
const ready = ref(false)
const hasCredential = ref(false)
const unlocked = ref(false)
const offerDismissed = ref(false)
const supported = ref(false)
const busy = ref(false)
const lockError = ref<string | null>(null)
const hidden = computed(() => hasCredential.value && !unlocked.value)

let listening = false
async function refresh() {
  const state = await readVaDataLockState()
  hasCredential.value = state.hasCredential
  unlocked.value = state.unlocked
  offerDismissed.value = state.offerDismissed
  ready.value = true
}

function listen() {
  if (listening || !browser.storage?.onChanged?.addListener) return
  listening = true
  browser.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' && (VA_DATA_LOCK_CREDENTIAL_KEY in changes || VA_PASSKEY_OFFER_DISMISSED_KEY in changes))
      || (area === 'session' && VA_DATA_UNLOCKED_SESSION_KEY in changes)) {
      void refresh().catch(() => undefined)
    }
  })
}

async function run(task: () => Promise<void>, fallback: string) {
  if (busy.value) return false
  busy.value = true
  lockError.value = null
  try {
    await task()
    await refresh()
    return true
  } catch (error) {
    lockError.value = error instanceof Error ? error.message : fallback
    return false
  } finally {
    busy.value = false
  }
}

export function useVaDataPasskeyLock() {
  async function init() {
    supported.value = isVaDataPasskeySupported()
    listen()
    await refresh().catch(() => { ready.value = true })
  }

  return {
    ready,
    hasCredential,
    unlocked,
    offerDismissed,
    supported,
    busy,
    lockError,
    hidden,
    init,
    setup: () => run(registerVaDataPasskey, 'Could not set up a passkey.'),
    unlock: () => run(unlockVaDataWithPasskey, 'Could not verify your passkey.'),
    lock: () => run(lockVaData, 'Could not lock saved VA data.'),
    remove: () => run(removeVaDataPasskey, 'Could not remove the passkey lock.'),
    dismissOffer: () => run(dismissVaPasskeyOffer, 'Could not save your choice.')
  }
}
