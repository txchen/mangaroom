<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { resolveTapZone } from "../lib/tap-zones.ts";
import type {
  PageEntry,
  SeriesUnitEntry,
  ReadingDirection,
  TapZonePreset,
} from "../../shared/types.ts";

const { locale, t } = useI18n();

const props = defineProps<{
  seriesSlug: string;
  unit: SeriesUnitEntry;
  nextUnit: SeriesUnitEntry | null;
  pages: PageEntry[];
  pageUrls: Record<number, string>;
  pageErrors: Record<number, string>;
  webtoonMode: boolean;
  cropMargins: boolean;
  currentPageIndex: number;
  hudVisible: boolean;
  preset: TapZonePreset;
  direction: ReadingDirection;
}>();

const emit = defineEmits<{
  (e: "requestPages", localIndices: number[]): void;
  (e: "pageChange", localIndex: number): void;
  (e: "toggleHud"): void;
  (e: "turn", direction: "next" | "prev"): void;
  (e: "dismissHud"): void;
  (e: "goNextUnit"): void;
}>();

const containerEl = ref<HTMLElement | null>(null);
let items: HTMLElement[] = [];
const first = ref(0);
const last = ref(-1);
let observer: ResizeObserver;
let scrollRaf = 0;
let jumpTop: number | null = null;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function pageCrop(page: PageEntry) {
  if (!props.cropMargins) {
    return { x: 0, y: 0, w: 1, h: 1, cropped: false };
  }
  const x = clamp(page.cropBox.x, 0, 1);
  const y = clamp(page.cropBox.y, 0, 1);
  const w = clamp(page.cropBox.w, 0.05, 1 - x);
  const h = clamp(page.cropBox.h, 0.05, 1 - y);
  const cropped = w < 0.99 || h < 0.99 || x > 0.005 || y > 0.005;
  return { x, y, w, h, cropped };
}

function pageBoxStyle(page: PageEntry) {
  const c = pageCrop(page);
  const effW = Math.max(1, page.width * c.w);
  const effH = Math.max(1, page.height * c.h);
  return {
    aspectRatio: `${effW} / ${effH}`,
  };
}

function pageImgStyle(page: PageEntry) {
  const c = pageCrop(page);
  if (!c.cropped) {
    return { width: "100%", height: "100%", left: "0%", top: "0%" };
  }
  return {
    width: `${(100 / c.w).toFixed(4)}%`,
    height: `${(100 / c.h).toFixed(4)}%`,
    left: `${((-c.x / c.w) * 100).toFixed(4)}%`,
    top: `${((-c.y / c.h) * 100).toFixed(4)}%`,
  };
}

function inWindow(index: number) {
  return index >= first.value && index <= last.value;
}

function pageAt(anchor: number) {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (items[mid].offsetTop <= anchor) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function updateWindow() {
  const container = containerEl.value;
  if (!container || !items.length) return;
  const start = Math.max(0, pageAt(container.scrollTop) - 2);
  const end = Math.min(items.length - 1, pageAt(container.scrollTop + container.clientHeight) + 2);
  if (first.value === start && last.value === end) return;
  first.value = start;
  last.value = end;
  emit(
    "requestPages",
    Array.from({ length: end - start + 1 }, (_, i) => start + i),
  );
}

function updateActivePageFromScroll() {
  scrollRaf = 0;
  const container = containerEl.value;
  if (!container || !items.length) return;
  const atEnd = container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
  const index = atEnd
    ? items.length - 1
    : pageAt(container.scrollTop + container.clientHeight * 0.35);
  if (index !== props.currentPageIndex) emit("pageChange", index);
  updateWindow();
}

function handleScroll() {
  const top = containerEl.value?.scrollTop;
  const jumped = top === jumpTop;
  jumpTop = null;
  if (jumped) return;
  if (props.hudVisible) emit("dismissHud");
  if (!scrollRaf) scrollRaf = requestAnimationFrame(updateActivePageFromScroll);
}

function handleClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest("button, a")) return;
  const rect = containerEl.value!.getBoundingClientRect();
  const action = resolveTapZone(
    (e.clientX - rect.left) / rect.width,
    (e.clientY - rect.top) / rect.height,
    props.preset,
    props.direction,
  );
  if (action === "menu") emit("toggleHud");
  else emit("turn", action);
}

function scrollScreen(step: number) {
  const container = containerEl.value;
  if (container) container.scrollBy({ top: step * container.clientHeight * 0.85 });
}

