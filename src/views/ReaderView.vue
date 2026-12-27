<script setup lang="ts">
import { readerColors, setReaderColor } from "../lib/theme.ts";
import { useI18n } from "../lib/i18n.ts";
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, toRefs, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import {
  findSlotIndexForPage,
  formatSlotLabel,
  getVisualPages,
  toSyncReadingMode,
  planSpreads,
  resolveReadingMode,
  supportsDoublePageViewport,
} from "../../shared/spread-planner.ts";
import type {
  TapZonePreset,
  ResolvedReadingMode,
  SeriesManifest,
  SeriesUnitEntry,
  SplitHalf,
} from "../../shared/types.ts";
import VerticalReader from "../components/VerticalReader.vue";
import ReaderSettingsDialog from "../components/ReaderSettingsDialog.vue";
import TapZoneOverlay from "../components/TapZoneOverlay.vue";
import UnitPickerDialog from "../components/UnitPickerDialog.vue";
import PageFrame from "../components/PageFrame.vue";
import { fetchSeriesManifest, fetchVolumeProgress } from "../lib/api.ts";
import { hydrateBookProgress, loadDevicePrefs, saveDevicePrefs } from "../lib/device-prefs.ts";
import { attachStageGestures, type TransformState } from "../lib/gestures.ts";
import { SeriesPageLoader } from "../lib/page-loader.ts";
import { saveProgressWithSync } from "../lib/progress-sync.ts";
import { getLocalProgress, getOfflineSeriesManifest, getOfflineUnit } from "../lib/storage.ts";

const { t } = useI18n();

const props = defineProps<{
  series: string;
  vol: string;
}>();

const router = useRouter();
const volumeId = computed(() => `${props.series}/${props.vol}`);

const prefs = reactive(loadDevicePrefs());
const {
  fitMode,
  cropMargins,
  splitSpreads,
  showCornerPage,
  tapZonePreset,
  readerTheme,
  showTransitionCard,
  keepScreenOn,
} = toRefs(prefs);
const manifest = ref<SeriesManifest | null>(null);
const readingMode = computed({
  get() {
    const layout = manifest.value?.defaultLayout;
    return prefs.readingMode ?? (layout === "webtoon" ? "vertical" : (layout ?? "auto"));
  },
  set(value) {
    prefs.readingMode = value;
  },
});
const webtoonMode = computed({
  get: () => prefs.webtoonMode ?? manifest.value?.defaultLayout === "webtoon",
  set(value) {
    prefs.webtoonMode = value;
  },
});
const readingDirection = computed({
  get: () => prefs.readingDirection ?? manifest.value?.defaultDirection ?? "rtl",
  set(value) {
    prefs.readingDirection = value;
  },
});
const background = computed(() => readerColors[readerTheme.value]);
const isVertical = computed(() => readingMode.value === "vertical");
const card = ref<"prev" | "next" | null>(null);
const guideVisible = ref(false);
let guideTimer: number | undefined;

const loading = ref(true);
const loadError = ref<"openError" | "missingUnit" | null>(null);
const isOfflineBacked = ref(false);

const spreadOffset = ref(false);
const currentPageIndex = ref(0);
const currentSplitHalf = ref<SplitHalf | null>(null);
const progressVersion = ref(0);
const userEmail = ref("reader");

const hudVisible = ref(false);
const dialogOpen = ref(false);
const jumpOpen = ref(false);
const jumpInput = ref("1");
const isFullscreen = ref(false);

const toastMessage = ref("");
const liveAnnouncement = ref("");
const toastEl = ref<HTMLElement | null>(null);

const fullscreenSupported = typeof document !== "undefined" && Boolean(document.fullscreenEnabled);
const wakeLockSupported = Boolean(navigator.wakeLock?.request);
const visible = ref(!document.hidden);
function updateVisibility() {
  visible.value = !document.hidden;
}

watch(
  [visible, keepScreenOn],
  ([active, enabled], _, cleanup) => {
    if (!active || !enabled || !wakeLockSupported) return;
    // A request may resolve after the reader has closed or the tab has been hidden.
    const request = navigator.wakeLock.request("screen").catch(() => null);
    cleanup(() => {
      void request.then((lock) => lock?.release()).catch(() => {});
    });
  },
  { immediate: true },
);

const stageEl = ref<HTMLElement | null>(null);
const scrubberEl = ref<HTMLInputElement | null>(null);
const settings = ref<InstanceType<typeof ReaderSettingsDialog> | null>(null);
const picker = ref<InstanceType<typeof UnitPickerDialog> | null>(null);
const vertical = ref<InstanceType<typeof VerticalReader> | null>(null);
const jumpInputEl = ref<HTMLInputElement | null>(null);

const stageWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1024);
const stageHeight = ref(typeof window !== "undefined" ? window.innerHeight : 768);
const transform = ref<TransformState>({ scale: 1, tx: 0, ty: 0, isDragging: false });
const isSnapAnimating = ref(false);

// Keyed by series-wide PageEntry.index so pages remain cached across unit switches.
const pageUrls = ref<Record<number, string>>({});
const pageErrors = ref<Record<number, string>>({});

