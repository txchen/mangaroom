<script setup lang="ts">
import { readerColors, setReaderColor } from "../lib/theme.ts";
import { useI18n } from "../lib/i18n.ts";
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, toRefs, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import {
  findSlotIndexForPage,
  formatSlotLabel,
  getVisualPages,
  planSpreads,
  resolveReadingMode,
  supportsDoublePageViewport,
} from "../../shared/spread-planner.ts";
import type {
  CropMode,
  SpreadSlot,
  TapZonePreset,
  ResolvedReadingMode,
  SeriesUnitEntry,
} from "../../shared/types.ts";
import type { Insets } from "../lib/crop.ts";
import ControllerBindingsDialog from "../components/ControllerBindingsDialog.vue";
import {
  actionFor,
  defaultBindings,
  keyboardToken,
  repeats,
  type ControllerAction,
} from "../lib/controller-bindings.ts";
import { startGamepads } from "../lib/gamepad.ts";
import ManualCropDialog from "../components/ManualCropDialog.vue";
import { pagerWindow, turnDuration, type Turn } from "../lib/pager.ts";
import VerticalReader from "../components/VerticalReader.vue";
import ReaderSettingsDialog from "../components/ReaderSettingsDialog.vue";
import TapZoneOverlay from "../components/TapZoneOverlay.vue";
import UnitPickerDialog from "../components/UnitPickerDialog.vue";
import PageFrame from "../components/PageFrame.vue";
import {
  defaultTapZonePreset,
  loadControllerBindings,
  saveControllerBindings,
  loadDevicePrefs,
  saveDevicePrefs,
  loadSeriesCrop,
  saveSeriesCrop,
} from "../lib/device-prefs.ts";
import { attachStageGestures, type TransformState } from "../lib/gestures.ts";
import { SeriesPageLoader } from "../lib/page-loader.ts";
import { useReaderSession } from "../lib/reader-session.ts";

const { t } = useI18n();

const props = defineProps<{
  series: string;
  vol: string;
}>();

const router = useRouter();
const session = useReaderSession(props, {
  ready(data, offline) {
    if (loader) loader.setOfflineBacked(offline);
    else
      loader = new SeriesPageLoader(data, offline, (idx) => {
        delete pageUrls.value[idx];
      });
    landing.value = null;
  },
  resume: (page) => vertical.value?.scrollToPage(page),
  toast: showUnitToast,
  turning: () => !!finishTurn,
  lastSlot: (): SpreadSlot | undefined => slots.value.at(-1),
  position: () => ({
    mode: readingMode.value,
    cropMargins: cropMargins.value,
    pairEnd: currentSlot.value?.pages[1],
  }),
});
const {
  volumeId,
  manifest,
  loading,
  loadError,
  isOfflineBacked,
  spreadOffset,
  currentPageIndex,
  currentSplitHalf,
  adjacentOffsets,
  currentUnit,
  prevUnit,
  nextUnit,
  scheduleProgressSave,
} = session;

const bindings = ref(loadControllerBindings());
const customizedBindings = computed(
  () => JSON.stringify(bindings.value) !== JSON.stringify(defaultBindings()),
);
watch(bindings, saveControllerBindings, { deep: true });
const controllerDialogOpen = ref(false);
const devices = ref<string[]>([]);
let gamepads: ReturnType<typeof startGamepads> | undefined;

const prefs = reactive(loadDevicePrefs());
const { fitMode, splitSpreads, showCornerPage, readerTheme, showTransitionCard, keepScreenOn } =
  toRefs(prefs);
const crop = ref(loadSeriesCrop(props.series, prefs.cropMode));
const cropMargins = computed(() => crop.value.cropMode !== "off");
const editingCrop = ref(false);

function applyCrop(mode: CropMode, insets = crop.value.manualInsets) {
  if (mode !== "off") crop.value.lastMode = mode;
  else if (crop.value.cropMode !== "off") crop.value.lastMode = crop.value.cropMode;
  crop.value.cropMode = mode;
  crop.value.manualInsets = insets;
  saveSeriesCrop(props.series, crop.value);
  scheduleProgressSave();
}

async function selectCrop(mode: CropMode) {
  if (mode !== "manual") return applyCrop(mode);
  await settings.value?.close();
  dismissOverlays();
  editingCrop.value = true;
}

function finishCrop(insets: Insets) {
  applyCrop("manual", insets);
  editingCrop.value = false;
}

