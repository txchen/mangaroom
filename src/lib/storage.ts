import type {
  LibraryResponse,
  ProgressUpdateInput,
  ReadingProgress,
  ProgressState,
  SeriesManifest,
  SeriesSummary,
  SeriesUnitEntry,
  UnitKind,
} from "../../shared/types.ts";
import { emitAuthExpired, fetchSeriesManifest, readerEmail } from "./api.ts";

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
  volumeId: [string, string];
  payload: ProgressUpdateInput;
  stamp: string;
}

interface LocalProgressRecord {
  volumeId: [string, string];
  progress: ReadingProgress | null;
  revision: number;
  stamp: string;
  dirty: boolean;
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

function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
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
  tx.objectStore(storeName).put(value);
  await transactionDone(tx);
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).delete(key);
  await transactionDone(tx);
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

  if (meta && Date.now() - meta.lastAccessedAt > 60_000) {
    void seriesLock(seriesSlug, async () => {
      const latest = await idbGet<CachedPackRecord>("cached_packs", key);
      if (latest) await idbPut("cached_packs", { ...latest, lastAccessedAt: Date.now() });
    }).catch(() => {});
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

function seriesLock<T>(slug: string, task: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("mangaroom-packs:" + slug, task) : task();
}

export async function storeCachedPackBlob(seriesSlug: string, packFile: string, blob: Blob) {
  const backend = await seriesLock(seriesSlug, () => writePack(seriesSlug, packFile, blob));
  await evictUnpinnedPacksIfNeeded();
  return readAssetBlob(backend, seriesSlug, packFile);
}

async function writePack(seriesSlug: string, packFile: string, blob: Blob) {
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
  return backend;
}

async function getPinnedPackKeys(): Promise<Set<string>> {
  const units = await listOfflineUnits();
  const pinned = new Set<string>();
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
    await seriesLock(pack.seriesSlug, async () => {
      const latest = await idbGet<CachedPackRecord>("cached_packs", pack.packKey);
      if (
        !latest ||
        latest.lastAccessedAt !== pack.lastAccessedAt ||
        (await getPinnedPackKeys()).has(pack.packKey)
      )
        return;
      await deleteAssetBlob(latest.backend, pack.seriesSlug, pack.packFile);
      await idbDelete("cached_packs", pack.packKey);
      unpinnedBytes -= pack.bytes;
    });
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

export class IncompatibleDownload extends Error {}

async function checkSavedMappings(slug: string, manifest: SeriesManifest) {
  const saved = (await listOfflineUnits()).filter((u) => u.seriesSlug === slug);
  if (!saved.length) return;
  const old = await getOfflineSeriesManifest(slug);
  const sizes = new Map(manifest.packs.map((p) => [p.file, p.bytes]));
  for (const record of saved) {
    const from = old?.units.find((u) => u.id === record.unitId);
    const to = manifest.units.find((u) => u.id === record.unitId);
    if (
      !old ||
      !from ||
      !to ||
      from.slug !== to.slug ||
      from.pageCount !== to.pageCount ||
      record.packFiles.some(
        (file) => old.packs.find((p) => p.file === file)?.bytes !== sizes.get(file),
      )
    )
      throw new IncompatibleDownload();
    for (let i = 0; i < from.pageCount; i++) {
      const a = old.pages[from.startPage + i];
      const b = manifest.pages[to.startPage + i];
      if (
        !a ||
        !b ||
        a.pack !== b.pack ||
        a.offset !== b.offset ||
        a.length !== b.length ||
        a.mime !== b.mime
      )
        throw new IncompatibleDownload();
    }
  }
}

export function downloadUnitsOffline(
  seriesSlug: string,
  unitSlugs: string[] | "all",
  onProgress?: (fraction: number) => void,
) {
  return seriesLock(seriesSlug, () => downloadLocked(seriesSlug, unitSlugs, onProgress));
}

async function downloadLocked(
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
  await checkSavedMappings(seriesSlug, manifest);
  await idbPut("offline_manifests", manifestRec);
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
        await writePack(seriesSlug, file, blob);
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
}

/**
 * Deletes an offline unit with reference-counted pack cleanup:
 * only removes packs no longer referenced by any remaining offline unit of that series.
 */
export async function removeUnitOffline(unitId: string): Promise<void> {
  const record = await getOfflineUnit(unitId);
  if (record) await seriesLock(record.seriesSlug, () => removeUnitLocked(unitId));
}

async function removeUnitLocked(unitId: string) {
  const target = await getOfflineUnit(unitId);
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

export function removeSeriesOffline(seriesSlug: string) {
  return seriesLock(seriesSlug, () => removeSeriesLocked(seriesSlug));
}

async function removeSeriesLocked(seriesSlug: string) {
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
  return idbPut("cached_library", { id: [readerEmail(), data.slug], data });
}

export async function getCachedSeries(slug: string) {
  const email = readerEmail();
  if (!email) return;
  const rec = await idbGet<{ data: SeriesSummary }>("cached_library", [email, slug]);
  return rec?.data ?? (await getCachedLibrary())?.series.find((s) => s.slug === slug);
}

export async function saveCachedFavorite(slug: string, favorite: boolean) {
  const email = readerEmail();
  if (!email) return;
  const db = await openDb();
  const tx = db.transaction("cached_library", "readwrite");
  const cache = tx.objectStore("cached_library");
  const done = transactionDone(tx);
  const library = await idbReq<{ data: LibraryResponse } | undefined>(cache.get([email, ""]));
  const series = library?.data.series.find((s) => s.slug === slug);
  if (series) {
    series.isFavorite = favorite;
    cache.put(library);
  }
  const detail = await idbReq<{ data: SeriesSummary } | undefined>(cache.get([email, slug]));
  if (detail) {
    detail.data.isFavorite = favorite;
    cache.put(detail);
  }
  await done;
}

export function saveCachedLibrary(data: LibraryResponse) {
  return idbPut("cached_library", { id: [data.user.email, ""], data });
}

export async function getCachedLibrary() {
  const email = readerEmail();
  if (!email) return null;
  const rec = await idbGet<{ data: LibraryResponse }>("cached_library", [email, ""]);
  return rec?.data ?? null;
}

// Compound keys exclude legacy ownerless rows without migrating them to the next login.
function readerRange(email: string) {
  return IDBKeyRange.bound([email], [email, []]);
}

export async function listPendingProgress() {
  const email = readerEmail();
  if (!email) return [];
  const db = await openDb();
  return idbReq<PendingProgressRecord[]>(
    db.transaction("pending_progress").objectStore("pending_progress").getAll(readerRange(email)),
  );
}

export function getPendingProgress(email: string, id: string) {
  return idbGet<PendingProgressRecord>("pending_progress", [email, id]);
}

async function readProgress(store: IDBObjectStore, email: string, id?: string) {
  const rows = await idbReq<LocalProgressRecord[]>(
    store.getAll(id ? [email, id] : readerRange(email)),
  );
  return new Map(rows.map((row) => [row.volumeId[1], row]));
}

export async function progressSnapshot(id?: string) {
  const email = readerEmail();
  if (!email) return new Map<string, LocalProgressRecord>();
  const db = await openDb();
  return readProgress(db.transaction("local_progress").objectStore("local_progress"), email, id);
}

export function getLocalProgress(id: string) {
  const email = readerEmail();
  if (email) return idbGet<LocalProgressRecord>("local_progress", [email, id]);
}

export async function enqueueProgress(
  email: string,
  id: string,
  input: ProgressUpdateInput & { updatedAt: string },
) {
  if (email !== readerEmail()) return;
  const db = await openDb();
  const tx = db.transaction(["local_progress", "pending_progress"], "readwrite");
  const local = tx.objectStore("local_progress");
  const volumeId = [email, id];
  const current = await idbReq<LocalProgressRecord | undefined>(local.get(volumeId));
  if ((current?.revision ?? 0) !== input.baseRevision) return;
  const version = Math.max(input.version, (current?.progress?.version ?? 0) + 1);
  const payload = { ...input, version };
  const progress = { ...payload, volumeId: id, userEmail: email };
  const stamp = crypto.randomUUID();
  local.put({ volumeId, revision: input.baseRevision, progress, stamp, dirty: true });
  tx.objectStore("pending_progress").put({ volumeId, payload, stamp });
  await transactionDone(tx);
  return stamp;
}

// A clean read, manual reset and PUT acknowledgement share one atomic compare-and-commit.
export async function reconcileProgress(
  states: ProgressState[],
  guard?: Map<string, LocalProgressRecord> | PendingProgressRecord,
) {
  const email = readerEmail();
  if (!email || !states.length) return;
  const db = await openDb();
  const tx = db.transaction(["local_progress", "pending_progress"], "readwrite");
  const local = tx.objectStore("local_progress");
  const pending = tx.objectStore("pending_progress");
  const rows = await readProgress(
    local,
    email,
    states.length === 1 ? states[0].volumeId : undefined,
  );
  for (const state of states) {
    const { volumeId: id, revision, progress } = state;
    const current = rows.get(id);
    if (guard && !(guard instanceof Map)) {
      if (guard.volumeId[0] !== email || current?.stamp !== guard.stamp) continue;
    } else if (current) {
      const preserve = guard
        ? guard.get(id)?.stamp !== current.stamp || (current.dirty && revision <= current.revision)
        : revision <= current.revision;
      if (preserve) {
        state.progress = current.progress;
        state.revision = current.revision;
        continue;
      }
      if (
        !current.dirty &&
        revision === current.revision &&
        current.progress?.version === progress?.version &&
        current.progress?.updatedAt === progress?.updatedAt &&
        current.progress?.pageIndex === progress?.pageIndex
      )
        continue;
    }
    const volumeId = [email, id];
    local.put({ volumeId, revision, progress, stamp: crypto.randomUUID(), dirty: false });
    if (current?.dirty) pending.delete(volumeId);
  }
  await transactionDone(tx);
}
