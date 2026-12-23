<script setup lang="ts">
import DismissCloseButton from './DismissCloseButton.vue'
import VaRatingsTab from './VaRatingsTab.vue'
import VaDecisionLettersTab from './VaDecisionLettersTab.vue'
import VaPasskeyOffer from './VaPasskeyOffer.vue'
import { useVaDataPasskeyLock } from '../composables/useVaDataPasskeyLock'
import { readHubSession } from '@/shared/hubSessionRead'
import { openHubSignIn } from '@/shared/connectionStatus'
import { describeVaProfileImport, readVaProfileSyncState, saveVaProfileToVch, VA_PROFILE_SYNC_STATE_PREFIX } from '@/shared/vaProfileImport'
import {
  approveVaProfileCloudSave,
  readVaProfileCloudApproval,
  revokeVaProfileCloudApproval,
  setVaProfileTrackAutoSync,
  PRIVACY_CONSENT_KEY,
  type VaProfileCloudApproval
} from '@/shared/privacyConsent'
import { readVaTrackBridgeCachePayload, type VaTrackBridgeCachePayload } from '@/shared/vaTrackBridgeCache'
import { checkVaCacheEpoch, formatLastSynced, readVaCacheOwnerEpoch, subscribeVaDeviceCache } from '@/shared/vaDeviceCache'

const props = defineProps<{ active: boolean, tracking?: boolean, trackAfterSave?: boolean }>()
const emit = defineEmits<{ privacy: [], saving: [busy: boolean], track: [] }>()
const profileTabs = [
  { label: 'Ratings', value: 'ratings', slot: 'ratings', labelIcon: 'i-lucide-percent' },
  { label: 'Letters', value: 'letters', slot: 'letters', labelIcon: 'i-lucide-file-text' }
]
const activeProfileTab = ref('ratings')
const ratings = ref<InstanceType<typeof VaRatingsTab> | null>(null)
const letters = ref<InstanceType<typeof VaDecisionLettersTab> | null>(null)
const approval = ref<VaProfileCloudApproval | null>(null)
const approvalCardOpen = ref<boolean | null>(null)
const approvalCard = ref<HTMLElement | null>(null)
const importAfterApproval = ref(false)
const updatingApproval = ref(false)
const lastSyncedAt = ref<string | null>(null)
const importedLetterKeys = ref<string[]>([])
const includeTrack = ref(true)
/** The auto-upload choice made before approving; applied right after the first save. */
const autoSyncChoice = ref(false)
const track = shallowRef<VaTrackBridgeCachePayload | null>(null)
const trackOwnerEpoch = ref<string | null>(null)
const saving = ref(false)
const syncBusy = computed(() => saving.value || props.tracking || updatingApproval.value)
const accountId = ref<string | null>(null)
const accountLabel = ref('Checking VCH account…')
const accountReady = ref(false)
const previewOpen = ref(false)
const feedback = ref('')
const feedbackColor = ref<'success' | 'warning' | 'error'>('success')
const toast = useToast()
const passkey = useVaDataPasskeyLock()
const { hasCredential: passkeySet, busy: passkeyBusy } = passkey

const ratingsReady = computed(() => ratings.value?.ready === true)
const previewItems = computed(() => ratingsReady.value ? ratings.value?.previewItems ?? [] : [])
const selectedLetters = computed(() => {
  const exposed = letters.value?.selectedLetters
  return Array.isArray(exposed) ? exposed : []
})

function letterRowsForImport() {
  const snap = letters.value?.selectedLetterRowsForImport?.()
  if (Array.isArray(snap) && snap.length) return snap
  return JSON.parse(JSON.stringify(selectedLetters.value)) as NonNullable<typeof snap>
}
const hasTrack = computed(() => Boolean(track.value && (track.value.claims.length || track.value.appeals.length)))
const trackSummary = computed(() => {
  const claims = track.value?.claims.length ?? 0
  const appeals = track.value?.appeals.length ?? 0
  return `${claims} claim${claims === 1 ? '' : 's'} and ${appeals} appeal${appeals === 1 ? '' : 's'}`
})
const canSave = computed(() => Boolean(accountId.value && ((includeTrack.value && hasTrack.value) || ratingsReady.value || selectedLetters.value.length)))
const showApprovalCard = computed(() => approvalCardOpen.value ?? !approval.value)
// Offer the passkey once VCH is signed in and a VA.gov account has been read in this
// browser (it sets the cache owner), and only after the sync card is out of the way.
const passkeyOfferReady = computed(() => Boolean(accountId.value && trackOwnerEpoch.value) && !showApprovalCard.value)
const lastSyncLabel = computed(() => formatLastSynced(lastSyncedAt.value))
const autoSyncChecked = computed(() => approval.value
  ? approval.value.autoSyncWhenVaLinked === true
    || Boolean(trackOwnerEpoch.value && approval.value.autoSyncTrackOwnerEpoch === trackOwnerEpoch.value)
  : autoSyncChoice.value)
