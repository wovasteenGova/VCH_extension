<script setup lang="ts">
import { acceptLocalDataAccess, clearVaDataAndConsent } from '@/shared/privacyConsent'
import type { VaVaultStatus } from '@/shared/vaLocalVault'
import DismissCloseButton from './DismissCloseButton.vue'
import VaCacheUnlock from './VaCacheUnlock.vue'
import { useVaDataPasskeyLock } from '../composables/useVaDataPasskeyLock'

const props = defineProps<{ accepted: boolean, clearDisabled?: boolean, vaultStatus?: VaVaultStatus | null }>()
const emit = defineEmits<{ accepted: [], cleared: [], close: [], locked: [], vaultChanged: [] }>()
const localApproval = ref(false)
const busy = ref(false)
const error = ref('')
const toast = useToast()
const passkey = useVaDataPasskeyLock()
const { ready: passkeyReady, supported: passkeySupported, hasCredential, hidden, busy: passkeyBusy, lockError } = passkey

const passkeyStatus = computed(() => {
  if (!passkeySupported.value) return 'Passkeys are not available in this browser.'
  if (!hasCredential.value) return 'Off. Lock saved VA data with Windows Hello, a device passkey, or a passkey saved in your browser. You open it once after each browser restart.'
  if (hidden.value) return 'On. Saved VA data is locked. Open it with your passkey.'
  return 'On. Saved VA data locks when the browser closes, or when you lock it now.'
})

async function enableLocal() {
  if (!localApproval.value || busy.value) return
  busy.value = true
  try { await acceptLocalDataAccess(); toast.add({ title: 'VA data access enabled', color: 'success' }); emit('accepted') }
  catch { error.value = 'Could not save your choice. Try again.'; toast.add({ title: 'Could not enable VA data access', description: error.value, color: 'error' }) }
  finally { busy.value = false }
}

async function clear() {
  if (busy.value || props.clearDisabled) return
  busy.value = true
  try { await clearVaDataAndConsent(); toast.add({ title: 'Local VA data cleared', description: 'Local access, cloud permissions, and the passkey lock were removed.', color: 'success' }); emit('cleared') }
  catch { error.value = 'Could not clear all data. Try again.'; toast.add({ title: 'Could not clear VA data', description: error.value, color: 'error' }) }
  finally { busy.value = false }
}

async function setUpPasskey() {
  if (await passkey.setup()) {
    toast.add({ title: 'Saved VA data is protected', description: 'After the browser restarts, open it with your passkey.', color: 'success' })
  }
}

async function lockNow() {
  if (await passkey.lock()) emit('locked')
}

async function removePasskey() {
  if (await passkey.remove()) {
    toast.add({ title: 'Passkey lock removed', description: 'Saved VA data opens without a passkey in this browser.', color: 'success' })
  }
}
</script>

