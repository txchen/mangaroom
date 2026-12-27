import type {
  LibraryResponse,
  ProgressUpdateInput,
  ReadingProgress,
  SeriesManifest,
  SeriesSummary,
  SeriesUnitEntry,
  UnitKind,
} from "../../shared/types.ts";
import { emitAuthExpired, fetchSeriesManifest } from "./api.ts";

const DB_NAME = "mangaroom-local";
const DB_VERSION = 2;
const APP_DIR = `mangaroom-v${DB_VERSION}`;
export const PACK_CACHE_NAME = `mangaroom-packs-v${DB_VERSION}`;
const MAX_UNPINNED_CACHE_BYTES = 64 * 1024 * 1024; // 64 MiB auto-cache budget for online reading

export type StorageBackend = "opfs" | "cache";

export interface OfflineUnitRecord {
  unitId: string;
  seriesSlug: string;
  seriesTitle: string;
  unitKind: UnitKind;
  unitSlug: string;
  unitTitle: string;
  sortOrder: number;
  startPage: number;
  pageCount: number;
  packFiles: string[];
  estimatedBytes: number;
  coverRelPath?: string;
  seriesCoverRelPath?: string;
  downloadedAt: string;
  backend: StorageBackend;
}

export interface OfflineManifestRecord {
  seriesSlug: string;
  manifest: SeriesManifest;
  updatedAt: string;
  backend: StorageBackend;
}

export interface CachedPackRecord {
  packKey: string; // `${seriesSlug}/${packFile}`
  seriesSlug: string;
  packFile: string;
  bytes: number;
  backend: StorageBackend;
  lastAccessedAt: number;
}

export interface PendingProgressRecord {
  volumeId: string;
  payload: ProgressUpdateInput;
  queuedAt: string;
}

interface LocalProgressRecord {
  volumeId: string;
  progress: ReadingProgress;
}

interface CachedLibraryRecord {
  id: string;
  data: LibraryResponse;
  cachedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let detectedBackendPromise: Promise<StorageBackend> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("offline_units")) {
        db.createObjectStore("offline_units", { keyPath: "unitId" });
      }
      if (!db.objectStoreNames.contains("offline_manifests")) {
        db.createObjectStore("offline_manifests", { keyPath: "seriesSlug" });
      }
      if (!db.objectStoreNames.contains("cached_packs")) {
        db.createObjectStore("cached_packs", { keyPath: "packKey" });
      }
      if (!db.objectStoreNames.contains("pending_progress")) {
        db.createObjectStore("pending_progress", { keyPath: "volumeId" });
      }
      if (!db.objectStoreNames.contains("local_progress")) {
        db.createObjectStore("local_progress", { keyPath: "volumeId" });
      }
      if (!db.objectStoreNames.contains("cached_library")) {
        db.createObjectStore("cached_library", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readonly");
  return idbReq<T | undefined>(tx.objectStore(storeName).get(key));
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readonly");
  return idbReq<T[]>(tx.objectStore(storeName).getAll());
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readwrite");
  await idbReq(tx.objectStore(storeName).put(value));
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readwrite");
  await idbReq(tx.objectStore(storeName).delete(key));
}

export async function detectStorageBackend(): Promise<StorageBackend> {
  if (detectedBackendPromise) return detectedBackendPromise;
  detectedBackendPromise = (async () => {
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.storage &&
        typeof navigator.storage.getDirectory === "function"
      ) {
        const root = await navigator.storage.getDirectory();
        const probeDir = await root.getDirectoryHandle(APP_DIR, { create: true });
        const probeFile = await probeDir.getFileHandle(".probe", { create: true });
        if (typeof probeFile.createWritable === "function") {
          const writable = await probeFile.createWritable();
          await writable.write(new Uint8Array([1]));
          await writable.close();
          await probeDir.removeEntry(".probe").catch(() => {});
          return "opfs" as const;
        }
      }
    } catch {
      // Fall back to Cache API when OPFS is unavailable or restricted.
    }
    return "cache" as const;
  })();
  return detectedBackendPromise;
}