const autoSyncDescription = computed(() => trackOwnerEpoch.value
  ? 'Send changes from this VA.gov account to the VCH account shown above. Ratings and letters require a manual save.'
  : 'Starts when you sign in to VA.gov in this browser: claims and appeals from that account go to the VCH account shown above. Ratings and letters require a manual save.')
const approveLabel = computed(() => {
  if (importAfterApproval.value && selectedLetters.value.length) return 'Approve and import selected'
  if (props.trackAfterSave && hasTrack.value) return 'Approve and open Claim Tracker'
  return canSave.value ? 'Approve and save to my VCH account' : 'Approve sync'
})
const lastSaveTitle = ref<string | null>(null)

const syncFlash = computed(() => {
  if (!feedback.value) return null
  return {
    title: lastSaveTitle.value,
    text: feedback.value,
    color: feedbackColor.value
  }
})

function clearSyncFlash() {
  feedback.value = ''
  lastSaveTitle.value = null
}

function syncStatusColorClass(color: 'success' | 'warning' | 'error') {
  return color === 'success' ? 'text-success' : color === 'warning' ? 'text-warning' : 'text-error'
}

let accountRefresh = 0
async function refreshAccount() {
  const generation = ++accountRefresh
  const session = await readHubSession()
  const currentApproval = session.accountId ? await readVaProfileCloudApproval(session.accountId) : null
  const syncState = session.accountId ? await readVaProfileSyncState(session.accountId) : null
  if (generation !== accountRefresh) return
  if (accountId.value !== session.accountId) {
    if (accountReady.value) approvalCardOpen.value = null
    if (accountId.value) importAfterApproval.value = false
    clearSyncFlash()
  }
  approval.value = currentApproval
  lastSyncedAt.value = syncState?.lastSyncedAt ?? null
  importedLetterKeys.value = syncState?.importedLetterKeys ?? []
  accountId.value = session.accountId
  accountLabel.value = session.connected ? `VCH account: ${session.label}` : 'Sign in to VCH in this browser to save VA data.'
  accountReady.value = true
}

async function refreshTrack() {
  trackOwnerEpoch.value = await readVaCacheOwnerEpoch()
  track.value = await readVaTrackBridgeCachePayload()
}

onMounted(() => {
  void refreshAccount()
  void refreshTrack()
  const stop = subscribeVaDeviceCache(() => { void refreshTrack() })
  const onSyncSettingsChanged = (changes: Record<string, unknown>, area: string) => {
    if ((area === 'local' || area === 'session') && !updatingApproval.value
      && (PRIVACY_CONSENT_KEY in changes || (VA_PROFILE_SYNC_STATE_PREFIX + accountId.value) in changes)) {
      void refreshAccount()
    }
  }
  browser.storage.onChanged.addListener(onSyncSettingsChanged)
  onUnmounted(() => {
    stop()
    browser.storage.onChanged.removeListener(onSyncSettingsChanged)
  })
})

watch(() => props.active, active => {
  if (active) void refreshAccount()
})

watch(() => props.trackAfterSave, async (requested) => {
  if (!requested) return
  importAfterApproval.value = false
  await Promise.all([refreshAccount(), refreshTrack()])
  if (!props.trackAfterSave) return
  // Sync is already approved for this VCH account: save claims and appeals and open
  // Claim Tracker without asking again. The card opens only to approve or to show an error.
  if (approval.value && hasTrack.value && await save('track')) return
  openApprovalCard()
})

function openApprovalCard() {
  approvalCardOpen.value = true
  void nextTick(() => approvalCard.value?.scrollIntoView({ block: 'start' }))
}

