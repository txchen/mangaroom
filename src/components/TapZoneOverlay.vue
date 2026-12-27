<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { tapZones } from "../lib/tap-zones.ts";
import type { ReadingDirection, TapZonePreset } from "../../shared/types.ts";

const { t } = useI18n();

defineProps<{
  visible: boolean;
  preset: TapZonePreset;
  direction: ReadingDirection;
}>();
</script>

<template>
  <div
    v-if="visible"
    class="tap-zone-overlay"
    :data-preset="preset"
    :dir="direction"
    :data-direction="direction"
    aria-hidden="true"
    data-testid="tap-zone-overlay"
  >
    <div
      v-for="([action, start, top, width, height], i) in tapZones[preset]"
      :key="i"
      class="tap-zone-cell"
      :class="`is-${action}`"
      :style="{
        insetInlineStart: start + '%',
        top: top + '%',
        width: width + '%',
        height: height + '%',
      }"
    >
      <span v-if="i < 3" class="tap-zone-label">{{ t(action) }}</span>
    </div>
  </div>
</template>

<style scoped>
.tap-zone-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  pointer-events: none;
  user-select: none;
  animation: tap-zone-fade 1100ms ease-out forwards;
}

@media (prefers-reduced-motion: reduce) {
  .tap-zone-overlay {
    animation: none;
  }
}

@keyframes tap-zone-fade {
  0% {
    opacity: 0;
  }
  12% {
    opacity: 1;
  }
  78% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}

.tap-zone-cell {
  position: absolute;
  display: grid;
  place-items: center;
}

.tap-zone-cell.is-next {
  background: var(--accent-soft);
}

.tap-zone-cell.is-prev {
  background: var(--scrim);
}

.tap-zone-cell.is-menu {
  border: 1px dashed var(--text);
  background: var(--border);
}

.tap-zone-label {
  padding: 0.25rem 0.6rem;
  border-radius: 999px;
  background: var(--bg-glass);
  color: var(--text);
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}
</style>