<template>
  <section class="space-y-4 py-3 text-sm" aria-labelledby="privacy-heading">
    <div class="flex items-center justify-between gap-2">
      <h2 id="privacy-heading" class="text-base font-semibold text-highlighted">Your VA data and privacy</h2>
      <DismissCloseButton v-if="accepted" label="Close privacy settings" @click="emit('close')" />
    </div>
    <p>With your permission, VCH reads claims, appeals, disability ratings, and profile details from your existing VA.gov session. Opening Letters refreshes your list of claim letters and C&amp;P exam results from VA.gov. The PDFs, which can hold medical details, are sent to VCH only when you select them and import. Profile details can include your name, birth date, phone, service history, and the last four digits of your SSN.</p>
    <p>Saved VA data stays in this browser after it restarts, until you clear it here. To keep others who use this browser from opening it, lock it with a passkey.</p>
    <p>Your VA password and VA session cookies are never sent to VCH. Optional imports use your VCH sign-in to authenticate requests to your account. With sync approval and auto-sync enabled, claims and appeals sync when they change. Ratings and selected PDFs are saved when you choose Save.</p>
    <template v-if="!accepted">
      <div class="space-y-3 rounded-2xl border border-dashed border-default/80 bg-elevated/30 p-3.5">
        <UCheckbox
          v-model="localApproval"
          variant="card"
          class="w-full"
          label="Allow VCH to read my signed-in VA.gov data and cache it in this browser."
          :ui="{
            root: 'w-full cursor-pointer border-0 bg-transparent p-0 shadow-none rounded-xl transition-colors hover:bg-elevated/40',
            label: 'text-sm font-normal text-highlighted cursor-pointer',
            wrapper: 'ms-2.5 min-w-0 flex-1'
          }"
        />
        <a
          href="https://www.veteranscentralhub.com/privacy#vch-web-extension"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-default/60 bg-default/60 px-3 py-2.5 text-sm text-primary underline-offset-2 hover:bg-elevated/50 hover:underline"
        >
          Read the VCH privacy policy
          <UIcon name="i-lucide-external-link" class="size-4 shrink-0 opacity-70" aria-hidden="true" />
        </a>
      </div>
      <UButton :disabled="!localApproval || busy" :loading="busy" @click="enableLocal">Enable VA data access</UButton>
    </template>
    <template v-else>
      <p>Manage your VCH account’s sync approval and auto-sync in VA Profile under Sync Approved.</p>
      <VaCacheUnlock v-if="vaultStatus === 'locked'" @unlocked="emit('vaultChanged')" />
      <section
        v-else-if="passkeyReady"
        class="space-y-2 rounded-lg border border-default bg-elevated/30 p-3"
        aria-labelledby="passkey-lock-heading"
      >
        <h3 id="passkey-lock-heading" class="font-semibold text-highlighted">Passkey lock</h3>
        <p class="text-xs text-muted">{{ passkeyStatus }}</p>
        <p v-if="lockError" role="alert" class="text-xs text-error">{{ lockError }}</p>
        <div v-if="passkeySupported" class="flex flex-wrap items-center gap-2">
          <UButton v-if="!hasCredential" size="sm" leading-icon="i-lucide-fingerprint" :loading="passkeyBusy" :disabled="clearDisabled" @click="setUpPasskey">
            Set up passkey
          </UButton>
          <template v-else>
            <UButton v-if="hidden" size="sm" leading-icon="i-lucide-fingerprint" :loading="passkeyBusy" @click="passkey.unlock">
              Open with passkey
            </UButton>
            <UButton v-else size="sm" color="neutral" variant="outline" icon="i-lucide-lock" :disabled="passkeyBusy || clearDisabled" @click="lockNow">
              Lock now
            </UButton>
            <UButton size="sm" color="neutral" variant="ghost" :disabled="passkeyBusy || clearDisabled" @click="removePasskey">
              Remove passkey
            </UButton>
          </template>
        </div>
      </section>
      <div class="flex flex-wrap items-center gap-2">
        <UButton color="error" variant="outline" class="inline-flex" :loading="busy" :disabled="clearDisabled" @click="clear">
          Clear local VA data and revoke access
        </UButton>
      </div>
      <p class="text-xs text-muted">Clearing here removes cached VA data, the passkey lock, and permissions from this extension. Delete imported documents and cloud data separately in your VCH account. Theme and display preferences are preserved.</p>
    </template>
    <p v-if="error" role="alert" class="text-error">{{ error }}</p>
    <a
      v-if="accepted"
      href="https://www.veteranscentralhub.com/privacy#vch-web-extension"
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-default/60 bg-elevated/25 px-3 py-2.5 text-sm text-primary underline-offset-2 hover:bg-elevated/40 hover:underline"
    >
      Read the VCH privacy policy
      <UIcon name="i-lucide-external-link" class="size-4 shrink-0 opacity-70" aria-hidden="true" />
    </a>
    <p class="text-xs text-muted">Not affiliated with or endorsed by the U.S. Department of Veterans Affairs.</p>
  </section>
</template>