function scrollToPage(index: number) {
  const container = containerEl.value;
  if (!container || !items[index]) return;
  cancelAnimationFrame(scrollRaf);
  scrollRaf = 0;
  container.scrollTop = items[index].offsetTop;
  jumpTop = container.scrollTop;
  updateWindow();
}

defineExpose({ scrollToPage, scrollScreen });

watch(
  () => [props.cropMargins, props.webtoonMode],
  () => scrollToPage(props.currentPageIndex),
  { flush: "post" },
);

// The parent keys this component by unit; page elements stay stable as URLs arrive.
onMounted(() => {
  const root = containerEl.value!;
  items = Array.from(root.querySelectorAll<HTMLElement>(".vertical-page-item"));
  observer = new ResizeObserver(updateWindow);
  observer.observe(root);
  scrollToPage(props.currentPageIndex);
});

onUnmounted(() => {
  observer?.disconnect();
  cancelAnimationFrame(scrollRaf);
});
</script>

<template>
  <div
    ref="containerEl"
    class="vertical-stage"
    :class="{ 'is-webtoon': webtoonMode }"
    data-testid="vertical-stage"
    @scroll.passive="handleScroll"
    @click="handleClick"
  >
    <div class="vertical-strip">
      <div
        v-for="(page, localIdx) in pages"
        :key="page.index"
        v-memo="[
          locale,
          inWindow(localIdx),
          pageUrls[page.index],
          pageErrors[page.index],
          cropMargins,
        ]"
        class="vertical-page-item"
        :style="pageBoxStyle(page)"
        :data-page-index="localIdx"
      >
        <img
          v-if="inWindow(localIdx) && pageUrls[page.index]"
          :src="pageUrls[page.index]"
          :alt="t('page', { page: localIdx + 1 })"
          class="vertical-page-img"
          :style="pageImgStyle(page)"
          draggable="false"
          decoding="async"
        />
        <div v-else-if="pageErrors[page.index]" class="vertical-placeholder is-error" role="alert">
          {{ t("pageError", { page: localIdx + 1 }) }}
        </div>
        <div v-else class="vertical-placeholder" aria-busy="true">
          <span class="tabular">{{ localIdx + 1 }}</span>
        </div>
      </div>

      <section class="vertical-end-card" data-testid="vertical-end-card">
        <p class="end-kicker">{{ t("finished") }}</p>
        <h2 class="end-title">{{ unit.title }}</h2>
        <template v-if="nextUnit">
          <button
            type="button"
            class="btn-primary end-action-btn"
            data-testid="vertical-next-unit-btn"
            @click="emit('goNextUnit')"
          >
            {{ t("nextTitle", { title: nextUnit.title }) }}
          </button>
        </template>
        <template v-else>
          <p class="end-next-label">{{ t("end") }}</p>
          <RouterLink :to="`/series/${seriesSlug}`" class="btn-primary end-action-btn">
            {{ t("backSeries") }}
          </RouterLink>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.vertical-stage {
  position: relative;
  flex: 1;
  inline-size: 100%;
  block-size: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  background: var(--reader-bg);
  overscroll-behavior-y: contain;
}

.vertical-strip {
  inline-size: 100%;
  max-inline-size: min(100vw, 880px);
  margin-inline: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.vertical-stage.is-webtoon .vertical-strip {
  gap: 0;
}

.vertical-page-item {
  position: relative;
  inline-size: 100%;
  overflow: hidden;
  background: var(--reader-surface);
  user-select: none;
  -webkit-user-select: none;
}

.vertical-page-img {
  position: absolute;
  max-inline-size: none;
  max-block-size: none;
  object-fit: fill;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
}

.vertical-placeholder {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--reader-muted, var(--text-muted));
  font-size: 0.9rem;
  opacity: 0.65;
}

.vertical-placeholder.is-error {
  color: var(--reader-muted);
  opacity: 1;
}

.vertical-end-card {
  margin: 2rem 1rem calc(3.5rem + env(safe-area-inset-bottom, 0px));
  padding: 1.75rem 1.25rem;
  border-radius: var(--radius-lg);
  border: 1px solid var(--reader-surface);
  background: var(--reader-surface);
  color: var(--reader-ink, var(--text));
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.45rem;
}

.end-kicker {
  margin: 0;
  font-size: 0.74rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--reader-muted, var(--text-muted));
}

.end-title {
  font-size: 1.2rem;
  font-weight: 700;
}

.end-next-label {
  margin: 0.15rem 0 0.75rem;
  font-size: 0.88rem;
  color: var(--reader-muted, var(--text-muted));
}

.end-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: max(2.6rem, var(--target-size));
  padding: 0.55rem 1.25rem;
  border-radius: 999px;
  font-size: 0.9rem;
}
</style>
