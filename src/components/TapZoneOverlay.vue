<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { tapZones, zoneDirection } from "../lib/tap-zones.ts";
import type { ReadingDirection, TapZonePreset } from "../../shared/types.ts";

const { t } = useI18n();

defineEmits<{ dismiss: [] }>();

defineProps<{
  visible: boolean;
  vertical: boolean;
  preset: TapZonePreset;
  direction: ReadingDirection;
}>();
</script>

<template>
  <div
    v-if="visible"
    class="tap-zone-overlay"
    :data-preset="preset"
    :dir="zoneDirection(preset, direction)"
    :data-direction="direction"
    role="status"
    @pointerdown.prevent.stop="$emit('dismiss')"
    @click.prevent.stop="$emit('dismiss')"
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
      <div
        v-if="tapZones[preset].findIndex((zone) => zone[0] === action) === i"
        class="zone-caption"
        dir="ltr"
      >
        <span class="tap-zone-label">{{ t(action) }}</span>
        <span v-if="action === 'menu' && !vertical" class="swipe-hint">
          <svg width="36" height="12" viewBox="0 0 36 12" aria-hidden="true">
            <path
              d="M6 1L1 6l5 5M1 6h34M30 1l5 5-5 5"
              stroke="currentColor"
              fill="none"
              stroke-linecap="round"
            />
          </svg>
          {{ t("swipeHint") }}
        </span>
      </div>
    </div>
    <span class="dismiss-hint" dir="auto">{{ t("dismissZones") }}</span>
  </div>
</template>

<style scoped>
.tap-zone-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  touch-action: none;
  user-select: none;
  @media (prefers-reduced-motion: no-preference) {
    animation: tap-zone-in 160ms ease-out;
  }
}

@keyframes tap-zone-in {
  from {
    opacity: 0;
  }
}

.tap-zone-cell {
  position: absolute;
  display: grid;
  place-items: center;
}

.tap-zone-cell.is-next {
  background: color-mix(in srgb, var(--accent) 24%, transparent);
}

.tap-zone-cell.is-prev {
  background: var(--scrim);
}

.tap-zone-cell.is-menu {
  outline: 1px dashed var(--reader-ink);
  outline-offset: -1px;
  background: var(--border);
}

.zone-caption {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 0.4rem;
  text-align: center;
  max-inline-size: 100%;
}
.swipe-hint {
  display: grid;
  justify-items: center;
  gap: 0.25rem;
  padding: 0.4rem;
  font-size: 0.72rem;
  border-radius: 0.75rem;
}
.dismiss-hint {
  position: absolute;
  bottom: max(1.25rem, env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  padding: 0.4rem 0.85rem;
  border-radius: 999px;
  font-size: 0.78rem;
}
.tap-zone-label,
.swipe-hint,
.dismiss-hint {
  background: var(--bg-glass);
  backdrop-filter: blur(12px);
  color: var(--text);
  box-shadow: var(--float-shadow);
}
.tap-zone-label {
  padding: 0.25rem 0.6rem;
  border-radius: 999px;
  font-size: clamp(0.76rem, 3.4vw, 0.95rem);
  font-weight: 600;
  letter-spacing: 0.02em;
}
</style>