let loader: SeriesPageLoader | null = null;
let resizeObserver: ResizeObserver | null = null;
let gestureHandle: ReturnType<typeof attachStageGestures> | null = null;
let saveTimer: number | null = null;
let snapTimer: number | null = null;
let toastTimer: number | null = null;
let generation = 0;
let pendingTransition: { direction: "next" | "prev"; targetSlug: string } | null = null;

const currentUnitIndex = computed(() => {
  if (!manifest.value) return -1;
  return manifest.value.units.findIndex((u) => u.slug === props.vol);
});

const currentUnit = computed<SeriesUnitEntry | null>(() => {
  if (!manifest.value || currentUnitIndex.value < 0) return null;
  return manifest.value.units[currentUnitIndex.value] ?? null;
});

const prevUnit = computed<SeriesUnitEntry | null>(() => {
  if (!manifest.value || currentUnitIndex.value <= 0) return null;
  return manifest.value.units[currentUnitIndex.value - 1] ?? null;
});

const nextUnit = computed<SeriesUnitEntry | null>(() => {
  if (!manifest.value || currentUnitIndex.value < 0) return null;
  return manifest.value.units[currentUnitIndex.value + 1] ?? null;
});

const unitPages = computed(() => {
  if (!manifest.value || !currentUnit.value) return [];
  return manifest.value.pages.slice(
    currentUnit.value.startPage,
    currentUnit.value.startPage + currentUnit.value.pageCount,
  );
});

const unitPageCount = computed(() => currentUnit.value?.pageCount ?? 0);

const canUseDoublePage = computed(() =>
  supportsDoublePageViewport(stageWidth.value, stageHeight.value),
);

const resolvedMode = computed<ResolvedReadingMode>(() =>
  resolveReadingMode(readingMode.value, stageWidth.value, stageHeight.value),
);

const shouldSplitSpreads = computed(
  () =>
    resolvedMode.value === "single" && splitSpreads.value && stageHeight.value > stageWidth.value,
);

const slots = computed(() => {
  if (unitPages.value.length === 0) return [];
  return planSpreads(
    unitPages.value,
    resolvedMode.value,
    spreadOffset.value,
    shouldSplitSpreads.value,
    readingDirection.value,
  );
});

const currentSlotIndex = computed(() =>
  findSlotIndexForPage(slots.value, currentPageIndex.value, currentSplitHalf.value),
);

const currentSlot = computed(() => slots.value[currentSlotIndex.value]);

const visualPageIndices = computed(() =>
  currentSlot.value ? getVisualPages(currentSlot.value, readingDirection.value) : [],
);

const slotLabel = computed(() =>
  formatSlotLabel(currentSlot.value, unitPageCount.value)
    .replace("R", t("rightMark"))
    .replace("L", t("leftMark")),
);

const compactTitle = computed(() => {
  if (!manifest.value || !currentUnit.value) return "";
  const unitShort =
    currentUnit.value.title.split("—")[0]?.trim() ||
    t(
      (currentUnit.value.kind ?? manifest.value.unitKind) === "chapter"
        ? "chapterNumber"
        : "volumeNumber",
      {
        number: currentUnit.value.number,
      },
    );
  return `${manifest.value.title} · ${unitShort}`;
});

const canPrev = computed(
  () => !!card.value || currentSlotIndex.value > 0 || prevUnit.value !== null,
);
const canNext = computed(
  () => !!card.value || currentSlotIndex.value < slots.value.length - 1 || nextUnit.value !== null,
);

const slotColumns = computed<1 | 2>(() => (visualPageIndices.value.length === 2 ? 2 : 1));

const transformStyle = computed(() => ({
  transform: `translate3d(${transform.value.tx}px, ${transform.value.ty}px, 0) scale(${transform.value.scale})`,
}));

function showUnitToast(message: string) {
  if (dialogOpen.value || hudVisible.value || !message) return;
  toastMessage.value = message;
  liveAnnouncement.value = message;

  const doc = document as Document & { ariaNotify?: (text: string) => void };
  if (typeof doc.ariaNotify === "function") {
    try {
      doc.ariaNotify(message);
    } catch {
      // Fallback live region handles announcement.
    }
  }

  const el = toastEl.value;
  if (el) {
    try {
      if (typeof el.showPopover === "function") el.showPopover();
      else el.classList.add("is-open");
    } catch {
      el.classList.add("is-open");
    }
  }

  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  scheduleToastAutoHide();
}

function scheduleToastAutoHide() {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    const el = toastEl.value;
    if (el && el.contains(document.activeElement)) {
      scheduleToastAutoHide();
      return;
    }
    hideUnitToast();
  }, 2400);
}

function hideUnitToast() {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  const el = toastEl.value;
  if (!el) return;
  el.classList.remove("is-open");
  try {
    el.hidePopover?.();
  } catch {
    // Already detached or closed.
  }
}

function openDialog(kind: "settings" | "picker") {
  hideUnitToast();
  jumpOpen.value = false;
  dialogOpen.value = true;
  if (kind === "settings") settings.value?.open();
  else picker.value?.open();
}

async function selectPreset(preset: TapZonePreset) {
  if (preset === tapZonePreset.value) return;
  tapZonePreset.value = preset;
  await settings.value?.close();
  dismissOverlays();
  window.clearTimeout(guideTimer);
  guideVisible.value = true;
  guideTimer = window.setTimeout(() => {
    guideVisible.value = false;
  }, 1100);
}

