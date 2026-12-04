<script setup lang="ts">
import { discardLegacyVaVault, unlockLegacyVaVault } from '@/shared/vaLocalVault'

// Shown only to people who set a passphrase in an earlier version. One unlock moves their
// saved VA data over; after that the passphrase is not used again.
const emit = defineEmits<{ unlocked: [] }>()
const passphrase = ref('')
const busy = ref(false)
const error = ref('')
const confirmFresh = ref(false)

async function submit() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await unlockLegacyVaVault(passphrase.value)
    passphrase.value = ''
    emit('unlocked')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not unlock saved VA data. Try again.'
  } finally {
    busy.value = false
  }
}

async function startFresh() {
  if (busy.value) return
  if (!confirmFresh.value) {
    confirmFresh.value = true
    return
  }
  error.value = ''
  busy.value = true
  try {
    await discardLegacyVaVault()
    emit('unlocked')
  } catch {
    error.value = 'Could not delete the old copy. Try again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm" aria-labelledby="va-cache-heading">
    <h3 id="va-cache-heading" class="font-semibold text-highlighted">Unlock saved VA data one last time</h3>
    <p class="text-muted">
      An earlier version protected your saved VA data with a passphrase. Enter it once to keep that data. After that, no passphrase is needed, and you can lock saved data with a passkey instead.
    </p>
    <form class="space-y-3" @submit.prevent="submit">
      <UFormField label="Passphrase">
        <UInput v-model="passphrase" type="password" class="w-full" autocomplete="current-password" maxlength="1024" required />
      </UFormField>
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <UButton type="submit" :loading="busy">Unlock</UButton>
        <UButton type="button" color="neutral" variant="outline" :disabled="busy" @click="startFresh">
          {{ confirmFresh ? 'Delete it and start fresh' : 'Forgot it? Start fresh' }}
        </UButton>
      </div>
      <p v-if="confirmFresh" class="text-xs text-muted">This deletes the passphrase copy. Sign in at VA.gov to sync your data again.</p>
    </form>
  </section>
</template>
