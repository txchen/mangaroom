import type {
  FitMode,
  ReaderTheme,
  ReadingDirection,
  ReadingMode,
  ReadingProgress,
  TapZonePreset,
} from "../../shared/types.ts";

export interface DeviceReaderPrefs {
  // Absent overrides follow the current series, even after saving unrelated settings.
  readingMode?: ReadingMode;
  webtoonMode?: boolean;
  fitMode: FitMode;
  cropMargins: boolean;
  splitSpreads: boolean;
  showCornerPage: boolean;
  readingDirection?: ReadingDirection;
  tapZonePreset: TapZonePreset;
  readerTheme: ReaderTheme;
  keepScreenOn: boolean;
  showTransitionCard: boolean;
}

export const DEFAULT_DEVICE_PREFS: DeviceReaderPrefs = {
  fitMode: "contain",
  cropMargins: true,
  splitSpreads: true,
  showCornerPage: true,
  tapZonePreset: "right-left",
  readerTheme: "black",
  keepScreenOn: true,
  showTransitionCard: true,
};

const STORAGE_KEY = "mangaroom:device-prefs:v1";
const LEGACY_CORNER_KEY = "mangaroom:show-corner-page";

function isReadingMode(val: unknown): val is ReadingMode {
  return val === "auto" || val === "single" || val === "double" || val === "vertical";
}

function isFitMode(val: unknown): val is FitMode {
  return val === "contain" || val === "width" || val === "height";
}

function isReadingDirection(val: unknown): val is ReadingDirection {
  return val === "rtl" || val === "ltr";
}

function isTapZonePreset(val: unknown): val is TapZonePreset {
  return val === "right-left" || val === "l-shape" || val === "kindle" || val === "disabled";
}

function isReaderTheme(val: unknown): val is ReaderTheme {
  return val === "black" || val === "dark" || val === "white";
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getStorage(): StorageLike | null {
  const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
  return candidate && typeof candidate.getItem === "function" ? candidate : null;
}

export function loadDevicePrefs(): DeviceReaderPrefs {
  try {
    const storage = getStorage();
    if (!storage) return { ...DEFAULT_DEVICE_PREFS };
    const raw = storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<keyof DeviceReaderPrefs, unknown>>;
      return {
        readingMode: isReadingMode(parsed.readingMode) ? parsed.readingMode : undefined,
        webtoonMode: typeof parsed.webtoonMode === "boolean" ? parsed.webtoonMode : undefined,
        fitMode: isFitMode(parsed.fitMode) ? parsed.fitMode : DEFAULT_DEVICE_PREFS.fitMode,
        cropMargins:
          typeof parsed.cropMargins === "boolean"
            ? parsed.cropMargins
            : DEFAULT_DEVICE_PREFS.cropMargins,
        splitSpreads:
          typeof parsed.splitSpreads === "boolean"
            ? parsed.splitSpreads
            : DEFAULT_DEVICE_PREFS.splitSpreads,
        showCornerPage:
          typeof parsed.showCornerPage === "boolean"
            ? parsed.showCornerPage
            : DEFAULT_DEVICE_PREFS.showCornerPage,
        readingDirection: isReadingDirection(parsed.readingDirection)
          ? parsed.readingDirection
          : undefined,
        tapZonePreset: isTapZonePreset(parsed.tapZonePreset)
          ? parsed.tapZonePreset
          : DEFAULT_DEVICE_PREFS.tapZonePreset,
        readerTheme: isReaderTheme(parsed.readerTheme)
          ? parsed.readerTheme
          : DEFAULT_DEVICE_PREFS.readerTheme,
        keepScreenOn:
          typeof parsed.keepScreenOn === "boolean"
            ? parsed.keepScreenOn
            : DEFAULT_DEVICE_PREFS.keepScreenOn,
        showTransitionCard:
          typeof parsed.showTransitionCard === "boolean"
            ? parsed.showTransitionCard
            : DEFAULT_DEVICE_PREFS.showTransitionCard,
      };
    }

    const legacyCorner = storage.getItem(LEGACY_CORNER_KEY);
    if (legacyCorner !== null) {
      return {
        ...DEFAULT_DEVICE_PREFS,
        showCornerPage: legacyCorner !== "0",
      };
    }
  } catch {
    // Ignore malformed storage or private-mode errors.
  }

  return { ...DEFAULT_DEVICE_PREFS };
}

export function saveDevicePrefs(prefs: DeviceReaderPrefs): void {
  try {
    getStorage()?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota / private-mode errors.
  }
}

export interface HydratedBookProgress {
  pageIndex: number;
  spreadOffset: boolean;
  version: number;
  userEmail: string;
}

/**
 * Extracts only book-level cross-device progress (`pageIndex`, `spreadOffset`, `version`)
 * from a synced progress record, deliberately never importing another device's
 * screen-dependent `readingMode` or `cropMargins`.
 */
export function hydrateBookProgress(
  best: ReadingProgress | null,
  pageCount: number,
): HydratedBookProgress {
  if (!best) {
    return {
      pageIndex: 0,
      spreadOffset: false,
      version: 0,
      userEmail: "reader",
    };
  }

  return {
    pageIndex: Math.max(0, Math.min(best.pageIndex, Math.max(0, pageCount - 1))),
    spreadOffset: Boolean(best.spreadOffset),
    version: best.version,
    userEmail: best.userEmail || "reader",
  };
}
