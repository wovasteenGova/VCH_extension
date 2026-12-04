<script setup lang="ts">
import DismissCloseButton from './DismissCloseButton.vue'
import { useVaDataPasskeyLock } from '../composables/useVaDataPasskeyLock'

// The parent decides when the offer fits: after VCH and VA.gov are both signed in,
// and when no other card is asking for something.
defineProps<{ available: boolean }>()
const { ready, supported, hasCredential, offerDismissed, busy, lockError, setup, dismissOffer } = useVaDataPasskeyLock()
const toast = useToast()

async function protect() {
  if (await setup()) {
    toast.add({ title: 'Saved VA data is protected', description: 'After the browser restarts, open it with your passkey.', color: 'success' })
  }
}
</script>

<template>
  <section
    v-if="available && ready && supported && !hasCredential && !offerDismissed"
    class="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3"
    aria-labelledby="va-passkey-offer-heading"
  >
    <div class="flex items-start justify-between gap-2">
      <div class="flex min-w-0 items-start gap-3">
        <UIcon name="i-lucide-shield-check" class="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div class="min-w-0 space-y-1">
          <h3 id="va-passkey-offer-heading" class="text-sm font-semibold text-highlighted">Protect saved VA data with a passkey</h3>
          <p class="text-muted text-xs leading-relaxed">
            Your VA data stays saved in this browser. A passkey keeps others who use this browser from opening it. You can set this up later in Data controls.
          </p>
        </div>
      </div>
      <DismissCloseButton label="Dismiss passkey offer" title="Not now" :disabled="busy" @click="dismissOffer" />
    </div>
    <p v-if="lockError" role="alert" class="text-error text-xs">{{ lockError }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <UButton size="sm" leading-icon="i-lucide-fingerprint" :loading="busy" @click="protect">Protect with passkey</UButton>
      <UButton size="sm" color="neutral" variant="ghost" :disabled="busy" @click="dismissOffer">Not now</UButton>
    </div>
  </section>
</template>
