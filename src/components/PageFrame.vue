<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { computed } from "vue";
import type { FitMode, PageEntry, SplitHalf } from "../../shared/types.ts";
import { pageCrop, pairedCrop, splitCrop, type CropSettings } from "../lib/crop.ts";
import PageImage from "./PageImage.vue";

const { t } = useI18n();

const props = defineProps<{
  page: PageEntry;
  displayIndex?: number;
  imageUrl?: string;
  error?: string;
  crop: CropSettings;
  fitMode: FitMode;
  stageWidth: number;
  stageHeight: number;
  facing?: PageEntry;
  align?: "left" | "right" | "center";
  splitHalf?: SplitHalf;
}>();

const visibleIndex = computed(() => props.displayIndex ?? props.page.index);

const regions = computed(() => {
  const own = pageCrop(props.page, props.crop);
  if (!props.facing) return [own];
  const other = pageCrop(props.facing, props.crop);
  return props.align === "right" ? pairedCrop(own, other) : pairedCrop(other, own).reverse();
});
const region = computed(() => regions.value[0]);
const activeRegion = computed(() => splitCrop(region.value, props.splitHalf));

const frameDimensions = computed(() => {
  const region = activeRegion.value;
  const effW = Math.max(1, props.page.width * region.w);
  const effH = Math.max(1, props.page.height * region.h);
  const aspect = effW / effH;

  const other = props.facing;
  const otherAspect = other
    ? (other.width * regions.value[1].w) / (other.height * regions.value[1].h)
    : 0;
  const availW = Math.max(1, props.stageWidth);
  const availH = Math.max(1, props.stageHeight);

  const fittedHeight = availW / (aspect + otherAspect);
  const height =
    props.fitMode === "height"
      ? availH
      : props.fitMode === "width"
        ? fittedHeight
        : Math.min(fittedHeight, availH);
  return { width: height * aspect, height };
});

const frameStyle = computed(() => ({
  width: `${frameDimensions.value.width}px`,
  height: `${frameDimensions.value.height}px`,
}));
</script>

<template>
  <div
    class="page-frame"
    :style="frameStyle"
    :data-page-index="visibleIndex"
    :data-is-spread="page.isSpread ? 'true' : 'false'"
    :data-cropped="region.w < 1 || region.h < 1 ? 'true' : 'false'"
    :data-split-half="splitHalf ?? 'none'"
  >
    <PageImage
      v-if="imageUrl"
      :page="page"
      :mode="crop.cropMode"
      :region="activeRegion"
      :cover="visibleIndex === 0"
      :src="imageUrl"
      :alt="
        t(splitHalf === 'left' ? 'leftHalf' : splitHalf === 'right' ? 'rightHalf' : 'page', {
          page: visibleIndex + 1,
        })
      "
      class="page-image"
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