function syncScrubberCssVars() {
  const input = scrubberEl.value;
  if (!input || !currentUnit.value) return;
  input.style.setProperty("--attr-min", "0");
  input.style.setProperty("--attr-max", String(Math.max(1, currentUnit.value.pageCount - 1)));
  input.style.setProperty("--control-value", String(currentPageIndex.value));
}

function dismissOverlays() {
  hudVisible.value = false;
  jumpOpen.value = false;
}

function saveUnitProgressNow(
  targetVolumeId: string,
  pageIndex: number,
  totalPages: number,
  nextVersion: number,
) {
  void saveProgressWithSync(targetVolumeId, userEmail.value, {
    pageIndex,
    totalPages,
    readingMode: toSyncReadingMode(readingMode.value),
    spreadOffset: spreadOffset.value,
    cropMargins: cropMargins.value,
    version: nextVersion,
  });
}

function scheduleProgressSave(immediate = false) {
  if (!currentUnit.value) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }

  const targetId = volumeId.value;
  const totalPages = currentUnit.value.pageCount;
  // A final pair counts as read even when there is no following unit.
  const pairEnd = currentSlot.value?.pages[1];
  const pageIdx = pairEnd === totalPages - 1 ? pairEnd : currentPageIndex.value;

  const perform = () => {
    saveTimer = null;
    progressVersion.value += 1;
    saveUnitProgressNow(targetId, pageIdx, totalPages, progressVersion.value);
  };

  if (immediate) {
    perform();
  } else {
    saveTimer = window.setTimeout(perform, 180);
  }
}

watch(prefs, saveDevicePrefs);
watch([readingMode, splitSpreads, readingDirection, fitMode, showTransitionCard], () => {
  card.value = null;
  currentSplitHalf.value = null;
  gestureHandle?.resetZoom();
});

function trackPage(index: number) {
  currentPageIndex.value = index;
  currentSplitHalf.value = null;
  scheduleProgressSave();
}

function goToPage(pageIdx: number, autoHideHud = false) {
  if (!currentUnit.value) return;
  const clamped = Math.max(0, Math.min(currentUnit.value.pageCount - 1, pageIdx));
  card.value = null;
  trackPage(clamped);
  vertical.value?.scrollToPage(clamped);
  gestureHandle?.resetZoom();
  if (autoHideHud) dismissOverlays();
}

function switchUnit(slug: string, direction: "prev" | "next" = "next") {
  if (!currentUnit.value || loading.value) return;
  dismissOverlays();
  card.value = null;
  gestureHandle?.resetZoom();
  scheduleProgressSave(true);
  pendingTransition = { direction, targetSlug: slug };
  void router.replace(`/read/${props.series}/${slug}`);
}

function turn(direction: "next" | "prev") {
  if (loading.value || !currentUnit.value) return;
  dismissOverlays();
  const forward = direction === "next";
  if (isVertical.value) {
    vertical.value?.scrollScreen(forward ? 1 : -1);
    return;
  }

  if (card.value && card.value !== direction) {
    card.value = null;
    return;
  }
  const index = currentSlotIndex.value + (forward ? 1 : -1);
  const slot = slots.value[index];
  if (!card.value && slot) {
    isSnapAnimating.value = false;
    currentPageIndex.value = slot.pages[0];
    currentSplitHalf.value = slot.splitHalf ?? null;
    gestureHandle?.resetZoom();
    scheduleProgressSave();
    return;
  }

  const target = forward ? nextUnit.value : prevUnit.value;
  if (!target) {
    if (forward) scheduleProgressSave();
    return;
  }
  if (showTransitionCard.value && !card.value) {
    hideUnitToast();
    card.value = direction;
    scheduleProgressSave();
    return;
  }
  switchUnit(target.slug, direction);
}

function toggleReadingMode() {
  if (!canUseDoublePage.value) return;
  readingMode.value = resolvedMode.value === "double" ? "single" : "double";
}

function setSpreadOffset(enabled: boolean) {
  spreadOffset.value = enabled;
  gestureHandle?.resetZoom();
  scheduleProgressSave();
}

function toggleHud() {
  hideUnitToast();
  const next = !hudVisible.value;
  hudVisible.value = next;
  if (!next) {
    jumpOpen.value = false;
  } else {
    void nextTick(() => syncScrubberCssVars());
  }
}

async function toggleJumpPopover() {
  jumpOpen.value = !jumpOpen.value;
  if (jumpOpen.value) {
    jumpInput.value = String(currentPageIndex.value + 1);
    await nextTick();
    jumpInputEl.value?.focus();
    jumpInputEl.value?.select();
  }
}

async function toggleFullscreen() {
  if (!fullscreenSupported) return;
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch {
    // Fullscreen may be unsupported (e.g., iOS Safari non-PWA).
  }
}

function handleScrubberInput(e: Event) {
  const target = e.target as HTMLInputElement;
  const val = Number(target.value);
  if (Number.isInteger(val)) {
    goToPage(val, false);
  }
}

function handleJumpSubmit() {
  const parsed = Number.parseInt(jumpInput.value, 10);
  if (!Number.isNaN(parsed)) {
    goToPage(parsed - 1, false);
  } else {
    jumpInput.value = String(currentPageIndex.value + 1);
  }
  jumpOpen.value = false;
}

