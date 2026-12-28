export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageEntry {
  index: number;
  pack: string;
  offset: number;
  length: number;
  mime?: "image/webp" | "image/avif" | "image/jpeg" | "image/png";
  width: number;
  height: number;
  isSpread: boolean;
  cropBox: CropBox;
}

export interface PackEntry {
  file: string;
  bytes: number;
}

export type UnitKind = "volume" | "chapter";

export type SeriesUnitKind = UnitKind | "mixed";

export interface SeriesUnitEntry {
  kind: UnitKind;
  id: string;
  slug: string;
  title: string;
  number: number;
  sortOrder: number;
  startPage: number;
  pageCount: number;
  cover?: string;
  coverBytes?: number;
  sourceHash?: string;
}

export interface SeriesMetadata {
  originalTitle?: string | null;
  status?: "completed" | "ongoing" | null;
  tags?: string[] | null;
  defaultDirection?: ReadingDirection | null;
  defaultLayout?: ReadingMode | "webtoon" | null;
  bangumiId?: number | null;
}

export interface SeriesManifest extends SeriesMetadata {
  version: 1;
  seriesSlug: string;
  title: string;
  author: string;
  description: string;
  unitKind: SeriesUnitKind;
  cover: string;
  pageCount: number;
  totalBytes: number;
  packs: PackEntry[];
  units: SeriesUnitEntry[];
  pages: PageEntry[];
}

export type ReadingMode = SyncReadingMode | "vertical";
export type SyncReadingMode = "auto" | "single" | "double";
export type ResolvedReadingMode = "single" | "double" | "vertical";
export type ReadingDirection = "rtl" | "ltr";
export type CropMode = "off" | "auto" | "aggressive" | "manual";
export type TapZonePreset =
  | "right-hand"
  | "left-hand"
  | "right-left"
  | "l-shape"
  | "kindle"
  | "disabled";
export type ReaderTheme = "black" | "dark" | "white";
export type FitMode = "contain" | "height" | "width";
export type SplitHalf = "left" | "right";

export interface ReadingProgress {
  userEmail: string;
  volumeId: string;
  pageIndex: number;
  totalPages: number;
  readingMode: SyncReadingMode;
  spreadOffset: boolean;
  cropMargins: boolean;
  version: number;
  updatedAt: string;
}

export interface ProgressState {
  volumeId: string;
  revision: number;
  progress: ReadingProgress | null;
}

export interface ProgressUpdateInput {
  baseRevision: number;
  pageIndex: number;
  totalPages: number;
  readingMode: SyncReadingMode;
  spreadOffset: boolean;
  cropMargins: boolean;
  version: number;
  updatedAt?: string;
}

export interface UnitSummary {
  id: string;
  seriesSlug: string;
  slug: string;
  title: string;
  volumeNumber: number;
  sortOrder: number;
  startPage: number;
  unitKind: UnitKind;
  pageCount: number;
  totalBytes: number;
  coverPath: string;
  manifestPath: string;
  updatedAt: string;
  progress: ReadingProgress | null;
  revision: number;
}

export interface SeriesSummary extends SeriesMetadata {
  isFavorite?: boolean;
  slug: string;
  title: string;
  author: string;
  description: string;
  unitKind: SeriesUnitKind;
  coverPath: string;
  manifestPath: string;
  assetShard: string;
  unitCount: number;
  pageCount: number;
  totalBytes: number;
  updatedAt: string;
  units: UnitSummary[];
}

export interface ContinueReadingItem {
  seriesSlug: string;
  seriesTitle: string;
  seriesCoverPath: string;
  unitKind: UnitKind;
  unit: UnitSummary;
}

export interface LibraryUser {
  email: string;
  mode: "access" | "local-dev";
}

export interface LibraryResponse {
  user: LibraryUser;
  series: SeriesSummary[];
  continueReading: ContinueReadingItem[];
}

export interface SeriesDetailResponse {
  user: LibraryUser;
  series: SeriesSummary;
}

export interface SpreadSlot {
  slotIndex: number;
  /** Logical page indices (unit-local) in reading order: [first] or [first, second]. */
  pages: [number] | [number, number];
  isWide: boolean;
  /** Present when a wide spread is split into halves in portrait single-page mode. */
  splitHalf?: SplitHalf;
}
