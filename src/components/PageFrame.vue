<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { computed } from "vue";
import type { FitMode, PageEntry, SplitHalf } from "../../shared/types.ts";

const { t } = useI18n();

const props = defineProps<{
  page: PageEntry;
  displayIndex?: number;
  imageUrl?: string;
  loading?: boolean;
  error?: string;
  cropMargins: boolean;
  fitMode: FitMode;
  stageWidth: number;
  stageHeight: number;
  slotColumns: 1 | 2;
  align?: "left" | "right" | "center";
  splitHalf?: SplitHalf;
}>();

const visibleIndex = computed(() => props.displayIndex ?? props.page.index);

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

const activeRegion = computed(() => {
  const baseX0 = props.cropMargins ? clamp(props.page.cropBox.x, 0, 1) : 0;
  const baseY0 = props.cropMargins ? clamp(props.page.cropBox.y, 0, 1) : 0;
  const baseX1 = props.cropMargins
    ? clamp(props.page.cropBox.x + props.page.cropBox.w, baseX0, 1)
    : 1;
  const baseY1 = props.cropMargins
    ? clamp(props.page.cropBox.y + props.page.cropBox.h, baseY0, 1)
    : 1;

  let x0 = baseX0;
  let x1 = baseX1;

  if (props.splitHalf === "left") {
    x0 = Math.max(baseX0, 0);
    x1 = Math.min(baseX1, 0.5);
    if (x1 - x0 < 0.05) {
      x0 = 0;
      x1 = 0.5;
    }
  } else if (props.splitHalf === "right") {
    x0 = Math.max(baseX0, 0.5);
    x1 = Math.min(baseX1, 1);
    if (x1 - x0 < 0.05) {
      x0 = 0.5;
      x1 = 1;
    }
  }

  const w = clamp(x1 - x0, 0.05, 1 - x0);
  const h = clamp(baseY1 - baseY0, 0.05, 1 - baseY0);

  const cropApplied =
    props.cropMargins &&
    (props.page.cropBox.w < 0.99 ||
      props.page.cropBox.h < 0.99 ||
      props.page.cropBox.x > 0.005 ||
      props.page.cropBox.y > 0.005);

  const subRegionApplied = w < 0.995 || h < 0.995 || x0 > 0.002 || baseY0 > 0.002;

  return { x: x0, y: baseY0, w, h, cropApplied, subRegionApplied };
});

const frameDimensions = computed(() => {
  const region = activeRegion.value;
  const effW = Math.max(1, props.page.width * region.w);
  const effH = Math.max(1, props.page.height * region.h);
  const aspect = effW / effH;

  const availW = Math.max(160, props.stageWidth / props.slotColumns);
  const availH = Math.max(160, props.stageHeight);

  if (props.fitMode === "width") {
    return { width: Math.round(availW), height: Math.round(availW / aspect) };
  }
  if (props.fitMode === "height") {
    return { width: Math.round(availH * aspect), height: Math.round(availH) };
  }

  // contain
  const scale = Math.min(availW / effW, availH / effH);
  return {
    width: Math.max(1, Math.round(effW * scale)),
    height: Math.max(1, Math.round(effH * scale)),
  };
});

const frameStyle = computed(() => ({
  width: `${frameDimensions.value.width}px`,
  height: `${frameDimensions.value.height}px`,
}));

const imageStyle = computed(() => {
  const region = activeRegion.value;
  if (!region.subRegionApplied) {
    return {
      width: "100%",
      height: "100%",
      left: "0%",
      top: "0%",
    };
  }
  return {
    width: `${(100 / region.w).toFixed(4)}%`,
    height: `${(100 / region.h).toFixed(4)}%`,
    left: `${((-region.x / region.w) * 100).toFixed(4)}%`,
    top: `${((-region.y / region.h) * 100).toFixed(4)}%`,
  };
});
</script>

<template>
  <div
    class="page-frame"
    :class="`align-${align ?? 'center'}`"
    :style="frameStyle"
    :data-page-index="visibleIndex"
    :data-is-spread="page.isSpread ? 'true' : 'false'"
    :data-cropped="activeRegion.cropApplied ? 'true' : 'false'"
    :data-split-half="splitHalf ?? 'none'"
  >
    <img
      v-if="imageUrl"
      :src="imageUrl"
      :alt="
        t(splitHalf === 'left' ? 'leftHalf' : splitHalf === 'right' ? 'rightHalf' : 'page', {
          page: visibleIndex + 1,
        })
      "
      class="page-image"
      :style="imageStyle"
      draggable="false"
      decoding="async"
    />
    <div v-else-if="error" class="page-placeholder page-error" role="alert">
      <span>{{ t("pageError", { page: visibleIndex + 1 }) }}</span>
    </div>
    <div v-else class="page-placeholder" aria-busy="true">
      <span class="tabular">{{ t("pageLoading", { page: visibleIndex + 1 }) }}</span>
    </div>
  </div>
</template>

<style scoped>
.page-frame {
  position: relative;
  overflow: hidden;
  background: var(--reader-bg);
  flex-shrink: 0;
  user-select: none;
  -webkit-user-select: none;
}

.page-image {
  position: absolute;
  max-inline-size: none;
  max-block-size: none;
  object-fit: fill;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
}

.page-placeholder {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--reader-muted, var(--text-muted));
  font-size: 0.85rem;
  background: var(--reader-bg);
}

.page-error {
  color: var(--reader-ink);
  padding: 1rem;
  text-align: center;
}
</style>