function toSeriesPageIndex(localIndex: number): number {
  return (currentUnit.value?.startPage ?? 0) + localIndex;
}

async function loadPages(localIndices: number[]) {
  const source = loader;
  if (!source || loading.value || !currentUnit.value) return;
  const indices = localIndices.map(toSeriesPageIndex);
  const current = toSeriesPageIndex(currentPageIndex.value);
  if (isVertical.value) indices.sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
  await Promise.all(
    indices.map(async (idx) => {
      try {
        const loaded = await source.loadPage(idx, isVertical.value && idx !== current);
        if (source !== loader) return;
        pageUrls.value[idx] = loaded.url;
        delete pageErrors.value[idx];
      } catch {
        if (source === loader) pageErrors.value[idx] = "pageError";
      }
    }),
  );
  if (!isVertical.value && source === loader) source.prefetchAround(indices);
}

async function initializeUnit() {
  const id = ++generation;
  loading.value = true;
  card.value = null;
  hideUnitToast();
  const transition =
    pendingTransition && pendingTransition.targetSlug === props.vol ? pendingTransition : null;
  pendingTransition = null;

  const sameSeriesActive =
    manifest.value !== null && manifest.value.seriesSlug === props.series && loader !== null;

  if (!sameSeriesActive) {
    pageUrls.value = {};
    pageErrors.value = {};
    loader?.dispose();
    loader = null;
  }

  loadError.value = null;
  hudVisible.value = false;
  jumpOpen.value = false;

  try {
    const offlineUnit = await getOfflineUnit(volumeId.value);
    if (id !== generation) return;
    isOfflineBacked.value = offlineUnit !== null;

    let seriesManifest = sameSeriesActive ? manifest.value! : null;
    if (!seriesManifest) {
      const offlineManifest = await getOfflineSeriesManifest(props.series);
      if (offlineUnit && offlineManifest) {
        seriesManifest = offlineManifest;
      } else {
        try {
          seriesManifest = await fetchSeriesManifest(`/c/${props.series}/manifest.json`);
        } catch (err) {
          if (offlineManifest) {
            seriesManifest = offlineManifest;
          } else {
            throw err;
          }
        }
      }
      if (id !== generation) return;
      manifest.value = seriesManifest;
      loader = new SeriesPageLoader(seriesManifest, isOfflineBacked.value, (idx) => {
        delete pageUrls.value[idx];
      });
    } else {
      loader?.setOfflineBacked(isOfflineBacked.value);
    }

    const unit = seriesManifest.units.find((u) => u.slug === props.vol);
    if (!unit) {
      loadError.value = "missingUnit";
      loading.value = false;
      return;
    }

    // Load existing progress version so seamless transitions still emit monotonic versions.
    const localProgress = await getLocalProgress(volumeId.value);
    let remoteProgress = null;
    if (typeof navigator === "undefined" || navigator.onLine) {
      try {
        remoteProgress = await fetchVolumeProgress(volumeId.value);
      } catch {
        // Offline or transient error: fall back cleanly to local progress.
      }
    }

    if (id !== generation) return;
    const best =
      localProgress && (!remoteProgress || localProgress.version >= remoteProgress.version)
        ? localProgress
        : remoteProgress;

    const hydrated = hydrateBookProgress(best, unit.pageCount);
    progressVersion.value = hydrated.version;
    userEmail.value = hydrated.userEmail;
    spreadOffset.value = hydrated.spreadOffset;

    if (transition?.direction === "next") {
      currentPageIndex.value = 0;
      currentSplitHalf.value = null;
      scheduleProgressSave();
    } else if (transition?.direction === "prev") {
      const lastSlot = slots.value.at(-1);
      currentPageIndex.value = lastSlot ? lastSlot.pages[0] : Math.max(0, unit.pageCount - 1);
      currentSplitHalf.value = lastSlot?.splitHalf ?? null;
      scheduleProgressSave();
    } else {
      currentPageIndex.value = hydrated.pageIndex;
      currentSplitHalf.value = null;
    }

    jumpInput.value = String(currentPageIndex.value + 1);
    loading.value = false;

    await nextTick();
    syncScrubberCssVars();
    if (transition && id === generation) {
      showUnitToast(unit.title);
    }
  } catch {
    if (id !== generation) return;
    loadError.value = "openError";
    loading.value = false;
  }
}

function handleKeyDown(e: KeyboardEvent) {
  if (dialogOpen.value || loading.value || e.altKey || e.ctrlKey || e.metaKey) return;

  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
    if (e.key === "Escape") {
      target.blur();
      jumpOpen.value = false;
    }
    return;
  }

  if (e.key === " " && target?.closest("button, a")) return;
  switch (e.key) {
    case "ArrowLeft":
    case "ArrowRight":
      e.preventDefault();
      turn((e.key === "ArrowLeft") === (readingDirection.value === "rtl") ? "next" : "prev");
      break;
    case "PageDown":
    case " ":
    case "PageUp":
      e.preventDefault();
      turn(e.key === "PageUp" ? "prev" : "next");
      break;
    case "Home":
      e.preventDefault();
      goToPage(0, true);
      break;
    case "End":
      e.preventDefault();
      if (currentUnit.value) goToPage(currentUnit.value.pageCount - 1, true);
      break;
    case "d":
    case "D":
      e.preventDefault();
      toggleReadingMode();
      break;
    case "o":
    case "O":
      e.preventDefault();
      setSpreadOffset(!spreadOffset.value);
      break;
    case "c":
    case "C":
      e.preventDefault();
      cropMargins.value = !cropMargins.value;
      break;
    case "f":
    case "F":
      e.preventDefault();
      void toggleFullscreen();
      break;
    case "Escape":
      if (jumpOpen.value) {
        jumpOpen.value = false;
      } else if (card.value) {
        card.value = null;
      } else if (transform.value.scale > 1.02) {
        gestureHandle?.resetZoom();
      } else {
        toggleHud();
      }
      break;
  }
}

