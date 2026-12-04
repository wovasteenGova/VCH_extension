<script setup lang="ts">
import { useVaDataPasskeyLock } from '../composables/useVaDataPasskeyLock'

defineEmits<{ privacy: [] }>()
const { supported, busy, lockError, unlock } = useVaDataPasskeyLock()
</script>

<template>
  <section class="space-y-3 py-3 text-sm" aria-labelledby="va-data-locked-heading">
    <div class="flex items-start gap-3 rounded-lg border border-default bg-elevated/30 p-3">
      <UIcon name="i-lucide-shield-check" class="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
      <div class="min-w-0 space-y-1">
        <h2 id="va-data-locked-heading" class="font-semibold text-highlighted">Saved VA data is locked</h2>
        <p class="text-muted text-xs leading-relaxed">
          {{ supported
            ? 'Open it with Windows Hello, a device passkey, or a passkey saved in your browser.'
            : 'Passkeys are not available in this browser. To start over, clear local VA data in Data controls.' }}
        </p>
      </div>
    </div>
    <p v-if="lockError" role="alert" class="text-error text-xs">{{ lockError }}</p>
    <UButton v-if="supported" block leading-icon="i-lucide-fingerprint" :loading="busy" @click="unlock">Open with passkey</UButton>
    <p class="text-center text-muted text-xs">
      Lost your passkey? Clear local VA data in
      <button type="button" class="text-primary underline-offset-2 hover:underline" @click="$emit('privacy')">Data controls</button>
      and sync again from VA.gov.
    </p>
  </section>
</template>
