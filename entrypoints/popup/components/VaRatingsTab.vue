<script setup lang="ts">
import { buildClaimBuilderVaImportPayload } from '@/shared/claimBuilderVaImport'
import { VA_DISABILITY_RATING_PAGE } from '@/shared/vaEndpoints'
import { openVaSignIn } from '@/shared/vaSignInNavigation'
import { fetchVaRatedDisabilities, formatVaDate } from '@/shared/vaClient'
import { parseVaRatingsResponse, sortRatingsByPercent, type ParsedVaRating } from '@/shared/vaRatingParse'
import type { ParsedVaUserProfileForImport } from '@/shared/vaUserProfileParse'
import { refreshVaProfileForImport } from '@/shared/vaUserProfileFetch'
import { buildVaImportPreviewItems } from '@/shared/vaImportPreview'
import { checkVaCacheEpoch, isRecentVaDeviceSync, readVaDeviceCache, saveVaRatingsCache, subscribeVaDeviceCache, VA_CACHE_OWNER_KEY, type VaDeviceCache } from '@/shared/vaDeviceCache'
import { assessRatingsAvailability, type RatingsAvailability } from '@/shared/ratingsAvailability'
import { isVaVerifyAccountError } from '@/shared/vaRequest'
import VaStaleSyncBanner from './VaStaleSyncBanner.vue'
import VaVerifyAccountCopy from './VaVerifyAccountCopy.vue'

const props = defineProps<{ active: boolean }>()

// VA's 2027 base rates (effective December 1, 2026) for a veteran without dependents.
// https://www.va.gov/disability/compensation-rates/veteran-rates/
const baseMonthlyRate2027: Readonly<Record<number, number | undefined>> = {
  0: 0,
  10: 186.92,
  20: 369.50,
  30: 572.36,
  40: 824.49,
  50: 1173.68,
  60: 1486.68,
  70: 1873.55,
  80: 2177.83,
  90: 2447.34,
  100: 4080.37
}
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const toast = useToast()
const loading = ref(false)
/** True while fetching from VA.gov in the background (refresh button); main list shows cache first. */
const ratingsSyncing = ref(false)
const error = ref<string | null>(null)
const isStale = ref(false)
const lastSyncedAt = ref<string | null>(null)
const rows = ref<ParsedVaRating[]>([])
const combinedRating = ref<number | null>(null)
const combinedEffectiveDate = ref<string | undefined>()
const vaConnected = ref(false)
const importProfilePreview = ref<ParsedVaUserProfileForImport | null>(null)
const gateChecking = ref(true)
const profileRefreshing = ref(false)
const manualRefresh = ref(false)
const ratingsGate = ref<RatingsAvailability>({
  available: false,
  reason: 'va_sign_in',
  message: 'Sign in to VA.gov to view your disability ratings.'
})

// Saved data as a whole can be hidden with a passkey (App.vue); ratings show whenever VA data is open.
const canShowRatingsBody = computed(() => ratingsGate.value.available)

const gateMessage = computed(() => {
  if (ratingsGate.value.available) return ''
  return ratingsGate.value.message
})

const gateVerifyAccountError = computed(() =>
  !ratingsGate.value.available && ratingsGate.value.reason === 'va_verify'
)

const gateHeading = computed(() => {
  if (gateVerifyAccountError.value) return 'Could not confirm your VA.gov session'
  return 'VA ratings required first'
})

const ratingsVerifyAccountError = computed(() => isVaVerifyAccountError(error.value))

const emptyUnlockedMessage = computed(() => {
  if (error.value) return error.value
  return 'No disability ratings loaded. Open your disability rating on VA.gov, then refresh here.'
})

const hasRatingsData = computed(() => combinedRating.value != null || rows.value.length > 0)
const monthlyEstimate = computed(() => {
  const rate = combinedRating.value == null ? undefined : baseMonthlyRate2027[combinedRating.value]
  return rate === undefined ? null : usd.format(rate)
})

const importPreviewItems = computed(() => buildVaImportPreviewItems({
  combinedRating: combinedRating.value,
  combinedEffectiveDate: combinedEffectiveDate.value,
  rows: rows.value,
  profile: importProfilePreview.value
}))

const currentImportPayload = computed(() => buildClaimBuilderVaImportPayload({
  combinedRating: combinedRating.value,
  combinedEffectiveDate: combinedEffectiveDate.value,
  rows: rows.value,
  profile: importProfilePreview.value
}))