function dismissApprovalCard() {
  importAfterApproval.value = false
  approvalCardOpen.value = false
  clearSyncFlash()
  void nextTick(() => document.getElementById('va-profile-sync-toggle')?.focus())
}

async function updateApproval(action: (accountId: string) => Promise<void>) {
  if (!accountId.value || syncBusy.value) return false
  updatingApproval.value = true
  feedback.value = ''
  try {
    await action(accountId.value)
    await refreshAccount()
    return true
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : 'Could not update your sync approval.'
    feedbackColor.value = 'error'
    return false
  } finally {
    updatingApproval.value = false
  }
}

// One confirm: approve this VCH account, save what the card lists, then close the card.
async function approveSync() {
  approvalCardOpen.value = true
  const requestedAccount = accountId.value
  const approved = await updateApproval(approveVaProfileCloudSave)
  if (!approved || requestedAccount !== accountId.value) return
  const autoSync = autoSyncChoice.value
  autoSyncChoice.value = false
  if (importAfterApproval.value) {
    importAfterApproval.value = false
    await save('letters')
  } else if (props.trackAfterSave) {
    if (hasTrack.value) await save('track')
  } else if (canSave.value) {
    await save('all')
  } else {
    toast.add({ title: 'Sync approved', description: 'Nothing to send yet. Save from VA Profile once your VA data loads.', color: 'success', duration: 6000 })
    dismissApprovalCard()
  }
  // After the save, so the first upload is not sent twice.
  if (autoSync) await applyAutoSync(true)
}

function importSelectedLetters() {
  if (approval.value) {
    void save('letters')
  } else {
    importAfterApproval.value = true
    openApprovalCard()
  }
}

function applyAutoSync(enabled: boolean) {
  const ownerEpoch = trackOwnerEpoch.value
  return updateApproval(async id => {
    if (!enabled) return setVaProfileTrackAutoSync(id, null)
    // No VA.gov account read in this browser yet: start with the first one that is.
    if (!ownerEpoch) return setVaProfileTrackAutoSync(id, 'when-linked')
    if (!await checkVaCacheEpoch(ownerEpoch)) throw new Error('Refresh your claims on VA.gov before turning on automatic uploads.')
    await setVaProfileTrackAutoSync(id, ownerEpoch)
  })
}

function setAutoSync(enabled: boolean) {
  if (approval.value) void applyAutoSync(enabled)
  else autoSyncChoice.value = enabled
}

async function revokeApproval() {
  if (await updateApproval(revokeVaProfileCloudApproval)) {
    feedback.value = 'Sync approval revoked. Data already saved remains in your VCH account.'
    feedbackColor.value = 'success'
  }
}

/** Resolves true when everything selected was saved. */
async function save(scope: 'all' | 'track' | 'letters' = 'all'): Promise<boolean> {
  const letterBatch = scope === 'track' ? [] : letterRowsForImport()
  const hasSelection = scope === 'letters' ? letterBatch.length > 0 : scope === 'track' ? hasTrack.value : canSave.value
  if (!approval.value || !hasSelection || syncBusy.value) return false
  const destinationAccount = accountId.value
  saving.value = true
  emit('saving', true)
  feedback.value = ''
  const notification = toast.add({ title: 'Saving VA data…', description: 'Keep this window open until saving finishes.', icon: 'i-lucide-loader-circle', ui: { icon: 'animate-spin' }, duration: 0, close: false })
  try {
    const result = await saveVaProfileToVch({
      accountId: destinationAccount,
      track: scope === 'track' || (scope === 'all' && includeTrack.value) ? track.value : null,
      ratings: scope === 'all' && ratingsReady.value && ratings.value ? JSON.parse(JSON.stringify(ratings.value.payload)) : null,
      letters: letterBatch
    }, {
      progress: description => toast.update(notification.id, { description }),
      letter: outcome => {
        if (accountId.value === destinationAccount) letters.value?.recordOutcome(outcome)
      }
    })
    const message = describeVaProfileImport(result)
    feedback.value = message.description
    feedbackColor.value = message.color
    lastSaveTitle.value = message.title
    toast.update(notification.id, {
      title: message.title,
      description: message.description,
      color: message.color,
      icon: message.color === 'success' ? 'i-lucide-circle-check' : 'i-lucide-triangle-alert',
      ui: { icon: '' },
      duration: 8000,
      close: true
    })
    if (message.color === 'success') dismissApprovalCard()
    if (props.trackAfterSave && result.track && message.color === 'success') emit('track')
    return message.color === 'success'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : 'Could not save VA data.'
    feedbackColor.value = 'error'
    toast.update(notification.id, { title: 'Could not save VA data', description: feedback.value, color: 'error', icon: 'i-lucide-circle-alert', ui: { icon: '' }, duration: 6000, close: true })
    return false
  } finally {
    saving.value = false
    emit('saving', false)
    void refreshAccount()
    if (scope !== 'track' && letters.value?.refreshImportStatus) {
      // Server receipt can lag behind uploads; merge keys instead of replacing.
      void new Promise(resolve => setTimeout(resolve, 600)).then(() => letters.value?.refreshImportStatus())
    }
  }
}
</script>

