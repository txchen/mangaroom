<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { clampInsets, type Insets } from "../lib/crop.ts";
import { useI18n } from "../lib/i18n.ts";

const { t } = useI18n();
const props = defineProps<{ initial: Insets }>();
const insets = ref({ ...props.initial });
defineEmits<{ done: [Insets]; cancel: [] }>();

const edges = ["top", "bottom", "left", "right"] as const;
const dialog = ref<HTMLDialogElement>();
const preview = ref<HTMLElement>();
const width = ref(0);
const height = ref(0);
const observer = new ResizeObserver(([entry]) => {
  width.value = entry.contentRect.width;
  height.value = entry.contentRect.height;
});
onMounted(() => {
  dialog.value!.showModal();
  observer.observe(preview.value!);
});
onUnmounted(() => observer.disconnect());
</script>

<template>
  <dialog ref="dialog" :aria-label="t('trim')" @cancel.prevent="$emit('cancel')">
    <div ref="preview" class="crop-preview">
      <slot v-if="width && height" :width="width" :height="height" :insets="insets" />
    </div>
    <div class="crop-controls">
      <header>
        <button type="button" @click="$emit('cancel')">{{ t("cancel") }}</button>
        <button type="button" @click="insets = clampInsets()">{{ t("reset") }}</button>
        <button type="button" autofocus @click="$emit('done', insets)">{{ t("done") }}</button>
      </header>
      <label v-for="edge in edges" :key="edge" class="tabular">
        <span>{{ t(edge) }} · {{ insets[edge] }}%</span>
        <input
          type="range"
          class="mr-slider"
          min="0"
          max="25"
          step="0.5"
          :aria-label="t(edge)"
          :data-testid="'trim-' + edge"
          :value="insets[edge]"
          :style="{ '--control-value': insets[edge], '--attr-max': 25 }"
          @input="insets = { ...insets, [edge]: ($event.target as HTMLInputElement).valueAsNumber }"
        />
      </label>
    </div>
  </dialog>
</template>

<style scoped>
dialog[open] {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.6rem;
  inline-size: 100%;
  block-size: 100%;
  max-inline-size: none;
  max-block-size: none;
  padding: max(0.6rem, env(safe-area-inset-top)) 0.65rem max(0.6rem, env(safe-area-inset-bottom));
  margin: 0;
  border: none;
  background: var(--reader-bg);
  color: var(--text);
}
.crop-preview {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
  justify-content: center;
  align-items: center;
}
.crop-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  width: min(100%, 32rem);
  gap: 0 1.25rem;
  background: var(--bg-glass);
  box-shadow: var(--float-shadow);
  border-radius: 1.15rem;
  padding: 0.45rem 1rem;
}
header {
  grid-column: 1 / -1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.3rem;
  font-size: 0.9rem;
}
button {
  padding: 0.5rem 0.35rem;
  background: none;
  border: 0;
  color: var(--accent);
  font-weight: 600;
}
label {
  font-size: 0.78rem;
}
@media (max-height: 480px) and (min-width: 600px) {
  .crop-controls {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    width: min(100%, 48rem);
  }
}
</style>