let displayGeneration = 0

async function refreshImportProfilePreview() {
  if (profileRefreshing.value) return
  const generation = displayGeneration
  profileRefreshing.value = true
  try {
    const profile = await refreshVaProfileForImport()
    if (canShowRatingsBody.value && generation === displayGeneration) importProfilePreview.value = profile
  } catch {
    // The saved profile remains available when a background refresh fails.
  } finally {
    if (generation === displayGeneration) profileRefreshing.value = false
  }
}

async function refreshRatingsAndProfile() {
  if (ratingsSyncing.value) return
  manualRefresh.value = true
  void refreshImportProfilePreview()
  try {
    const refreshed = await loadRatings()
    toast.add(refreshed
      ? { title: 'VA ratings refreshed', color: 'success' }
      : { title: 'Could not refresh VA ratings', description: error.value ?? 'Showing previously saved ratings.', color: 'warning' })
  } finally {
    manualRefresh.value = false
  }
}

async function refreshRatingsGate() {
  gateChecking.value = true
  try {
    ratingsGate.value = await assessRatingsAvailability()
    vaConnected.value = ratingsGate.value.available && ratingsGate.value.source === 'live'
  } catch {
    ratingsGate.value = { available: false, reason: 'fetch_failed', message: 'Could not check your VA ratings right now.' }
  } finally {
    gateChecking.value = false
  }
}

function applyRatings(ratings: VaDeviceCache['ratings'], syncedAt: string | null) {
  combinedRating.value = ratings?.combinedRating ?? null
  combinedEffectiveDate.value = ratings?.combinedEffectiveDate
  rows.value = sortRatingsByPercent(ratings?.rows ?? [])
  lastSyncedAt.value = ratings?.fetchedAt ?? syncedAt
}

async function loadRatings() {
  if (!canShowRatingsBody.value || ratingsSyncing.value) return false
  const generation = displayGeneration
  error.value = null
  ratingsSyncing.value = true
  loading.value = !hasRatingsData.value

  try {
    const response = await fetchVaRatedDisabilities()
    if (!canShowRatingsBody.value || generation !== displayGeneration) return false
    if (!response.ok) {
      vaConnected.value = false
      isStale.value = hasRatingsData.value
      if (!hasRatingsData.value) error.value = response.error
      return false
    }

    const summary = parseVaRatingsResponse(response.data)
    if (response.ownerEpoch && !await checkVaCacheEpoch(response.ownerEpoch)) return false
    if (!canShowRatingsBody.value || generation !== displayGeneration) return false
    vaConnected.value = true
    isStale.value = false
    const ratings = {
      combinedRating: summary.combinedRating,
      combinedEffectiveDate: summary.combinedEffectiveDate,
      rows: summary.ratings,
      fetchedAt: new Date().toISOString()
    }
    applyRatings(ratings, null)
    if (response.ownerEpoch) await saveVaRatingsCache(ratings, response.ownerEpoch)
    return true
  } catch {
    if (generation === displayGeneration) {
      isStale.value = hasRatingsData.value
      if (!hasRatingsData.value) error.value = 'Could not read VA ratings.'
    }
    return false
  } finally {
    if (generation === displayGeneration) {
      ratingsSyncing.value = false
      loading.value = false
    }
  }
}

function openVaDisabilityRating() {
  void browser.tabs.create({ url: VA_DISABILITY_RATING_PAGE })
}

function clearRatingsDisplay() {
  displayGeneration++
  error.value = null
  isStale.value = false
  loading.value = false
  ratingsSyncing.value = false
  profileRefreshing.value = false
  applyRatings(null, null)
  importProfilePreview.value = null
}

watch(canShowRatingsBody, (show) => {
  if (!show) clearRatingsDisplay()
}, { flush: 'sync' })

watch([canShowRatingsBody, () => props.active], async ([showBody, active]) => {
  if (!showBody || !active) return
  const generation = displayGeneration
  const cache = await readVaDeviceCache()
  if (!canShowRatingsBody.value || generation !== displayGeneration) return
  if (cache.ratings && !hasRatingsData.value) applyRatings(cache.ratings, cache.lastSyncedAt)
  importProfilePreview.value ??= cache.profile
  const fresh = isRecentVaDeviceSync(cache.ratings?.fetchedAt)
  if (!fresh || !importProfilePreview.value) void refreshImportProfilePreview()
  if (!fresh || !hasRatingsData.value) void loadRatings()
})