<template>
  <section class="space-y-4 py-2" aria-labelledby="va-profile-heading">
    <div class="flex items-center justify-between gap-2">
      <h2 id="va-profile-heading" class="text-base font-semibold text-highlighted">VA Profile</h2>
      <div class="flex shrink-0 items-center gap-1">
        <UButton
          v-if="approval || !showApprovalCard"
          id="va-profile-sync-toggle"
          size="xs"
          variant="soft"
          :color="approval ? 'success' : 'neutral'"
          :icon="approval ? 'i-lucide-circle-check' : 'i-lucide-cloud-upload'"
          aria-controls="va-profile-sync-card"
          :aria-expanded="showApprovalCard"
          @click="approvalCardOpen = !showApprovalCard"
        >{{ approval ? 'Sync Approved' : 'Set up sync' }}</UButton>
        <UButton
          v-if="passkeySet"
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-lock"
          aria-label="Lock saved VA data"
          title="Lock saved VA data"
          :disabled="syncBusy || passkeyBusy"
          @click="passkey.lock"
        />
        <UButton size="xs" variant="ghost" icon="i-lucide-settings-2" :disabled="updatingApproval" @click="$emit('privacy')">Data controls</UButton>
      </div>
    </div>
    <VaPasskeyOffer :available="passkeyOfferReady" />
    <section v-if="showApprovalCard" id="va-profile-sync-card" ref="approvalCard" class="space-y-3 rounded-lg border border-default bg-elevated/30 p-3" aria-labelledby="save-va-data-heading">
      <div class="flex items-start justify-between gap-2">
        <h3 id="save-va-data-heading" class="text-base font-semibold text-highlighted">Save VA data to your VCH account</h3>
        <DismissCloseButton label="Dismiss sync card" :disabled="updatingApproval" @click="dismissApprovalCard" />
      </div>
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-medium">{{ accountLabel }}</p>
        <UButton size="xs" variant="ghost" icon="i-lucide-refresh-cw" aria-label="Refresh VCH account" :disabled="updatingApproval" @click="refreshAccount" />
      </div>
      <p class="text-xs text-muted">{{ lastSyncLabel ? `Last synced ${lastSyncLabel}` : 'No sync recorded yet' }}</p>
      <div
        v-if="syncFlash"
        role="status"
        class="flex items-start justify-between gap-2 rounded-md border border-default/80 bg-default/60 px-2.5 py-2"
      >
        <div class="min-w-0">
          <p v-if="syncFlash.title" class="text-xs font-semibold text-highlighted">
            {{ syncFlash.title }}
          </p>
          <p class="text-sm leading-snug" :class="syncStatusColorClass(syncFlash.color)">
            {{ syncFlash.text }}
          </p>
        </div>
        <DismissCloseButton label="Dismiss save summary" @click="clearSyncFlash" />
      </div>
      <p v-if="!approval" class="text-sm text-muted">{{ accountId
        ? 'Confirm this is the VCH account you want to send your VA data to. Approving saves what is listed below now, and later saves will not ask again.'
        : 'Confirm this is the VCH account you want to send your VA data to. Approval lets you save claims, appeals, ratings, profile details, and the claim letters and C&P exam results you select.' }}</p>
      <UCheckbox
        v-if="accountId && !trackAfterSave"
        :model-value="autoSyncChecked"
        :disabled="syncBusy"
        label="Automatically upload claims and appeals"
        :description="autoSyncDescription"
        @update:model-value="setAutoSync($event === true)"
      />
      <p v-if="importAfterApproval" class="text-sm font-medium">Import {{ selectedLetters.length }} selected {{ selectedLetters.length === 1 ? 'document' : 'documents' }} after approving.</p>
      <p v-else-if="trackAfterSave" class="text-sm font-medium">Sync your claims and appeals to open Claim Tracker.</p>
      <UCheckbox v-if="accountId && hasTrack && !trackAfterSave" v-model="includeTrack" :disabled="syncBusy" :label="`Include ${trackSummary} in this save`" />
      <p v-if="accountId && !trackAfterSave" class="text-sm">{{ ratingsReady ? 'Ratings and profile included.' : 'Ratings have not loaded from VA.gov yet, so they are not included.' }} {{ selectedLetters.length }} VA document{{ selectedLetters.length === 1 ? '' : 's' }} selected.</p>
      <div v-if="accountId && !trackAfterSave && previewItems.length" class="rounded-md border border-default p-2.5">
        <button type="button" class="flex w-full items-center justify-between text-left text-sm font-medium" :aria-expanded="previewOpen" @click="previewOpen = !previewOpen">
          Will send to your VCH account ({{ previewItems.length }} profile items)
          <UIcon :name="previewOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-4" />
        </button>
        <ul v-if="previewOpen" class="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs text-muted">
          <li v-for="item in previewItems" :key="item.id">{{ item.label }}<span v-if="item.detail">: {{ item.detail }}</span></li>
        </ul>
      </div>
      <UButton v-if="accountId && !approval" block icon="i-lucide-circle-check" :loading="updatingApproval || saving" :disabled="tracking" @click="approveSync">{{ approveLabel }}</UButton>
      <template v-else-if="approval">
        <UButton block icon="i-lucide-cloud-upload" :loading="saving" :disabled="!(trackAfterSave ? hasTrack : canSave) || syncBusy" @click="save(trackAfterSave ? 'track' : 'all')">{{ trackAfterSave ? 'Save and open Claim Tracker' : 'Save to my VCH account' }}</UButton>
        <UButton size="sm" variant="ghost" color="error" :disabled="syncBusy" @click="revokeApproval">Revoke sync approval</UButton>
      </template>
      <UButton v-else-if="accountReady" block variant="outline" @click="openHubSignIn">Sign in to Hub</UButton>
    </section>
    <div class="min-w-0">
      <UTabs
        v-model="activeProfileTab"
        :items="profileTabs"
        :unmount-on-hide="false"
        size="md"
        :ui="{
          list: 'gap-2.5 bg-transparent p-0',
          indicator: 'hidden',
          trigger: 'va-profile-tab-trigger group/profile-tab relative min-h-10 rounded-none border-0 text-base font-semibold data-[state=active]:rounded-3xl data-[state=active]:text-primary',
          label: 'inline-flex items-center gap-2 rounded-2xl px-3 py-1 group-data-[state=active]/profile-tab:bg-primary/15',
          content: 'mt-1.5 focus:outline-none'
        }"
      >
        <template #default="{ item }">
          <UIcon :name="item.labelIcon" class="size-5 shrink-0" aria-hidden="true" />
          {{ item.label }}
        </template>
        <template #ratings>
          <VaRatingsTab ref="ratings" :active="active && activeProfileTab === 'ratings'" />
        </template>
        <template #letters>
          <VaDecisionLettersTab
            ref="letters"
            :active="active && activeProfileTab === 'letters'"
            :account-id="accountId"
            :busy="syncBusy || !accountReady"
            :imported-letter-keys="importedLetterKeys"
            @import="importSelectedLetters"
          />
        </template>
      </UTabs>
    </div>
  </section>
</template>

<style scoped>
/* Draw the strokes separately so the active tab's radius cannot bend them. */
:deep(.va-profile-tab-trigger::before) {
  content: '';
  position: absolute;
  inset: 0;
  border-inline: 1px solid var(--ui-border);
  pointer-events: none;
}

:deep(.va-profile-tab-trigger[data-state='active']::before) {
  border-inline-color: var(--ui-primary);
}
</style>