function handleFullscreenChange() {
  isFullscreen.value = Boolean(document.fullscreenElement);
}

watch(
  () => [props.series, props.vol],
  () => {
    void initializeUnit();
  },
);

watch([visualPageIndices, loading, isVertical], () => {
  if (!isVertical.value && !loading.value) void loadPages(visualPageIndices.value);
});

watch([currentPageIndex, currentUnit], () => {
  jumpInput.value = String(currentPageIndex.value + 1);
  syncScrubberCssVars();
});

watch(background, setReaderColor, { immediate: true });

onMounted(() => {
  document.addEventListener("visibilitychange", updateVisibility);
  void initializeUnit();
  window.addEventListener("keydown", handleKeyDown);
  document.addEventListener("fullscreenchange", handleFullscreenChange);

  if (stageEl.value) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        stageWidth.value = entry.contentRect.width;
        stageHeight.value = entry.contentRect.height;
      }
    });
    resizeObserver.observe(stageEl.value);

    gestureHandle = attachStageGestures(stageEl.value, {
      onNext: () => turn("next"),
      onPrev: () => turn("prev"),
      isEnabled: () => !isVertical.value && !dialogOpen.value && !loading.value,
      getTapZonePreset: () => tapZonePreset.value,
      getReadingDirection: () => readingDirection.value,
      onToggleHud: toggleHud,
      canNext: () => canNext.value,
      canPrev: () => canPrev.value,
      onTransformChange: (next) => {
        const wasDragging = Boolean(transform.value.isDragging);
        const nowDragging = Boolean(next.isDragging);
        if (snapTimer !== null) {
          window.clearTimeout(snapTimer);
          snapTimer = null;
        }
        if (wasDragging && !nowDragging && next.scale <= 1.02 && next.tx === 0) {
          isSnapAnimating.value = true;
          snapTimer = window.setTimeout(() => {
            isSnapAnimating.value = false;
            snapTimer = null;
          }, 210);
        } else if (nowDragging) {
          isSnapAnimating.value = false;
        }
        transform.value = next;
      },
    });
  }
});

onUnmounted(() => {
  generation++;
  document.removeEventListener("visibilitychange", updateVisibility);
  window.clearTimeout(guideTimer);
  setReaderColor(null);

  if (saveTimer !== null) {
    scheduleProgressSave(true);
  }
  if (snapTimer !== null) {
    window.clearTimeout(snapTimer);
  }
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  window.removeEventListener("keydown", handleKeyDown);
  document.removeEventListener("fullscreenchange", handleFullscreenChange);
  resizeObserver?.disconnect();
  gestureHandle?.destroy();
  loader?.dispose();
  loader = null;
});
</script>

