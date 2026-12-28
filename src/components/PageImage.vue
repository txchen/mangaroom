<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CropBox, CropMode, PageEntry } from "../../shared/types.ts";
import { measureCrop } from "../lib/crop.ts";

const props = defineProps<{ page: PageEntry; cover: boolean; mode: CropMode; region: CropBox }>();
const image = ref<HTMLImageElement | null>(null);

function measure() {
  if (image.value?.complete) measureCrop(image.value, props.page, props.mode, props.cover);
}
watch(() => props.mode, measure, { flush: "post" });

const style = computed(() => {
  const { x, y, w, h } = props.region;
  return {
    width: `${100 / w}%`,
    height: `${100 / h}%`,
    left: `${(-100 * x) / w}%`,
    top: `${(-100 * y) / h}%`,
  };
});
</script>

<template>
  <img ref="image" :style="style" draggable="false" decoding="async" @load="measure" />
</template>

<style scoped>
img {
  position: absolute;
  max-inline-size: none;
  max-block-size: none;
  object-fit: fill;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
}
</style>
