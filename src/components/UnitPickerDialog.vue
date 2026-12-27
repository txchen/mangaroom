<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { nextTick, ref } from "vue";
import type { SeriesUnitEntry, SeriesUnitKind } from "../../shared/types.ts";
import {
  closeModalDialog,
  handleDialogBackdropClick,
  openModalDialog,
} from "../lib/dialog-utils.ts";

const { t, formatPages } = useI18n();

const props = defineProps<{
  units: SeriesUnitEntry[];
  unitKind: SeriesUnitKind;
  activeSlug: string;
}>();

const emit = defineEmits<{
  (e: "select", slug: string): void;
  (e: "close"): void;
}>();

const dialogEl = ref<HTMLDialogElement | null>(null);
const listEl = ref<HTMLElement | null>(null);

async function open() {
  if (!openModalDialog(dialogEl.value)) return;
  await nextTick();
  const active = listEl.value?.querySelector<HTMLElement>('[aria-current="true"]');
  active?.scrollIntoView({
    block: "center",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}

async function close() {
  await closeModalDialog(dialogEl.value);
}

function handleSelect(slug: string) {
  void close();
  if (slug !== props.activeSlug) {
    emit("select", slug);
  }
}

function handleNativeClose() {
  dialogEl.value?.removeAttribute("data-closing");
  emit("close");
}

function handleCancel(e: Event) {
  e.preventDefault();
  void close();
}

function handleBackdropClick(e: MouseEvent) {
  handleDialogBackdropClick(dialogEl.value, e, () => {
    void close();
  });
}

defineExpose({ open, close });
</script>

<template>
  <dialog
    ref="dialogEl"
    class="mr-settings-dialog mr-chapter-dialog"
    closedby="any"
    aria-labelledby="chapter-drawer-title"
    data-testid="chapter-drawer"
    @close="handleNativeClose"
    @cancel="handleCancel"
    @click="handleBackdropClick"
  >
    <div class="drawer-inner">
      <div class="drawer-handle" aria-hidden="true"></div>
      <div class="drawer-header">
        <div class="drawer-heading">
          <h2 id="chapter-drawer-title" class="drawer-title">
            {{
              t(
                unitKind === "mixed"
                  ? "contents"
                  : unitKind === "chapter"
                    ? "chapterList"
                    : "volumeList",
              )
            }}
          </h2>
          <span class="drawer-count tabular">{{ units.length }}</span>
        </div>
        <button
          type="button"
          class="drawer-close-btn"
          :aria-label="t('closeContents')"
          autofocus
          data-testid="close-chapter-drawer"
          @click="close"
        >
          {{ t("done") }}
        </button>
      </div>

      <ul ref="listEl" class="drawer-list">
        <li v-for="(unit, i) in units" :key="unit.id" class="drawer-item">
          <h3 v-if="unitKind === 'mixed' && unit.kind !== units[i - 1]?.kind">
            {{ t(unit.kind === "volume" ? "mixedVolumes" : "mixedChapters") }}
          </h3>
          <button
            type="button"
            class="drawer-unit-btn"
            :class="{ 'is-active': unit.slug === activeSlug }"
            :aria-current="unit.slug === activeSlug ? 'true' : undefined"
            :data-drawer-unit="unit.slug"
            @click="handleSelect(unit.slug)"
          >
            <span class="drawer-unit-title">{{ unit.title }}</span>
            <span class="drawer-unit-pages tabular">{{ formatPages(unit.pageCount) }}</span>
          </button>
        </li>
      </ul>
    </div>
  </dialog>
</template>

<style scoped>
.drawer-inner {
  display: flex;
  flex-direction: column;
  max-block-size: 80vh;
  max-block-size: 80dvh;
  padding: 0.6rem 1rem max(1rem, env(safe-area-inset-bottom, 0px));
}

.drawer-handle {
  inline-size: 2.25rem;
  block-size: 0.25rem;
  border-radius: 999px;
  background: var(--border);
  margin: 0 auto 0.6rem;
  flex-shrink: 0;
}

@media (min-width: 721px) {
  .drawer-handle {
    display: none;
  }
  .drawer-inner {
    padding: 0.95rem 1.1rem 1rem;
  }
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.drawer-heading {
  display: flex;
  align-items: baseline;
  gap: 0.45rem;
}

.drawer-title {
  font-size: 1rem;
  font-weight: 700;
  color: var(--text);
}

.drawer-count {
  font-size: 0.78rem;
  color: var(--text-muted);
}

.drawer-close-btn {
  padding: 0.3rem 0.75rem;
  border-radius: 999px;
  border: 0;
  background: var(--bg-subtle);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 600;
}

.drawer-close-btn:hover {
  background: var(--bg-hover);
}

.drawer-list {
  list-style: none;
  margin: 0;
  padding: 0.5rem 0 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.drawer-unit-btn {
  inline-size: 100%;
  justify-content: space-between;
  padding: 0.6rem 0.75rem;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  text-align: left;
  font-weight: 500;
}

.drawer-item h3 {
  margin: 0.8rem 0.75rem 0.25rem;
  font-size: 0.84rem;
  color: var(--text-muted);
}

.drawer-unit-btn:hover {
  background: var(--bg-subtle);
  border-color: transparent;
}

.drawer-unit-btn.is-active {
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--text);
  font-weight: 600;
}

.drawer-unit-title {
  min-inline-size: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drawer-unit-pages {
  flex-shrink: 0;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.drawer-unit-btn.is-active .drawer-unit-pages {
  color: var(--text);
}
</style>