async function getOpfsSeriesDir(
  seriesSlug: string,
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const appDir = await root.getDirectoryHandle(APP_DIR, { create });
  return appDir.getDirectoryHandle(seriesSlug, { create });
}

async function writeOpfsRelativeFile(
  seriesSlug: string,
  relPath: string,
  data: Blob | ArrayBuffer | Uint8Array<ArrayBuffer>,
): Promise<void> {
  const segments = relPath.split("/").filter(Boolean);
  let dir = await getOpfsSeriesDir(seriesSlug, true);
  for (let i = 0; i < segments.length - 1; i++) {
    dir = await dir.getDirectoryHandle(segments[i], { create: true });
  }
  const fileName = segments[segments.length - 1];
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

async function readOpfsRelativeFile(seriesSlug: string, relPath: string): Promise<Blob | null> {
  try {
    const segments = relPath.split("/").filter(Boolean);
    let dir = await getOpfsSeriesDir(seriesSlug, false);
    for (let i = 0; i < segments.length - 1; i++) {
      dir = await dir.getDirectoryHandle(segments[i], { create: false });
    }
    const handle = await dir.getFileHandle(segments[segments.length - 1], { create: false });
    return await handle.getFile();
  } catch {
    return null;
  }
}

async function deleteOpfsRelativeFile(seriesSlug: string, relPath: string): Promise<void> {
  try {
    const segments = relPath.split("/").filter(Boolean);
    let dir = await getOpfsSeriesDir(seriesSlug, false);
    for (let i = 0; i < segments.length - 1; i++) {
      dir = await dir.getDirectoryHandle(segments[i], { create: false });
    }
    await dir.removeEntry(segments[segments.length - 1]);
  } catch {
    // Ignore already missing files.
  }
}

function seriesAssetCacheKey(seriesSlug: string, relPath: string): string {
  return `/c/${seriesSlug}/${relPath}`;
}

function packKeyFor(seriesSlug: string, packFile: string): string {
  return `${seriesSlug}/${packFile}`;
}

async function writeAssetBlob(
  backend: StorageBackend,
  seriesSlug: string,
  relPath: string,
  blob: Blob,
  contentType: string,
): Promise<void> {
  if (backend === "opfs") {
    await writeOpfsRelativeFile(seriesSlug, relPath, blob);
    return;
  }
  const cache = await caches.open(PACK_CACHE_NAME);
  await cache.put(
    seriesAssetCacheKey(seriesSlug, relPath),
    new Response(blob, { headers: { "Content-Type": contentType } }),
  );
}

async function readAssetBlob(
  backend: StorageBackend,
  seriesSlug: string,
  relPath: string,
): Promise<Blob | null> {
  if (backend === "opfs") {
    return readOpfsRelativeFile(seriesSlug, relPath);
  }
  const cache = await caches.open(PACK_CACHE_NAME);
  const res = await cache.match(seriesAssetCacheKey(seriesSlug, relPath));
  return res ? await res.blob() : null;
}

async function deleteAssetBlob(
  backend: StorageBackend,
  seriesSlug: string,
  relPath: string,
): Promise<void> {
  if (backend === "opfs") {
    await deleteOpfsRelativeFile(seriesSlug, relPath);
    return;
  }
  const cache = await caches.open(PACK_CACHE_NAME);
  await cache.delete(seriesAssetCacheKey(seriesSlug, relPath));
}

async function fetchWholeAssetBlob(url: string): Promise<Blob> {
  const res = await fetch(url, {
    credentials: "same-origin",
    redirect: "manual",
  });
  if (
    res.type === "opaqueredirect" ||
    res.status === 401 ||
    res.status === 403 ||
    (res.status >= 300 && res.status < 400)
  ) {
    emitAuthExpired();
    throw new Error("Session expired while fetching content");
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (${res.status})`);
  }
  return res.blob();
}

/**
 * Reads a cached pack blob from the shared persistent store (OPFS or Cache API).
 */
export async function readCachedPackBlob(
  seriesSlug: string,
  packFile: string,
): Promise<Blob | null> {
  const key = packKeyFor(seriesSlug, packFile);
  const meta = await idbGet<CachedPackRecord>("cached_packs", key);
  const backend = meta?.backend ?? (await detectStorageBackend());

  const blob = await readAssetBlob(backend, seriesSlug, packFile);
  if (!blob?.size || (meta && blob.size !== meta.bytes)) return null;

  if (meta) {
    meta.lastAccessedAt = Date.now();
    void idbPut("cached_packs", meta).catch(() => {});
  }
  return blob;
}

export async function hasCachedPack(
  seriesSlug: string,
  packFile: string,
  expectedBytes?: number,
): Promise<boolean> {
  const blob = await readCachedPackBlob(seriesSlug, packFile);
  return blob !== null && (expectedBytes === undefined || blob.size === expectedBytes);
}

/**
 * Persists a fetched pack blob into the shared OPFS / Cache API store so online reading
 * and explicit offline downloads share the exact same pack cache.
 */
export async function storeCachedPackBlob(
  seriesSlug: string,
  packFile: string,
  blob: Blob,
  offlineDownload = false,
): Promise<Blob | null> {
  const backend = await detectStorageBackend();
  await writeAssetBlob(backend, seriesSlug, packFile, blob, "application/octet-stream");
  const record: CachedPackRecord = {
    packKey: packKeyFor(seriesSlug, packFile),
    seriesSlug,
    packFile,
    bytes: blob.size,
    backend,
    lastAccessedAt: Date.now(),
  };
  await idbPut("cached_packs", record);
  if (offlineDownload) return null;
  await evictUnpinnedPacksIfNeeded();
  return readAssetBlob(backend, seriesSlug, packFile);
}

// A large series may exceed the online cache budget before its offline records exist.
const activeDownloads = new Set<Set<string>>();

async function getPinnedPackKeys(): Promise<Set<string>> {
  const units = await idbGetAll<OfflineUnitRecord>("offline_units");
  const pinned = new Set<string>();
  for (const keys of activeDownloads) {
    for (const key of keys) pinned.add(key);
  }
  for (const unit of units) {
    for (const packFile of unit.packFiles) {
      pinned.add(packKeyFor(unit.seriesSlug, packFile));
    }
  }
  return pinned;
}

async function evictUnpinnedPacksIfNeeded(): Promise<void> {
  const [packs, pinnedKeys] = await Promise.all([
    idbGetAll<CachedPackRecord>("cached_packs"),
    getPinnedPackKeys(),
  ]);

  const unpinned = packs
    .filter((p) => !pinnedKeys.has(p.packKey))
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

  let unpinnedBytes = unpinned.reduce((sum, p) => sum + p.bytes, 0);
  for (const pack of unpinned) {
    if (unpinnedBytes <= MAX_UNPINNED_CACHE_BYTES) break;
    await deleteAssetBlob(pack.backend, pack.seriesSlug, pack.packFile);
    await idbDelete("cached_packs", pack.packKey);
    unpinnedBytes -= pack.bytes;
  }
}

export function getUniquePacksForUnit(manifest: SeriesManifest, unit: SeriesUnitEntry): string[] {
  const slice = manifest.pages.slice(unit.startPage, unit.startPage + unit.pageCount);
  const seen = new Set<string>();
  for (const p of slice) {
    seen.add(p.pack);
  }
  return [...seen];
}

/**
 * Downloads either a single unit (volume/chapter) or an entire series for offline reading.
 * Reuses any `pack-*.bin` files already cached from online reading or other downloaded units.
 */
export async function downloadUnitsOffline(
  seriesSlug: string,
  unitSlugs: string[] | "all",
  onProgress?: (fraction: number) => void,
): Promise<OfflineUnitRecord[]> {
  const backend = await detectStorageBackend();
  const baseUrl = `/c/${seriesSlug}`;
  const offline = navigator.onLine ? null : await getOfflineSeriesManifest(seriesSlug);
  const manifest = offline ?? (await fetchSeriesManifest(`${baseUrl}/manifest.json`));

  const selectedUnits =
    unitSlugs === "all" ? manifest.units : manifest.units.filter((u) => unitSlugs.includes(u.slug));

  if (selectedUnits.length === 0) {
    throw new Error("No matching units found to download");
  }

  const coverPaths = new Set([manifest.cover]);
  const units = selectedUnits.map((unit) => {
    if (unit.cover) coverPaths.add(unit.cover);
    return { unit, packFiles: getUniquePacksForUnit(manifest, unit) };
  });
  const neededPacks = new Set(units.flatMap(({ packFiles }) => packFiles));

  const totalSteps = 1 + coverPaths.size + neededPacks.size;
  let completed = 0;
  const tick = () => {
    completed += 1;
    onProgress?.(Math.min(1, completed / totalSteps));
  };

  const manifestRec: OfflineManifestRecord = {
    seriesSlug,
    manifest,
    updatedAt: new Date().toISOString(),
    backend,
  };
  await idbPut("offline_manifests", manifestRec);
  await writeAssetBlob(
    backend,
    seriesSlug,
    "manifest.json",
    new Blob([JSON.stringify(manifest)], { type: "application/json" }),
    "application/json; charset=utf-8",
  );
  tick();

  async function saveCover(relCover: string) {
    if (!coverPaths.delete(relCover)) return;
    const existing = await readAssetBlob(backend, seriesSlug, relCover);
    if (!existing) {
      const coverBlob = await fetchWholeAssetBlob(`${baseUrl}/${relCover}`);
      await writeAssetBlob(backend, seriesSlug, relCover, coverBlob, "image/webp");
    }
    tick();
  }

  await saveCover(manifest.cover);
  const downloading = new Set(Array.from(neededPacks, (file) => packKeyFor(seriesSlug, file)));
  activeDownloads.add(downloading);
  try {
    const sizes = new Map(manifest.packs.map((p) => [p.file, p.bytes]));
    const saved: OfflineUnitRecord[] = [];
    for (const { unit, packFiles } of units) {
      if (unit.cover) await saveCover(unit.cover);
      for (const file of packFiles) {
        if (!neededPacks.delete(file)) continue;
        const expected = sizes.get(file);
        if (!(await hasCachedPack(seriesSlug, file, expected))) {
          const blob = await fetchWholeAssetBlob(`${baseUrl}/${file}`);
          if (blob.size !== expected) throw new Error(`Incomplete pack: ${file}`);
          await storeCachedPackBlob(seriesSlug, file, blob, true);
        }
        tick();
      }
      const unitPages = manifest.pages.slice(unit.startPage, unit.startPage + unit.pageCount);
      const estimatedBytes = unitPages.reduce((sum, p) => sum + p.length, 0);
      const rec: OfflineUnitRecord = {
        unitId: unit.id,
        seriesSlug,
        seriesTitle: manifest.title,
        unitKind: unit.kind ?? (manifest.unitKind === "chapter" ? "chapter" : "volume"),
        unitSlug: unit.slug,
        unitTitle: unit.title,
        sortOrder: unit.sortOrder,
        startPage: unit.startPage,
        pageCount: unit.pageCount,
        packFiles,
        estimatedBytes,
        coverRelPath: unit.cover ?? manifest.cover,
        seriesCoverRelPath: manifest.cover,
        downloadedAt: new Date().toISOString(),
        backend,
      };
      await idbPut("offline_units", rec);
      saved.push(rec);
    }

    return saved;
  } finally {
    activeDownloads.delete(downloading);
  }
}

export async function downloadUnitOffline(
  seriesSlug: string,
  unitSlug: string,
  onProgress?: (fraction: number) => void,
): Promise<OfflineUnitRecord> {
  const [saved] = await downloadUnitsOffline(seriesSlug, [unitSlug], onProgress);
  return saved;
}

export async function downloadSeriesOffline(
  seriesSlug: string,
  onProgress?: (fraction: number) => void,
): Promise<OfflineUnitRecord[]> {
  return downloadUnitsOffline(seriesSlug, "all", onProgress);
}

/**
 * Deletes an offline unit with reference-counted pack cleanup:
 * only removes packs no longer referenced by any remaining offline unit of that series.
 */
export async function removeUnitOffline(unitId: string): Promise<void> {
  const target = await idbGet<OfflineUnitRecord>("offline_units", unitId);
  await idbDelete("offline_units", unitId);
  if (!target) return;

  const allUnits = await idbGetAll<OfflineUnitRecord>("offline_units");
  const remainingSeriesUnits = allUnits.filter((u) => u.seriesSlug === target.seriesSlug);

  const stillReferencedPacks = new Set<string>();
  for (const u of remainingSeriesUnits) {
    for (const packFile of u.packFiles) {
      stillReferencedPacks.add(packFile);
    }
  }

  for (const packFile of target.packFiles) {
    if (!stillReferencedPacks.has(packFile)) {
      const key = packKeyFor(target.seriesSlug, packFile);
      const cached = await idbGet<CachedPackRecord>("cached_packs", key);
      const backend = cached?.backend ?? target.backend;
      await deleteAssetBlob(backend, target.seriesSlug, packFile);
      await idbDelete("cached_packs", key);
    }
  }

  // Delete per-unit cover if it isn't the shared series cover.
  const seriesCover = target.seriesCoverRelPath ?? "cover.webp";
  if (target.coverRelPath && target.coverRelPath !== seriesCover) {
    await deleteAssetBlob(target.backend, target.seriesSlug, target.coverRelPath);
  }

  // If zero offline units remain for this series, remove its manifest and series cover.
  if (remainingSeriesUnits.length === 0) {
    await deleteAssetBlob(target.backend, target.seriesSlug, "manifest.json");
    await deleteAssetBlob(target.backend, target.seriesSlug, seriesCover);
    await idbDelete("offline_manifests", target.seriesSlug);
  }
}

export async function removeSeriesOffline(seriesSlug: string): Promise<void> {
  const allUnits = await idbGetAll<OfflineUnitRecord>("offline_units");
  const targetUnits = allUnits.filter((u) => u.seriesSlug === seriesSlug);
  for (const unit of targetUnits) {
    await idbDelete("offline_units", unit.unitId);
  }

  const allPacks = await idbGetAll<CachedPackRecord>("cached_packs");
  for (const pack of allPacks) {
    if (pack.seriesSlug === seriesSlug) {
      await deleteAssetBlob(pack.backend, seriesSlug, pack.packFile);
      await idbDelete("cached_packs", pack.packKey);
    }
  }

  const manifestRec = await idbGet<OfflineManifestRecord>("offline_manifests", seriesSlug);
  const backend = manifestRec?.backend ?? (await detectStorageBackend());
  if (manifestRec) {
    await deleteAssetBlob(backend, seriesSlug, manifestRec.manifest.cover);
    for (const u of manifestRec.manifest.units) {
      if (u.cover) {
        await deleteAssetBlob(backend, seriesSlug, u.cover);
      }
    }
  }
  await deleteAssetBlob(backend, seriesSlug, "manifest.json");
  await idbDelete("offline_manifests", seriesSlug);
}

export async function listOfflineUnits(): Promise<OfflineUnitRecord[]> {
  return idbGetAll<OfflineUnitRecord>("offline_units");
}

export async function getOfflineUnit(unitId: string): Promise<OfflineUnitRecord | null> {
  return (await idbGet<OfflineUnitRecord>("offline_units", unitId)) ?? null;
}

export async function getOfflineSeriesManifest(seriesSlug: string): Promise<SeriesManifest | null> {
  const rec = await idbGet<OfflineManifestRecord>("offline_manifests", seriesSlug);
  return rec?.manifest ?? null;
}

export async function listOfflineManifests(): Promise<OfflineManifestRecord[]> {
  return idbGetAll<OfflineManifestRecord>("offline_manifests");
}

export async function listCachedPacks(): Promise<CachedPackRecord[]> {
  return idbGetAll<CachedPackRecord>("cached_packs");
}

export async function readOfflineCovers(units: OfflineUnitRecord[]) {
  const urls: Record<string, string> = {};
  const seen = new Set<string>();
  for (const { seriesSlug, unitId, backend, coverRelPath, seriesCoverRelPath } of units) {
    const cover = seriesCoverRelPath ?? "cover.webp";
    if (!seen.has(seriesSlug)) {
      seen.add(seriesSlug);
      const blob = await readAssetBlob(backend, seriesSlug, cover);
      if (blob?.size) urls[seriesSlug] = URL.createObjectURL(blob);
    }
    if (coverRelPath && coverRelPath !== cover) {
      const blob = await readAssetBlob(backend, seriesSlug, coverRelPath);
      if (blob?.size) {
        urls[unitId] = URL.createObjectURL(blob);
        urls[seriesSlug] ??= urls[unitId];
      }
    }
  }
  return urls;
}

export function saveCachedSeries(data: SeriesSummary) {
  return idbPut("cached_library", { id: `series:${data.slug}`, data });
}

export async function getCachedSeries(slug: string) {
  const rec = await idbGet<{ data: SeriesSummary }>("cached_library", `series:${slug}`);
  return rec?.data ?? (await getCachedLibrary())?.series.find((s) => s.slug === slug);
}

// Keep the optimistic page and its retry together. Late replies must update neither.
export async function saveLocalProgress(progress: ReadingProgress, input?: ProgressUpdateInput) {
  const db = await openDb();
  const tx = db.transaction(["local_progress", "pending_progress"], "readwrite");
  const local = tx.objectStore("local_progress");
  const pending = tx.objectStore("pending_progress");
  const { volumeId } = progress;
  const current = (await idbReq<LocalProgressRecord | undefined>(local.get(volumeId)))?.progress;
  if (input) {
    const version = Math.max(progress.version, (current?.version ?? 0) + 1);
    progress = { ...progress, version };
    pending.put({ volumeId, payload: { ...input, version }, queuedAt: progress.updatedAt });
  } else {
    if (current && current.version > progress.version) return current;
    pending.delete(volumeId);
  }
  await idbReq(local.put({ volumeId, progress }));
  return progress;
}

export async function getLocalProgress(volumeId: string): Promise<ReadingProgress | null> {
  const rec = await idbGet<LocalProgressRecord>("local_progress", volumeId);
  return rec?.progress ?? null;
}

export async function listLocalProgress(): Promise<ReadingProgress[]> {
  const rows = await idbGetAll<LocalProgressRecord>("local_progress");
  return rows.map((r) => r.progress);
}

export async function listPendingProgress(): Promise<PendingProgressRecord[]> {
  return idbGetAll<PendingProgressRecord>("pending_progress");
}

export async function saveCachedLibrary(data: LibraryResponse): Promise<void> {
  const rec: CachedLibraryRecord = {
    id: "latest",
    data,
    cachedAt: new Date().toISOString(),
  };
  await idbPut("cached_library", rec);
}

export async function getCachedLibrary(): Promise<LibraryResponse | null> {
  const rec = await idbGet<CachedLibraryRecord>("cached_library", "latest");
  return rec?.data ?? null;
}