onMounted(async () => {
  const stop = subscribeVaDeviceCache((cache) => {
    if (!cache.ratings || cache.ratings.fetchedAt === lastSyncedAt.value) return
    ratingsGate.value = { available: true, source: 'cache' }
    if (canShowRatingsBody.value) {
      applyRatings(cache.ratings, cache.lastSyncedAt)
      isStale.value = false
    }
  })
  const onStorage = (changes: Record<string, Browser.storage.StorageChange>, area: string) => {
    if (area !== 'local' && area !== 'session') return
    if (changes[VA_CACHE_OWNER_KEY]) {
      clearRatingsDisplay()
      if (!gateChecking.value) void refreshRatingsGate()
    }
  }
  browser.storage.onChanged.addListener(onStorage)
  onUnmounted(() => {
    stop()
    browser.storage.onChanged.removeListener(onStorage)
  })
  await refreshRatingsGate()
})

const ready = computed(() => canShowRatingsBody.value && hasRatingsData.value)
defineExpose({ ready, previewItems: importPreviewItems, payload: currentImportPayload })
</script>

<template>
  <div class="flex flex-col gap-3 pb-1">
    <div class="flex items-center justify-between gap-2">
      <p class="min-w-0 flex-1 font-medium text-sm text-highlighted">
        Rated disabilities
      </p>
      <div class="flex shrink-0 items-center gap-1">
        <UButton
          v-if="canShowRatingsBody"
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-refresh-cw"
          :loading="manualRefresh"
          :disabled="ratingsSyncing"
          aria-label="Refresh ratings"
          @click="refreshRatingsAndProfile"
        />
      </div>
    </div>

    <div
      v-if="gateChecking"
      class="flex items-center justify-center py-10"
    >
      <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-primary" />
    </div>

    <div
      v-else-if="!ratingsGate.available"
      class="space-y-3 rounded-2xl border border-warning/30 bg-warning/10 p-4"
    >
      <div class="flex items-start gap-3">
        <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-5 shrink-0 text-warning" />
        <div class="min-w-0 space-y-1">
          <p class="font-medium text-sm text-highlighted">
            {{ gateHeading }}
          </p>
          <p v-if="gateVerifyAccountError" class="text-muted text-xs leading-relaxed">
            <VaVerifyAccountCopy variant="alert" />
          </p>
          <p v-else class="text-muted text-xs leading-relaxed">
            {{ gateMessage }}
          </p>
        </div>
      </div>

      <div class="flex flex-col gap-2">
        <UButton
          v-if="!ratingsGate.available && ratingsGate.reason === 'va_sign_in'"
          block
          size="md"
          color="primary"
          label="Sign in to VA.gov"
          @click="openVaSignIn"
        />
        <UButton
          v-if="!ratingsGate.available && ratingsGate.reason === 'no_ratings'"
          block
          size="md"
          color="primary"
          label="Open disability rating"
          @click="openVaDisabilityRating"
        />
        <UButton
          v-if="gateVerifyAccountError"
          block
          size="md"
          color="primary"
          label="Sign in to VA.gov"
          @click="openVaSignIn"
        />
        <UButton
          block
          size="md"
          color="neutral"
          variant="outline"
          icon="i-lucide-refresh-cw"
          label="Check again"
          @click="refreshRatingsGate"
        />
      </div>
    </div>

    <template v-if="canShowRatingsBody">
      <VaStaleSyncBanner
        v-if="isStale"
        :last-synced-at="lastSyncedAt"
        @sign-in="openVaSignIn"
      />

      <UAlert
        v-if="error && !hasRatingsData"
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        :title="ratingsVerifyAccountError ? undefined : error"
        :description="ratingsVerifyAccountError ? undefined : 'Open your disability rating on VA.gov in this browser, then refresh here.'"
      >
        <template v-if="ratingsVerifyAccountError" #title>
          <VaVerifyAccountCopy variant="alert" />
        </template>
        <template v-if="ratingsVerifyAccountError" #description>
          <VaVerifyAccountCopy />
        </template>
        <template #actions>
          <UButton
            size="sm"
            color="primary"
            variant="soft"
            icon="i-lucide-refresh-cw"
            label="Refresh"
            :loading="ratingsSyncing"
            @click="refreshRatingsAndProfile"
          />
          <UButton size="sm" color="neutral" variant="outline" label="Sign in to VA.gov" @click="openVaSignIn" />
          <UButton size="sm" color="neutral" variant="ghost" label="Open disability rating" @click="openVaDisabilityRating" />
        </template>
      </UAlert>

      <div v-if="loading && !hasRatingsData" class="flex items-center justify-center py-12">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-primary" />
      </div>

      <div
        v-else-if="!hasRatingsData && !isStale"
        class="space-y-3 rounded-lg border border-dashed border-default p-4"
      >
        <div class="space-y-1 text-center">
          <p class="font-medium text-sm text-highlighted">
            No ratings to show
          </p>
          <p class="text-muted text-xs leading-relaxed">
            {{ emptyUnlockedMessage }}
          </p>
        </div>
        <UButton
          v-if="!vaConnected"
          block
          size="md"
          color="primary"
          label="Sign in to VA.gov"
          @click="openVaSignIn"
        />
        <UButton
          block
          size="md"
          :color="vaConnected ? 'primary' : 'neutral'"
          :variant="vaConnected ? 'solid' : 'outline'"
          label="Open disability rating"
          @click="openVaDisabilityRating"
        />
        <UButton
          block
          size="md"
          color="neutral"
          variant="ghost"
          label="Refresh ratings"
          :loading="loading"
          @click="refreshRatingsAndProfile"
        />
      </div>

      <div v-else-if="hasRatingsData || isStale" class="space-y-3">
        <div
          v-if="combinedRating != null"
          class="overflow-hidden rounded-xl border border-primary/25 bg-gradient-to-br from-primary/10 to-default"
        >
          <div class="grid p-3" :class="monthlyEstimate ? 'grid-cols-2' : 'grid-cols-1'">
            <div class="min-w-0 pr-2">
              <p class="text-xs font-medium text-muted">Combined rating</p>
              <p class="mt-1 text-2xl font-semibold leading-tight tabular-nums text-highlighted">{{ combinedRating }}%</p>
              <p v-if="combinedEffectiveDate" class="mt-1 text-xs text-muted">
                Effective {{ formatVaDate(combinedEffectiveDate) }}
              </p>
            </div>
            <div v-if="monthlyEstimate" class="min-w-0 border-s border-default ps-3">
              <p class="text-xs font-medium text-muted">Monthly estimate</p>
              <p class="mt-1 text-2xl font-semibold leading-tight tabular-nums text-highlighted">{{ monthlyEstimate }}</p>
              <p class="mt-1 text-xs text-muted">2027 base rate · no dependents</p>
            </div>
          </div>
          <a
            href="https://www.va.gov/va-payment-history/"
            target="_blank"
            rel="noopener noreferrer"
            class="flex items-center justify-between gap-2 border-t border-default px-3 py-2 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          >
            View VA payment history
            <UIcon name="i-lucide-arrow-up-right" class="size-3.5 shrink-0" />
          </a>
        </div>

        <div v-if="rows.length === 0 && combinedRating == null && isStale" class="space-y-3 rounded-lg border border-dashed border-default p-4 text-center">
          <p class="text-muted text-sm">
            Saved ratings on this device did not include individual conditions. Sign in at VA.gov to refresh.
          </p>
          <UButton block size="md" color="primary" label="Sign in to VA.gov" @click="openVaSignIn" />
        </div>

        <ul v-else-if="rows.length" class="space-y-2">
          <li
            v-for="row in rows"
            :key="row.id"
            class="rounded-2xl border border-default bg-elevated/40 p-3"
          >
            <div class="flex items-start justify-between gap-2">
              <p class="min-w-0 font-medium text-sm text-highlighted">
                {{ row.name }}
              </p>
              <span class="shrink-0 text-xl font-semibold tabular-nums text-primary">
                {{ row.rating != null ? `${row.rating}%` : 'N/A' }}
              </span>
            </div>
            <p v-if="row.decision || row.effectiveDate || row.diagnosticCode" class="mt-1 text-muted text-xs">
              <span v-if="row.decision">{{ row.decision }}</span>
              <span v-if="row.effectiveDate"> · Effective {{ formatVaDate(row.effectiveDate) }}</span>
              <span v-if="row.diagnosticCode"> · DC {{ row.diagnosticCode }}</span>
            </p>
            <UBadge
              class="mt-2"
              :color="row.static === true ? 'success' : 'neutral'"
              size="md"
              variant="soft"
            >
              {{ row.static === true ? 'Static' : row.static === false ? 'Non-static' : 'Static status unavailable' }}
            </UBadge>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>