<template>
  <div
    class="reader-root"
    :style="{ '--reader-bg': background }"
    :data-theme="readerTheme"
    :data-reading-mode="resolvedMode"
    :data-spread-offset="spreadOffset ? 'true' : 'false'"
    :data-crop-margins="cropMargins ? 'true' : 'false'"
    :data-fit-mode="fitMode"
    :data-hud-visible="hudVisible ? 'true' : 'false'"
    :data-offline-backed="isOfflineBacked ? 'true' : 'false'"
    :data-unit-id="volumeId"
  >
    <!-- Top Overlay HUD: single compact row with frosted glass -->
    <header
      class="hud-top"
      :class="{ 'is-visible': hudVisible }"
      :inert="!hudVisible"
      data-hud
      data-testid="hud-top"
    >
      <div class="hud-top-left">
        <RouterLink
          :to="`/series/${props.series}`"
          class="hud-icon-btn"
          :aria-label="t('backSeries')"
          data-testid="reader-back-link"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              d="M15 18l-6-6 6-6"
              fill="none"
              stroke="currentColor"
              stroke-width="2.1"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </RouterLink>
        <span
          v-if="manifest && currentUnit"
          class="hud-title"
          :title="`${manifest.title} — ${currentUnit.title}`"
        >
          {{ compactTitle }}
        </span>
      </div>

      <div class="hud-top-right">
        <span
          v-if="isOfflineBacked"
          class="hud-offline-icon"
          role="img"
          :title="t('saved')"
          :aria-label="t('saved')"
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path
              d="M4.5 10.5 8.2 14.2 15.8 6.3"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>

        <button
          v-if="transform.scale > 1.02"
          type="button"
          class="hud-zoom-pill tabular"
          :aria-label="t('resetZoom')"
          @click="gestureHandle?.resetZoom()"
        >
          {{ Math.round(transform.scale * 100) }}%
        </button>

        <button
          v-if="fullscreenSupported"
          type="button"
          class="hud-icon-btn hud-desktop-only"
          :aria-pressed="isFullscreen"
          :aria-label="t(isFullscreen ? 'exitFullscreen' : 'enterFullscreen')"
          :title="t('fullscreen')"
          @click="toggleFullscreen"
        >
          <svg v-if="!isFullscreen" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
            <path
              d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
            <path
              d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>

        <button
          v-if="manifest && currentUnit"
          type="button"
          class="hud-icon-btn"
          :aria-label="t('contents')"
          aria-haspopup="dialog"
          data-testid="open-chapter-drawer"
          @click="openDialog('picker')"
        >
          <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true">
            <path
              d="M4 6h16M4 12h16M4 18h16"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          class="hud-icon-btn"
          :aria-label="t('readerSettings')"
          aria-haspopup="dialog"
          :title="t('readerSettings')"
          data-testid="open-settings"
          @click="openDialog('settings')"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
              d="M4 7h16M4 17h16M9 4v6M15 14v6"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <div
      ref="stageEl"
      class="reader-stage"
      :class="{
        'fit-scroll': !isVertical && !card && fitMode !== 'contain',
        'is-vertical': isVertical,
      }"
      data-testid="reader-stage"
    >
      <div v-if="loading" class="stage-status">{{ manifest ? "" : t("opening") }}</div>
      <div v-else-if="loadError" class="stage-status error" role="alert" aria-live="polite">
        <p>{{ t(loadError) }}</p>
        <button type="button" class="btn-primary" @click="router.push(`/series/${props.series}`)">
          {{ t("backSeries") }}
        </button>
      </div>

      <VerticalReader
        v-else-if="isVertical && currentUnit"
        :key="volumeId"
        ref="vertical"
        :series-slug="series"
        :unit="currentUnit"
        :next-unit="nextUnit"
        :pages="unitPages"
        :page-urls="pageUrls"
        :page-errors="pageErrors"
        :webtoon-mode="webtoonMode"
        :crop-margins="cropMargins"
        :current-page-index="currentPageIndex"
        :hud-visible="hudVisible"
        :preset="tapZonePreset"
        :direction="readingDirection"
        @request-pages="loadPages"
        @page-change="trackPage"
        @toggle-hud="toggleHud"
        @dismiss-hud="dismissOverlays"
        @turn="turn"
        @go-next-unit="nextUnit && switchUnit(nextUnit.slug)"
      />

      <section
        v-else-if="card && currentUnit"
        class="transition-card"
        data-testid="transition-card"
        aria-live="polite"
      >
        <p>
          {{ t(card === "next" ? "finishedTitle" : "currentTitle", { title: currentUnit.title }) }}
        </p>
        <h2>
          {{
            t(card === "next" ? "nextTitle" : "prevTitle", {
              title: (card === "next" ? nextUnit?.title : prevUnit?.title) ?? "",
            })
          }}
        </h2>
        <button type="button" class="btn-primary" @click="turn(card)">
          {{ t(card === "next" ? "continue" : "goBack") }}
        </button>
      </section>

      <div
        v-else-if="manifest && currentUnit && currentSlot"
        class="spread-canvas"
        :class="{
          'is-animating': isSnapAnimating,
          'is-double-slot': visualPageIndices.length === 2,
        }"
        :style="transformStyle"
        :data-slot-wide="currentSlot.isWide ? 'true' : 'false'"
        :data-slot-pages="currentSlot.pages.join(',')"
        :data-split-half="currentSlot.splitHalf ?? 'none'"
        data-testid="spread-canvas"
      >
        <PageFrame
          v-for="(localIdx, pos) in visualPageIndices"
          :key="`${currentUnit.slug}-${localIdx}-${currentSlot.splitHalf ?? 'full'}`"
          :page="unitPages[localIdx]"
          :display-index="localIdx"
          :image-url="pageUrls[toSeriesPageIndex(localIdx)]"
          :error="pageErrors[toSeriesPageIndex(localIdx)]"
          :crop-margins="cropMargins"
          :fit-mode="fitMode"
          :stage-width="stageWidth"
          :stage-height="stageHeight"
          :slot-columns="slotColumns"
          :split-half="currentSlot.splitHalf"
          :align="visualPageIndices.length === 2 ? (pos === 0 ? 'right' : 'left') : 'center'"
        />
      </div>
    </div>

    <!-- Ultra-minimal corner page indicator when HUD is hidden -->
    <div
      v-if="
        manifest &&
        currentUnit &&
        !loading &&
        !loadError &&
        showCornerPage &&
        !hudVisible &&
        !dialogOpen &&
        !card
      "
      class="corner-page-badge tabular"
      aria-hidden="true"
      data-testid="corner-page-badge"
    >
      {{ slotLabel }}
    </div>

    <!-- Subtle non-blocking unit transition toast (popover="manual") -->
    <div role="region" :aria-label="t('notifications')">
      <div
        id="reader-unit-toast"
        ref="toastEl"
        popover="manual"
        class="mr-unit-toast"
        data-testid="unit-toast"
      >
        <span class="toast-text">{{ toastMessage }}</span>
        <button
          type="button"
          class="toast-dismiss"
          popovertarget="reader-unit-toast"
          popovertargetaction="hide"
          :aria-label="t('dismiss')"
          @click="hideUnitToast"
        >
          ×
        </button>
      </div>
      <div class="sr-only" aria-live="polite">{{ liveAnnouncement }}</div>
    </div>

    <!-- Bottom Floating Glass Capsule HUD -->
    <footer
      v-if="manifest && currentUnit"
      class="hud-bottom"
      :class="{ 'is-visible': hudVisible }"
      :inert="!hudVisible"
      data-hud
      data-testid="hud-bottom"
    >
      <form v-if="jumpOpen" class="jump-popover" data-hud @submit.prevent="handleJumpSubmit">
        <label for="jump-page" class="jump-label">{{ t("jump") }}</label>
        <input
          id="jump-page"
          ref="jumpInputEl"
          v-model="jumpInput"
          type="number"
          inputmode="numeric"
          :min="1"
          :max="currentUnit.pageCount"
          class="jump-input tabular"
          :aria-label="t('jumpNumber')"
        />
        <button type="submit" class="jump-go btn-primary">{{ t("go") }}</button>
      </form>

      <div class="bottom-capsule">
        <button
          type="button"
          class="hud-icon-btn"
          :aria-label="
            t((prevUnit?.kind ?? manifest.unitKind) === 'chapter' ? 'prevChapter' : 'prevVolume')
          "
          data-testid="prev-unit"
          :disabled="!prevUnit"
          @click="prevUnit && switchUnit(prevUnit.slug)"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              d="M5 5v14M19 5l-9 7 9 7"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <div class="scrubber-wrap">
          <label for="page-scrubber" class="sr-only">{{ t("scrubber") }}</label>
          <input
            id="page-scrubber"
            ref="scrubberEl"
            type="range"
            :dir="readingDirection"
            class="mr-slider"
            :min="0"
            :max="Math.max(0, currentUnit.pageCount - 1)"
            :value="currentPageIndex"
            :aria-valuetext="t('page', { page: slotLabel })"
            data-testid="page-scrubber"
            @input="handleScrubberInput"
          />
        </div>

        <button
          type="button"
          class="page-counter-btn tabular"
          :aria-expanded="jumpOpen"
          :aria-label="t('counter')"
          data-testid="page-counter"
          @click="toggleJumpPopover"
        >
          {{ slotLabel }}
        </button>
        <button
          type="button"
          class="hud-icon-btn"
          :aria-label="
            t((nextUnit?.kind ?? manifest.unitKind) === 'chapter' ? 'nextChapter' : 'nextVolume')
          "
          data-testid="next-unit"
          :disabled="!nextUnit"
          @click="nextUnit && switchUnit(nextUnit.slug)"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              d="M19 5v14M5 5l9 7-9 7"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>
    </footer>

    <ReaderSettingsDialog
      ref="settings"
      v-model:reading-mode="readingMode"
      v-model:webtoon-mode="webtoonMode"
      v-model:fit-mode="fitMode"
      v-model:crop-margins="cropMargins"
      v-model:split-spreads="splitSpreads"
      v-model:reading-direction="readingDirection"
      v-model:reader-theme="readerTheme"
      v-model:show-corner-page="showCornerPage"
      v-model:keep-screen-on="keepScreenOn"
      v-model:show-transition-card="showTransitionCard"
      :spread-offset="spreadOffset"
      @update:spread-offset="setSpreadOffset"
      :tap-zone-preset="tapZonePreset"
      @update:tap-zone-preset="selectPreset"
      :resolved-mode="resolvedMode"
      :can-use-double-page="canUseDoublePage"
      :wake-lock-supported="wakeLockSupported"
      :fullscreen-supported="fullscreenSupported"
      :is-fullscreen="isFullscreen"
      @toggle-fullscreen="toggleFullscreen"
      @close="dialogOpen = false"
    />
    <UnitPickerDialog
      v-if="manifest"
      ref="picker"
      :units="manifest.units"
      :unit-kind="manifest.unitKind"
      :active-slug="vol"
      @select="switchUnit"
      @close="dialogOpen = false"
    />
    <TapZoneOverlay :visible="guideVisible" :direction="readingDirection" :preset="tapZonePreset" />
  </div>
