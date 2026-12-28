<script setup lang="ts">
import type { UnitSummary } from "../../shared/types.ts";
import { useI18n } from "../lib/i18n.ts";
import ProgressMenu from "./ProgressMenu.vue";

defineProps<{
  unit: UnitSummary;
  saved: boolean;
  busy: boolean;
  saving: boolean;
  fraction?: number;
}>();
const emit = defineEmits<{
  download: [unit: UnitSummary];
  remove: [id: string];
  select: [action: "mark-read" | "clear", unit?: UnitSummary];
}>();
const { t } = useI18n();
</script>
<template>
  <button
    v-if="!saved"
    type="button"
    class="unit-icon-btn"
    :disabled="busy"
    :data-download-unit="unit.id"
    :aria-label="t('downloadUnit', { title: unit.title })"
    :title="t('downloadOffline')"
    @click="emit('download', unit)"
  >
    <span v-if="fraction !== undefined" class="pct tabular">
      {{ Math.round(fraction * 100) }}%
    </span>
    <svg v-else viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
      <path
        d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>

  <button
    v-else
    type="button"
    class="unit-icon-btn is-saved"
    :disabled="busy"
    :data-testid="unit.unitKind === 'chapter' ? 'offline-badge' : undefined"
    :data-remove-unit="unit.id"
    :aria-label="t('removeUnit', { title: unit.title })"
    :title="t('removeCopy')"
    @click="emit('remove', unit.id)"
  >
    <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
      <path
        d="M5 10.5 8.5 14 15.5 6.5"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
  <ProgressMenu
    :units="[unit]"
    :unit="unit"
    :disabled="saving"
    @select="(action) => emit('select', action, unit)"
  />
</template>
<style scoped>
.unit-icon-btn {
  inline-size: max(2.2rem, var(--target-size));
  block-size: max(2.2rem, var(--target-size));
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  flex-shrink: 0;
}

.unit-icon-btn:hover:not(:disabled) {
  color: var(--text);
  background: var(--bg-hover);
  border-color: transparent;
}

.unit-icon-btn.is-saved {
  color: var(--text);
}

.pct {
  font-size: 0.72rem;
  font-weight: 600;
}
</style>
