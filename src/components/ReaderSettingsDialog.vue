<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { ref } from "vue";
import type {
  CropMode,
  FitMode,
  ReaderTheme,
  ReadingDirection,
  ReadingMode,
  ResolvedReadingMode,
  TapZonePreset,
} from "../../shared/types.ts";
import {
  closeModalDialog,
  handleDialogBackdropClick,
  openModalDialog,
} from "../lib/dialog-utils.ts";

const { t, locale, toggleLocale } = useI18n();

const props = defineProps<{
  customizedBindings: boolean;
  readingMode: ReadingMode;
  resolvedMode: ResolvedReadingMode;
  canUseDoublePage: boolean;
  webtoonMode: boolean;
  fitMode: FitMode;
  cropMode: CropMode;
  splitSpreads: boolean;
  spreadOffset: boolean;
  readingDirection: ReadingDirection;
  tapZonePreset: TapZonePreset;
  showTransitionCard: boolean;
  readerTheme: ReaderTheme;
  showCornerPage: boolean;
  keepScreenOn: boolean;
  wakeLockSupported: boolean;
  fullscreenSupported: boolean;
  isFullscreen: boolean;
}>();

const emit = defineEmits<{
  (e: "update:readingMode", value: ReadingMode): void;
  (e: "update:webtoonMode", value: boolean): void;
  (e: "update:fitMode", value: FitMode): void;
  (e: "update:cropMode", value: CropMode): void;
  (e: "showZones"): void;
  (e: "configureController"): void;
  (e: "update:splitSpreads", value: boolean): void;
  (e: "update:spreadOffset", value: boolean): void;
  (e: "update:readingDirection", value: ReadingDirection): void;
  (e: "update:tapZonePreset", value: TapZonePreset): void;
  (e: "update:showTransitionCard", value: boolean): void;
  (e: "update:readerTheme", value: ReaderTheme): void;
  (e: "update:showCornerPage", value: boolean): void;
  (e: "update:keepScreenOn", value: boolean): void;
  (e: "toggleFullscreen"): void;
  (e: "close"): void;
}>();

const layouts = { auto: "auto", single: "single", double: "double", vertical: "vertical" } as const;
const fits = { contain: "screen", width: "width", height: "height" } as const;
const directions = { rtl: "rtl", ltr: "ltr" } as const;
const cropModes = { off: "off", auto: "standard", aggressive: "tight", manual: "manual" } as const;
const presets = {
  "right-hand": "rightHand",
  "left-hand": "leftHand",
  "right-left": "side",
  "l-shape": "lShape",
  kindle: "kindle",
  disabled: "off",
} as const;
const themes = { black: "black", dark: "dark", white: "white" } as const;

function selectedLayout() {
  return props.readingMode === "double" && !props.canUseDoublePage ? "single" : props.readingMode;
}

const supportsNativeSwitch =
  typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;

const dialogEl = ref<HTMLDialogElement | null>(null);

function open() {
  openModalDialog(dialogEl.value);
}