const readingMode = computed({
  get() {
    const layout = manifest.value?.defaultLayout;
    return prefs.readingMode ?? (layout === "webtoon" ? "vertical" : (layout ?? "auto"));
  },
  set(value) {
    prefs.readingMode = value;
    scheduleProgressSave();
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
  visible.value = !document.hidden && document.visibilityState !== "hidden";
  if (!visible.value) finishAndFlush();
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
const preview = ref<number | null>(null);
const scrubberPage = computed(() => preview.value ?? currentPageIndex.value);
const settings = ref<InstanceType<typeof ReaderSettingsDialog> | null>(null);
const picker = ref<InstanceType<typeof UnitPickerDialog> | null>(null);
const vertical = ref<InstanceType<typeof VerticalReader> | null>(null);
const jumpInputEl = ref<HTMLInputElement | null>(null);

const stageWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1024);
const stageHeight = ref(typeof window !== "undefined" ? window.innerHeight : 768);
const tapZonePreset = computed(() => prefs.tapZonePreset ?? defaultTapZonePreset(stageWidth.value));
const transform = ref<TransformState>({ scale: 1, tx: 0, ty: 0, isDragging: false });
const track = ref<HTMLElement | null>(null);
let finishTurn: (() => void) | undefined;
let lastTurn = -Infinity;

// Keyed by series-wide PageEntry.index so pages remain cached across unit switches.
const pageUrls = ref<Record<number, string>>({});
const pageErrors = ref<Record<number, string>>({});

let loader: SeriesPageLoader | null = null;
let resizeObserver: ResizeObserver | null = null;
let gestureHandle: ReturnType<typeof attachStageGestures> | null = null;
let pageRequest = 0;
let toastTimer: number | null = null;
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

function edgeSlot(unit: SeriesUnitEntry, edge: Turn) {
  const pages = manifest.value!.pages.slice(unit.startPage, unit.startPage + unit.pageCount);
  const planned = planSpreads(
    pages,
    resolvedMode.value,
    adjacentOffsets.value[unit.slug] ?? false,
    shouldSplitSpreads.value,
    readingDirection.value,
  );
  return edge === "prev" ? planned.at(-1) : planned[0];
}

interface Tile {
  key: string;
  step: number;
  x: number;
  unit: SeriesUnitEntry;
  card: Turn | null;
  slot?: SpreadSlot;
  pages: number[];
}

const landing = ref<Tile | null>(null);
const tiles = computed(() => {
  if (landing.value) return [landing.value];
  const unit = currentUnit.value;
  if (!unit || !currentSlot.value || isVertical.value) return [];
  const result: Tile[] = [];
  for (const item of pagerWindow(
    currentSlotIndex.value,
    slots.value.length,
    card.value,
    readingDirection.value,
    stageWidth.value,
    showTransitionCard.value,
  )) {
    const target =
      item.edge === "next" ? nextUnit.value : item.edge === "prev" ? prevUnit.value : unit;
    if (!target) continue;
    const slot = item.card
      ? undefined
      : item.edge
        ? edgeSlot(target, item.edge)
        : slots.value[item.position];
    result.push({
      key: item.card
        ? "card-" + item.card
        : target.slug + ":" + slot?.pages.join(",") + ":" + slot?.splitHalf,
      step: item.step,
      x: item.x,
      unit: target,
      card: item.card,
      slot,
      pages: slot ? getVisualPages(slot, readingDirection.value) : [],
    });
  }
  return result;
});

const windowPages = computed(() => [
  ...new Set(tiles.value.flatMap((tile) => tile.pages.map((i) => tile.unit.startPage + i))),
]);

const slotLabel = computed(() =>
  preview.value !== null
    ? `${preview.value + 1} / ${unitPageCount.value}`
    : formatSlotLabel(currentSlot.value, unitPageCount.value)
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

const zoomStyle = computed(() =>
  transform.value.scale > 1.02
    ? {
        transform: `translate3d(${transform.value.tx}px, ${transform.value.ty}px, 0) scale(${transform.value.scale})`,
      }
    : {},
);

const trackTransform = (dx: number) => `translate3d(${dx}px, 0, 0)`;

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

const guideKey = "mangaroom:tap-guide-seen:v1";
let checkedGuide = false;

function dismissGuide() {
  guideVisible.value = false;
}

function offerGuide() {
  if (checkedGuide || loading.value || dialogOpen.value || hudVisible.value || card.value) return;
  const images = stageEl.value?.querySelectorAll<HTMLImageElement>(
    isVertical.value
      ? `.vertical-page-item[data-page-index="${currentPageIndex.value}"] img`
      : ".pager-slot:not([inert]) img",
  );
  if (!images?.length || !Array.from(images).every((img) => img.complete && img.naturalWidth))
    return;
  if (!isVertical.value && images.length !== visualPageIndices.value.length) return;
  checkedGuide = true;
  try {
    if (localStorage.getItem(guideKey)) return;
  } catch {
    // Offer the hint once per reader session without storage.
  }
  void showGuide();
}

async function showGuide() {
  if (dialogOpen.value) await settings.value?.close();
  dismissOverlays();
  hideUnitToast();
  guideVisible.value = true;
  checkedGuide = true;
  try {
    localStorage.setItem(guideKey, "1");
  } catch {
    // Storage may be unavailable.
  }
}

function selectPreset(preset: TapZonePreset) {
  const changed = preset !== tapZonePreset.value;
  prefs.tapZonePreset = preset;
  if (!changed) return;
  void showGuide();
}

function dismissOverlays() {
  hudVisible.value = false;
  jumpOpen.value = false;
}

function finishAndFlush() {
  finishTurn?.();
  session.flush();
}

watch([resolvedMode, () => stageWidth.value > stageHeight.value], () => gestureHandle?.resetZoom());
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

function switchUnit(slug: string, position: "start" | "end" | "resume" = "start") {
  if (!currentUnit.value || loading.value) return;
  dismissOverlays();
  card.value = null;
  gestureHandle?.resetZoom();
  session.switchTo(slug, position);
}

function commitTile(tile: Tile) {
  if (tile.card) {
    hideUnitToast();
    card.value = tile.card;
  } else if (tile.unit.slug !== props.vol) {
    landing.value = { ...tile, x: 0, step: 0 };
    switchUnit(tile.unit.slug, tile.step > 0 ? "start" : "end");
    return;
  } else if (tile.slot) {
    card.value = null;
    currentPageIndex.value = tile.slot.pages[0];
    currentSplitHalf.value = tile.slot.splitHalf ?? null;
  }
  gestureHandle?.resetZoom();
  scheduleProgressSave();
}

function turn(direction: Turn | null, drag?: number) {
  finishTurn?.();
  if (loading.value || landing.value || !currentUnit.value) return;
  dismissOverlays();
  if (isVertical.value) {
    vertical.value?.scrollByViewport(direction === "next" ? 1 : -1);
    return;
  }
  const target = direction
    ? tiles.value.find((tile) => tile.step === (direction === "next" ? 1 : -1))
    : undefined;
  if (!target && !drag) {
    if (direction === "next") scheduleProgressSave();
    return;
  }

  const now = performance.now();
  const duration = turnDuration(
    drag !== undefined,
    now - lastTurn < 240,
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
  );
  lastTurn = now;
  const from = drag ?? 0;
  const to = target ? -target.x : 0;
  if (!duration || !track.value?.animate || from === to) {
    if (target) commitTile(target);
    return;
  }

  const animation = track.value.animate(
    [{ transform: trackTransform(from) }, { transform: trackTransform(to) }],
    {
      duration,
      easing: drag === undefined ? "ease-out" : "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    },
  );
  // Cancel the filled transform in the same frame that re-centers the keyed slots.
  const finish = () => {
    if (finishTurn !== finish) return;
    finishTurn = undefined;
    animation.cancel();
    if (target) commitTile(target);
  };
  finishTurn = finish;
  animation.onfinish = finish;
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
  hudVisible.value = !hudVisible.value;
  if (!hudVisible.value) jumpOpen.value = false;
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

function commitScrub() {
  if (preview.value !== null) goToPage(preview.value);
  preview.value = null;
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

async function loadPages(indices: number[]) {
  const source = loader;
  if (!source || loading.value || !currentUnit.value) return;
  if (!navigator.onLine) {
    const unit = currentUnit.value;
    indices = indices.filter((i) => i >= unit.startPage && i < unit.startPage + unit.pageCount);
  }
  const request = ++pageRequest;
  source.setWindow(indices, !isVertical.value);
  const current = toSeriesPageIndex(currentPageIndex.value);
  const priority = isVertical.value ? [current] : visualPageIndices.value.map(toSeriesPageIndex);
  if (isVertical.value) indices.sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
  await Promise.all(
    indices.map(async (idx) => {
      try {
        const loaded = await source.loadPage(idx, !priority.includes(idx));
        if (request !== pageRequest) return;
        pageUrls.value[idx] = loaded.url;
        delete pageErrors.value[idx];
      } catch {
        if (request === pageRequest) pageErrors.value[idx] = "pageError";
      }
    }),
  );
  if (request === pageRequest && !isVertical.value) source.prefetchAround(indices);
}

async function initializeUnit() {
  editingCrop.value = false;
  preview.value = null;
  pageRequest++;
  dismissGuide();
  card.value = null;
  hideUnitToast();
  dismissOverlays();
  if (manifest.value?.seriesSlug !== props.series) {
    crop.value = loadSeriesCrop(props.series, prefs.cropMode);
    pageUrls.value = {};
    pageErrors.value = {};
    loader?.dispose();
    loader = null;
  }
  await session.open();
  if (loadError.value) landing.value = null;
}

function editableFocus() {
  const focused = document.activeElement;
  return (
    focused instanceof HTMLElement &&
    (focused.matches("input, textarea, select") || focused.isContentEditable)
  );
}

function controlsBlocked() {
  return (
    !visible.value ||
    dialogOpen.value ||
    controllerDialogOpen.value ||
    editingCrop.value ||
    guideVisible.value ||
    loading.value ||
    editableFocus()
  );
}

function dispatchController(action: ControllerAction) {
  finishTurn?.();
  if (landing.value) return;
  switch (action) {
    case "nextPage":
    case "prevPage":
      turn(action === "nextPage" ? "next" : "prev");
      break;
    case "nextUnit":
    case "prevUnit": {
      const unit = action === "nextUnit" ? nextUnit.value : prevUnit.value;
      if (unit) switchUnit(unit.slug);
      break;
    }
    case "toggleSpreadOffset":
      setSpreadOffset(!spreadOffset.value);
      showUnitToast(t(spreadOffset.value ? "offsetOn" : "offsetOff"));
      break;
    case "toggleHud":
      toggleHud();
      break;
  }
}

function handleKeyDown(e: KeyboardEvent) {
  if (guideVisible.value) {
    e.preventDefault();
    e.stopPropagation();
    dismissGuide();
    return;
  }
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
  if (controlsBlocked()) {
    if (e.key === "Escape" && jumpOpen.value) {
      jumpInputEl.value?.blur();
      jumpOpen.value = false;
    }
    return;
  }

  const token = keyboardToken(e);
  const action = token && actionFor(bindings.value, token);
  if (action) {
    e.preventDefault();
    if (!e.repeat || repeats(action)) dispatchController(action);
    return;
  }

  if (e.key === " " && e.target instanceof HTMLElement && e.target.closest("button, a")) return;
  finishTurn?.();
  if (landing.value) return;
  switch (e.key) {
    case "ArrowLeft":
    case "ArrowRight":
      e.preventDefault();
      turn((e.key === "ArrowLeft") === (readingDirection.value === "rtl") ? "next" : "prev");
      break;
    case " ":
      e.preventDefault();
      turn(e.shiftKey ? "prev" : "next");
      break;
    case "[":
    case "]":
      e.preventDefault();
      if (!e.repeat) dispatchController(e.key === "]" ? "nextUnit" : "prevUnit");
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
      if (!e.repeat) dispatchController("toggleSpreadOffset");
      break;
    case "c":
    case "C":
      e.preventDefault();
      applyCrop(cropMargins.value ? "off" : (crop.value.lastMode ?? "auto"));
      break;
    case "f":
    case "F":
      e.preventDefault();
      void toggleFullscreen();
      break;
    case "Escape":
      if (e.repeat) return;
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

watch([windowPages, loading, isVertical], () => {
  if (!isVertical.value && !loading.value) void loadPages(windowPages.value);
});

watch(background, setReaderColor, { immediate: true });

onMounted(() => {
  document.addEventListener("visibilitychange", updateVisibility);
  window.addEventListener("pagehide", finishAndFlush);
  void initializeUnit();
  window.addEventListener("keydown", handleKeyDown);
  gamepads = startGamepads({
    devices: (names) => {
      devices.value = names;
    },
    resolve: (token) => (controlsBlocked() ? undefined : actionFor(bindings.value, token)),
    dispatch: dispatchController,
  });
  document.addEventListener("fullscreenchange", handleFullscreenChange);

  if (stageEl.value) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        finishTurn?.();
        stageWidth.value = entry.contentRect.width;
        stageHeight.value = entry.contentRect.height;
      }
    });
    resizeObserver.observe(stageEl.value);

    gestureHandle = attachStageGestures(stageEl.value, {
      onTurn: turn,
      onRelease: turn,
      canWheelPage: () => fitMode.value === "contain",
      isEnabled: () =>
        !guideVisible.value &&
        !isVertical.value &&
        !dialogOpen.value &&
        !editingCrop.value &&
        !loading.value &&
        !landing.value,
      getTapZonePreset: () => tapZonePreset.value,
      getReadingDirection: () => readingDirection.value,
      onToggleHud: toggleHud,
      canNext: () => tiles.value.some((tile) => tile.step === 1),
      canPrev: () => tiles.value.some((tile) => tile.step === -1),
      onTransformChange: (next) => {
        transform.value = next;
      },
    });
  }
});

onUnmounted(() => {
  document.removeEventListener("visibilitychange", updateVisibility);
  setReaderColor(null);

  pageRequest++;
  window.removeEventListener("pagehide", finishAndFlush);
  finishTurn?.();
  session.close();
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  gamepads?.stop();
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
    :data-crop-mode="crop.cropMode"
    @pointerdown.capture="finishTurn?.()"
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
          v-if="!isVertical"
          type="button"
          class="hud-icon-btn"
          :title="t('showZones')"
          :aria-label="t('showZones')"
          data-testid="hud-zones"
          @click="showGuide"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M9.4 9a2.65 2.65 0 1 1 4.1 2.3c-1 .65-1.5 1-1.5 2.2M12 17v.1" />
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
        'is-zoomed': transform.scale > 1.02,
      }"
      :inert="guideVisible"
      data-testid="reader-stage"
      @load.capture="offerGuide"
    >
      <div v-if="loading && !landing" class="stage-status">{{ manifest ? "" : t("opening") }}</div>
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
        :crop="crop"
        :current-page-index="currentPageIndex"
        :hud-visible="hudVisible"
        :preset="tapZonePreset"
        :direction="readingDirection"
        @request-pages="loadPages($event.map(toSeriesPageIndex))"
        @page-change="trackPage"
        @toggle-hud="toggleHud"
        @dismiss-hud="dismissOverlays"
        @turn="turn"
        @go-next-unit="nextUnit && switchUnit(nextUnit.slug)"
      />

      <div
        v-else-if="manifest && currentUnit"
        ref="track"
        class="pager-track"
        :style="{ transform: trackTransform(transform.scale <= 1.02 ? transform.tx : 0) }"
      >
        <div
          v-for="tile in tiles"
          :key="tile.key"
          class="pager-slot"
          :class="{ 'fit-page': !tile.card && fitMode !== 'contain' }"
          :inert="tile.step !== 0"
          :style="{ transform: trackTransform(tile.x) }"
        >
          <section
            v-if="tile.card"
            class="transition-card"
            :data-testid="tile.step === 0 ? 'transition-card' : undefined"
            aria-live="polite"
          >
            <p>
              {{
                t(tile.card === "next" ? "finishedTitle" : "currentTitle", {
                  title: currentUnit.title,
                })
              }}
            </p>
            <h2>
              {{ t(tile.card === "next" ? "nextTitle" : "prevTitle", { title: tile.unit.title }) }}
            </h2>
            <button type="button" class="btn-primary" @click="turn(tile.card)">
              {{ t(tile.card === "next" ? "continue" : "goBack") }}
            </button>
          </section>
          <div
            v-else-if="tile.slot"
            class="spread-canvas"
            :style="tile.step === 0 ? zoomStyle : undefined"
            :data-slot-wide="tile.slot.isWide"
            :data-slot-pages="tile.slot.pages.join(',')"
            :data-split-half="tile.slot.splitHalf ?? 'none'"
            :data-testid="tile.step === 0 ? 'spread-canvas' : undefined"
          >
            <PageFrame
              v-for="(localIdx, pos) in tile.pages"
              :key="localIdx"
              :page="manifest.pages[tile.unit.startPage + localIdx]"
              :display-index="localIdx"
              :image-url="pageUrls[tile.unit.startPage + localIdx]"
              :error="pageErrors[tile.unit.startPage + localIdx]"
              :crop="crop"
              :fit-mode="fitMode"
              :stage-width="stageWidth"
              :stage-height="stageHeight"
              :facing="
                tile.pages.length === 2
                  ? manifest.pages[tile.unit.startPage + tile.pages[1 - pos]]
                  : undefined
              "
              :split-half="tile.slot.splitHalf"
              :align="tile.pages.length === 2 ? (pos === 0 ? 'right' : 'left') : 'center'"
            />
          </div>
        </div>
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

      <div class="bottom-capsule" :class="{ 'is-rtl': readingDirection === 'rtl' }">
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
            type="range"
            :dir="readingDirection"
            class="mr-slider"
            :min="0"
            :max="Math.max(0, currentUnit.pageCount - 1)"
            :value="scrubberPage"
            :style="{
              '--attr-max': Math.max(1, unitPageCount - 1),
              '--control-value': scrubberPage,
            }"
            :aria-valuetext="t('page', { page: slotLabel })"
            data-testid="page-scrubber"
            @input="preview = ($event.target as HTMLInputElement).valueAsNumber"
            @change="commitScrub"
            @pointerup="commitScrub"
            @pointercancel="preview = null"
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
      :customized-bindings="customizedBindings"
      @configure-controller="controllerDialogOpen = true"
      v-model:reading-mode="readingMode"
      v-model:webtoon-mode="webtoonMode"
      v-model:fit-mode="fitMode"
      :crop-mode="crop.cropMode"
      @update:crop-mode="selectCrop"
      @show-zones="showGuide"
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
    <ControllerBindingsDialog
      v-if="controllerDialogOpen"
      v-model="bindings"
      :devices="devices"
      @capture="gamepads?.capture($event)"
      @close="controllerDialogOpen = false"
    />
    <UnitPickerDialog
      v-if="manifest"
      ref="picker"
      :units="manifest.units"
      :unit-kind="manifest.unitKind"
      :active-slug="vol"
      @select="switchUnit($event, 'resume')"
      @close="dialogOpen = false"
    />
    <ManualCropDialog
      v-if="editingCrop"
      :initial="crop.manualInsets"
      @done="finishCrop"
      @cancel="editingCrop = false"
      v-slot="{ width, height, insets }"
    >
      <PageFrame
        v-for="(localIdx, pos) in visualPageIndices"
        :key="localIdx"
        :page="unitPages[localIdx]"
        :display-index="localIdx"
        :image-url="pageUrls[toSeriesPageIndex(localIdx)]"
        :error="pageErrors[toSeriesPageIndex(localIdx)]"
        :crop="{ cropMode: 'manual', manualInsets: insets }"
        fit-mode="contain"
        :stage-width="width"
        :stage-height="height"
        :facing="visualPageIndices.length === 2 ? unitPages[visualPageIndices[1 - pos]] : undefined"
        :split-half="currentSlot?.splitHalf"
        :align="visualPageIndices.length === 2 ? (pos === 0 ? 'right' : 'left') : 'center'"
      />
    </ManualCropDialog>
    <TapZoneOverlay
      :visible="guideVisible"
      :direction="readingDirection"
      :preset="tapZonePreset"
      :vertical="isVertical"
      @dismiss="dismissGuide"
    />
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

.pager-track,
.pager-slot {
  position: absolute;
  inset: 0;
}

.pager-track {
  will-change: transform;
}

.pager-slot {
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: clip;
}

.pager-slot.fit-page {
  overflow: auto;
  align-items: flex-start;
  justify-content: safe center;
  overscroll-behavior: contain;
}

.reader-stage.fit-scroll:not(.is-zoomed) {
  touch-action: pan-x pan-y;
}

.reader-root[data-fit-mode="width"] .reader-stage.fit-scroll:not(.is-zoomed) {
  touch-action: pan-y;
}

.reader-stage.is-zoomed .pager-slot {
  touch-action: none;
}

.spread-canvas {
  display: flex;
  gap: 0;
  align-items: center;
  flex: none;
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

.bottom-capsule.is-rtl {
  flex-direction: row-reverse;
}
.bottom-capsule.is-rtl .hud-icon-btn svg {
  transform: scaleX(-1);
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