</template>

<style scoped>
.reader-root {
  position: relative;
  inline-size: 100vw;
  inline-size: 100dvw;
  block-size: 100vh;
  block-size: 100dvh;
  background: var(--reader-bg);
  --reader-ink: var(--canvas-dark-ink);
  --reader-muted: var(--canvas-dark-muted);
  --reader-surface: var(--canvas-dark-surface);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.reader-stage {
  position: relative;
  flex: 1;
  inline-size: 100%;
  block-size: 100%;
  padding: 0;
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  touch-action: none;
  background: var(--reader-bg);
}
.reader-root[data-theme="white"] {
  --reader-ink: var(--canvas-light-ink);
  --reader-muted: var(--canvas-light-muted);
  --reader-surface: var(--canvas-light-surface);
}
.reader-stage {
  --primary: var(--reader-ink);
  --primary-hover: var(--reader-ink);
  --primary-ink: var(--reader-bg);
}
.reader-stage.is-vertical {
  touch-action: pan-y pinch-zoom;
}
.transition-card {
  text-align: center;
  max-inline-size: min(90%, 26rem);
  color: var(--reader-ink);
}
.transition-card p {
  color: var(--reader-muted);
}
.transition-card h2 {
  font-size: 1.25rem;
  margin-block-end: 1.5rem;
}
.transition-card button {
  border-radius: 999px;
  padding: 0.65rem 1.6rem;
}

.reader-stage.fit-scroll {
  overflow: auto;
  align-items: flex-start;
}

.spread-canvas {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  transform-origin: center center;
  will-change: transform;
}

.spread-canvas.is-double-slot {
  gap: 2px;
}

.spread-canvas.is-animating {
  @media (prefers-reduced-motion: no-preference) {
    transition: transform 190ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.stage-status {
  color: var(--reader-muted);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.85rem;
}

.stage-status.error {
  color: var(--reader-ink);
}

.toast-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.toast-dismiss {
  min-inline-size: 1.5rem;
  min-block-size: 1.5rem;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 1rem;
  line-height: 1;
}

.toast-dismiss:hover {
  color: var(--text);
  background: var(--bg-hover);
}

/* Micro corner page badge when HUD is hidden */
.corner-page-badge {
  position: fixed;
  right: max(0.75rem, env(safe-area-inset-right, 0px));
  bottom: max(0.45rem, env(safe-area-inset-bottom, 0px));
  z-index: 20;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
  font-size: 0.6875rem;
  line-height: 1;
  letter-spacing: 0.02em;
  color: var(--page-label);
  padding: 0.22rem 0.45rem;
  border-radius: 999px;
  background: var(--page-label-bg);
}

/* Top HUD: strictly single compact row with frosted glass */
.hud-top {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: nowrap;
  padding-top: max(0.35rem, env(safe-area-inset-top, 0px));
  padding-bottom: 0.35rem;
  padding-left: max(0.5rem, env(safe-area-inset-left, 0px));
  padding-right: max(0.5rem, env(safe-area-inset-right, 0px));
  background: var(--bg-glass);
  backdrop-filter: blur(20px) saturate(1.2);
  border-bottom: 1px solid var(--border);
  opacity: 0;
  pointer-events: none;
  transition: opacity 160ms ease-out;

  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(-10px);
    transition:
      opacity 160ms ease-out,
      transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.hud-top.is-visible {
  opacity: 1;
  pointer-events: auto;
  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(0);
  }
}

.hud-top-left {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-inline-size: 0;
  flex: 1;
}

.hud-top-right {
  display: flex;
  align-items: center;
  gap: 0.2rem;
  flex-shrink: 0;
}

.hud-title {
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hud-icon-btn {
  flex-shrink: 0;
  inline-size: max(2.25rem, var(--target-size));
  block-size: max(2.25rem, var(--target-size));
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--text);
}

.hud-icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}

.hud-offline-icon {
  inline-size: 1.75rem;
  block-size: 1.75rem;
  display: inline-grid;
  place-items: center;
  border-radius: 999px;
  color: var(--text);
  background: var(--bg-subtle);
}

.hud-zoom-pill {
  min-block-size: 1.85rem;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text);
  font-size: 0.78rem;
}

.hud-desktop-only {
  display: none;
}

@media (min-width: 900px) {
  .hud-desktop-only {
    display: inline-flex;
  }
}

/* Bottom floating glass capsule */
.hud-bottom {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
  padding-bottom: max(0.75rem, env(safe-area-inset-bottom, 0px));
  padding-left: max(0.75rem, env(safe-area-inset-left, 0px));
  padding-right: max(0.75rem, env(safe-area-inset-right, 0px));
  opacity: 0;
  pointer-events: none;
  transition: opacity 160ms ease-out;

  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(12px);
    transition:
      opacity 160ms ease-out,
      transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.hud-bottom.is-visible {
  opacity: 1;
  pointer-events: none;
  @media (prefers-reduced-motion: no-preference) {
    transform: translateY(0);
  }
}

.hud-bottom.is-visible .bottom-capsule,
.hud-bottom.is-visible .jump-popover {
  pointer-events: auto;
}

.bottom-capsule {
  inline-size: min(34rem, 100%);
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem;
  border-radius: 999px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  border: 1px solid var(--border);
  box-shadow: var(--float-shadow);
}

.scrubber-wrap {
  flex: 1;
  min-inline-size: 0;
  display: flex;
  align-items: center;
}

.page-counter-btn {
  flex-shrink: 0;
  padding: 0.25rem 0.6rem;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 0.82rem;
  font-weight: 600;
  white-space: nowrap;
}

.page-counter-btn:hover {
  background: var(--bg-hover);
}

.jump-popover {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.55rem 0.4rem 0.8rem;
  border-radius: 999px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  border: 1px solid var(--border);
  box-shadow: var(--float-shadow);
}

.jump-label {
  font-size: 0.8rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.jump-input {
  inline-size: 3.75rem;
  min-block-size: 2rem;
  padding: 0.2rem 0.45rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text);
  text-align: center;
  font-size: 0.85rem;
}

.jump-go {
  min-block-size: 2rem;
  padding: 0.25rem 0.75rem;
  border-radius: 999px;
  font-size: 0.8rem;
}
</style>