async function close() {
  await closeModalDialog(dialogEl.value);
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
    class="mr-settings-dialog"
    closedby="any"
    aria-labelledby="reader-settings-title"
    data-testid="settings-sheet"
    @close="handleNativeClose"
    @cancel="handleCancel"
    @click="handleBackdropClick"
  >
    <div class="sheet-inner">
      <div class="sheet-handle" aria-hidden="true"></div>
      <div class="sheet-header">
        <h2 id="reader-settings-title" class="sheet-title">{{ t("readerSettings") }}</h2>
        <button
          type="button"
          class="sheet-close-btn"
          :aria-label="t('closeSettings')"
          autofocus
          data-testid="close-settings"
          @click="close"
        >
          {{ t("done") }}
        </button>
      </div>

      <div class="sheet-body">
        <!-- Section 1: Layout -->
        <section class="sheet-section" :aria-label="t('layout')">
          <h3 class="section-heading">{{ t("layout") }}</h3>

          <div class="setting-group">
            <span class="setting-group-label">{{ t("pageLayout") }}</span>
            <div class="segmented cols-4" role="group" :aria-label="t('pageLayout')">
              <button
                v-for="(label, value) in layouts"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="selectedLayout() === value"
                :disabled="value === 'double' && !canUseDoublePage"
                :data-testid="'layout-' + value"
                @click="emit('update:readingMode', value)"
              >
                {{ t(label) }}
              </button>
            </div>
            <p v-if="!canUseDoublePage" class="setting-note">
              {{ t("doubleHint") }}
            </p>
          </div>

          <label v-if="resolvedMode === 'double'" class="switch-row">
            <span class="switch-text">
              <span class="switch-label">{{ t("offset") }}</span>
              <span class="switch-hint">{{ t("offsetHint") }}</span>
            </span>
            <input
              type="checkbox"
              switch
              class="mr-switch"
              :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
              :role="supportsNativeSwitch ? undefined : 'switch'"
              :checked="spreadOffset"
              data-testid="toggle-offset"
              @change="emit('update:spreadOffset', ($event.target as HTMLInputElement).checked)"
            />
          </label>

          <div v-if="readingMode !== 'vertical'" class="setting-group">
            <span class="setting-group-label">{{ t("fit") }}</span>
            <div class="segmented cols-3" role="group" :aria-label="t('fit')">
              <button
                v-for="(label, value) in fits"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="fitMode === value"
                :data-testid="'fit-' + value"
                @click="emit('update:fitMode', value)"
              >
                {{ t(label) }}
              </button>
            </div>
          </div>

          <div class="setting-group">
            <span class="setting-group-label">{{ t("trim") }}</span>
            <div class="segmented cols-4" role="group" :aria-label="t('trim')">
              <button
                v-for="(label, value) in cropModes"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="cropMode === value"
                :data-testid="'crop-' + value"
                @click="emit('update:cropMode', value)"
              >
                {{ t(label) }}
              </button>
            </div>
            <p class="setting-note">{{ t("trimHint") }}</p>
          </div>

          <div class="switch-list">
            <label v-if="readingMode === 'vertical'" class="switch-row">
              <span class="switch-text">
                <span class="switch-label">{{ t("webtoon") }}</span>
                <span class="switch-hint">{{ t("webtoonHint") }}</span>
              </span>
              <input
                type="checkbox"
                switch
                class="mr-switch"
                :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
                :role="supportsNativeSwitch ? undefined : 'switch'"
                :checked="webtoonMode"
                data-testid="toggle-webtoon"
                @change="emit('update:webtoonMode', ($event.target as HTMLInputElement).checked)"
              />
            </label>

            <label v-if="readingMode !== 'vertical'" class="switch-row">
              <span class="switch-text">
                <span class="switch-label">{{ t("split") }}</span>
                <span class="switch-hint">{{ t("splitHint") }}</span>
              </span>
              <input
                type="checkbox"
                switch
                class="mr-switch"
                :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
                :role="supportsNativeSwitch ? undefined : 'switch'"
                :checked="splitSpreads"
                data-testid="toggle-split-spreads"
                @change="emit('update:splitSpreads', ($event.target as HTMLInputElement).checked)"
              />
            </label>
          </div>
        </section>

        <!-- Section 2: Controls -->
        <section class="sheet-section" :aria-label="t('controls')">
          <h3 class="section-heading">{{ t("controls") }}</h3>

          <div class="setting-group">
            <span class="setting-group-label">{{ t("direction") }}</span>
            <div class="segmented cols-2" role="group" :aria-label="t('direction')">
              <button
                v-for="(label, value) in directions"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="readingDirection === value"
                :data-testid="'dir-' + value"
                @click="emit('update:readingDirection', value)"
              >
                {{ t(label) }}
              </button>
            </div>
          </div>

          <div class="setting-group">
            <div class="zone-heading">
              <span class="setting-group-label">{{ t("zones") }}</span>
              <button
                type="button"
                class="sheet-close-btn"
                data-testid="show-zones"
                @click="emit('showZones')"
              >
                {{ t("showZones") }}
              </button>
            </div>
            <div class="segmented cols-3" role="group" :aria-label="t('zones')">
              <button
                v-for="(label, value) in presets"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="tapZonePreset === value"
                :data-testid="'tap-preset-' + value"
                @click="emit('update:tapZonePreset', value)"
              >
                {{ t(label) }}
              </button>
            </div>
          </div>

          <div class="zone-heading">
            <span class="switch-text">
              <span class="switch-label">{{ t("controllers") }}</span>
              <span class="switch-hint">{{
                t(customizedBindings ? "customized" : "defaultBindings")
              }}</span>
            </span>
            <button type="button" class="sheet-close-btn" @click="emit('configureController')">
              {{ t("configure") }}
            </button>
          </div>

          <div v-if="readingMode !== 'vertical'" class="switch-list">
            <label class="switch-row">
              <span class="switch-text">
                <span class="switch-label">{{ t("transitions") }}</span>
                <span class="switch-hint">{{ t("transitionHint") }}</span>
              </span>
              <input
                type="checkbox"
                switch
                class="mr-switch"
                :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
                :role="supportsNativeSwitch ? undefined : 'switch'"
                :checked="showTransitionCard"
                data-testid="toggle-transition-card"
                @change="
                  emit('update:showTransitionCard', ($event.target as HTMLInputElement).checked)
                "
              />
            </label>
          </div>
        </section>

        <!-- Section 3: Display -->
        <section class="sheet-section" :aria-label="t('display')">
          <h3 class="section-heading">{{ t("display") }}</h3>

          <div class="setting-group">
            <span class="setting-group-label">{{ t("background") }}</span>
            <div class="segmented cols-3" role="group" :aria-label="t('background')">
              <button
                v-for="(label, value) in themes"
                :key="value"
                type="button"
                class="seg-btn"
                :aria-pressed="readerTheme === value"
                :data-testid="'theme-' + value"
                @click="emit('update:readerTheme', value)"
              >
                {{ t(label) }}
              </button>
            </div>
          </div>

          <div class="switch-list">
            <label class="switch-row">
              <span class="switch-text">
                <span class="switch-label">{{ t("corner") }}</span>
                <span class="switch-hint">{{ t("cornerHint") }}</span>
              </span>
              <input
                type="checkbox"
                switch
                class="mr-switch"
                :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
                :role="supportsNativeSwitch ? undefined : 'switch'"
                :checked="showCornerPage"
                data-testid="toggle-corner-page"
                @change="emit('update:showCornerPage', ($event.target as HTMLInputElement).checked)"
              />
            </label>

            <label v-if="wakeLockSupported" class="switch-row">
              <span class="switch-text">
                <span class="switch-label">{{ t("awake") }}</span>
                <span class="switch-hint">{{ t("awakeHint") }}</span>
              </span>
              <input
                type="checkbox"
                switch
                class="mr-switch"
                :class="{ 'is-switch-fallback': !supportsNativeSwitch }"
                :role="supportsNativeSwitch ? undefined : 'switch'"
                :checked="keepScreenOn"
                data-testid="toggle-wake-lock"
                @change="emit('update:keepScreenOn', ($event.target as HTMLInputElement).checked)"
              />
            </label>
          </div>

          <div class="language-row">
            <span class="switch-label">{{ t("language") }}</span>
            <button
              type="button"
              data-testid="reader-language"
              :aria-label="t('switchLanguage')"
              @click="toggleLocale"
            >
              <span :lang="locale === 'en' ? 'zh-CN' : 'en'">{{ t("languageButton") }}</span>
            </button>
          </div>
          <button
            v-if="fullscreenSupported"
            type="button"
            class="sheet-action-btn"
            :aria-pressed="isFullscreen"
            data-testid="toggle-fullscreen"
            @click="emit('toggleFullscreen')"
          >
            {{ t(isFullscreen ? "exitFullscreen" : "enterFullscreen") }}
          </button>
        </section>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.sheet-inner {
  display: flex;
  flex-direction: column;
  max-block-size: 84vh;
  max-block-size: 84dvh;
  padding: 0.6rem 1.15rem max(1.1rem, env(safe-area-inset-bottom, 0px));
}

.sheet-handle {
  inline-size: 2.25rem;
  block-size: 0.25rem;
  border-radius: 999px;
  background: var(--border);
  margin: 0 auto 0.55rem;
  flex-shrink: 0;
}

@media (min-width: 721px) {
  .sheet-handle {
    display: none;
  }

  .sheet-inner {
    padding: 0.95rem 1.2rem 1.15rem;
  }
}

.sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.sheet-title {
  font-size: 1.125rem;
  font-weight: 700;
  color: var(--text);
}

.sheet-close-btn {
  padding: 0.3rem 0.75rem;
  border-radius: 999px;
  border: 0;
  background: var(--bg-subtle);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 600;
}

.sheet-close-btn:hover {
  background: var(--bg-hover);
}

.sheet-body {
  display: flex;
  flex-direction: column;
  gap: 1.15rem;
  padding: 0.9rem 0.25rem 0.25rem;
  margin-inline: -0.25rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.sheet-section {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding-bottom: 0.95rem;
  border-bottom: 1px solid var(--border-subtle);
}

.sheet-section:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.section-heading {
  font-size: 1rem;
  font-weight: 650;
  color: var(--text);
}

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.zone-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.setting-group-label {
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-muted);
}

.setting-note {
  margin: 0.1rem 0 0;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.segmented {
  display: grid;
  gap: 0.22rem;
  padding: 0.2rem;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.segmented.cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.segmented.cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.segmented.cols-4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.seg-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  border-radius: 8px;
  padding: 0.42rem 0.3rem;
  font-size: 0.8rem;
  font-weight: 500;
}

.seg-btn:hover:not(:disabled):not([aria-pressed="true"]) {
  background: var(--bg-hover);
  color: var(--text);
}

.seg-btn[aria-pressed="true"],
.seg-btn[aria-pressed="true"]:hover {
  background: var(--bg-selected);
  box-shadow: var(--switch-shadow);
  color: var(--text);
  font-weight: 600;
}

.switch-list {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}

.language-row,
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.9rem;
  padding: 0.45rem 0;
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
}

.switch-row:last-child {
  border-bottom: 0;
}

.switch-text {
  display: flex;
  flex-direction: column;
  gap: 0.08rem;
  min-inline-size: 0;
}

.switch-label {
  font-size: 0.88rem;
  font-weight: 500;
  color: var(--text);
}

.switch-hint {
  font-size: 0.78rem;
  color: var(--text-muted);
  line-height: 1.3;
}

.sheet-action-btn {
  inline-size: 100%;
  border-radius: 10px;
  padding: 0.5rem 1rem;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}
</style>
