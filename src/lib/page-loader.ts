import type { PageEntry, SeriesManifest } from "../../shared/types.ts";
import { emitAuthExpired } from "./api.ts";
import { readCachedPackBlob, storeCachedPackBlob } from "./storage.ts";

export interface LoadedPage {
  index: number;
  url: string;
  source: "ram" | "cache" | "network";
}

const MAX_MEMORY_PACKS = 2;
const RANGE_THRESHOLD = 2 * 1024 * 1024;
const MAX_CACHED_OBJECT_URLS = 48;
const PACK_PREFETCH_LOOKAHEAD = 6;

interface PageSlice {
  blob: Blob;
  source: LoadedPage["source"];
}

interface PendingPage {
  page: PageEntry;
  prefetch: boolean;
  resolve: (value: PageSlice) => void;
  reject: (error: unknown) => void;
}

interface PackStream {
  abort: AbortController;
  started?: boolean;
  pending: Set<PendingPage>;
  buffer?: Uint8Array<ArrayBuffer>;
  received: number;
  range?: Promise<void>;
}

function highRes(page: PageEntry) {
  return page.width * page.height >= 4_000_000;
}

function slicePage(pack: Blob, page: PageEntry): Blob {
  return pack.slice(page.offset, page.offset + page.length, page.mime ?? "image/webp");
}

export class SeriesPageLoader {
  readonly manifest: SeriesManifest;
  private readonly baseUrl: string;
  private readonly onEvict?: (seriesPageIndex: number) => void;
  private readonly packRamCache = new Map<string, Blob>();
  private readonly packInflight = new Map<string, PackStream>();
  private active = new Set<number>();
  private readonly urlCache = new Map<number, LoadedPage>();
  private readonly pageInflight = new Map<number, Promise<LoadedPage>>();
  private readonly packLastPageIndex = new Map<string, number>();
  private readonly packOrderIndex = new Map<string, number>();
  private offlineBacked: boolean;
  private disposed = false;

  constructor(
    manifest: SeriesManifest,
    offlineBacked = false,
    onEvict?: (seriesPageIndex: number) => void,
  ) {
    this.manifest = manifest;
    this.offlineBacked = offlineBacked;
    this.onEvict = onEvict;
    this.baseUrl = `/c/${manifest.seriesSlug}`;

    for (let i = 0; i < manifest.packs.length; i++) {
      this.packOrderIndex.set(manifest.packs[i].file, i);
    }
    for (const page of manifest.pages) {
      const prev = this.packLastPageIndex.get(page.pack) ?? -1;
      if (page.index > prev) {
        this.packLastPageIndex.set(page.pack, page.index);
      }
    }
  }

  setOfflineBacked(value: boolean): void {
    this.offlineBacked = value;
  }

  async loadPage(seriesPageIndex: number, prefetch = false): Promise<LoadedPage> {
    if (this.disposed) {
      throw new Error("SeriesPageLoader disposed");
    }

    const existing = this.urlCache.get(seriesPageIndex);
    if (existing) {
      // Refresh LRU position.
      this.urlCache.delete(seriesPageIndex);
      this.urlCache.set(seriesPageIndex, existing);
      return existing;
    }

    const pending = this.pageInflight.get(seriesPageIndex);
    if (pending) return pending;

    const task = this.fetchAndDecodePage(seriesPageIndex, prefetch).finally(() => {
      if (this.pageInflight.get(seriesPageIndex) === task)
        this.pageInflight.delete(seriesPageIndex);
    });
    this.pageInflight.set(seriesPageIndex, task);
    return task;
  }

  private nextPack(index: number) {
    const file = this.manifest.pages[index]?.pack;
    const last = this.packLastPageIndex.get(file);
    const pos = this.packOrderIndex.get(file);
    if (last !== undefined && pos !== undefined && last - index <= PACK_PREFETCH_LOOKAHEAD) {
      return this.manifest.packs[pos + 1]?.file;
    }
  }

  setWindow(indices: number[], paged = false) {
    this.active = new Set(indices);
    const keep = new Set(indices.map((i) => this.manifest.pages[i].pack));
    const next = paged && !this.offlineBacked && this.nextPack(Math.max(...indices));
    if (next && keep.size === 1) keep.add(next);
    for (const [file, stream] of this.packInflight) {
      const obsolete = !keep.has(file);
      if (obsolete) {
        this.packInflight.delete(file);
        stream.abort.abort();
      }
      for (const request of stream.pending) {
        if (!obsolete && this.active.has(request.page.index)) continue;
        stream.pending.delete(request);
        this.pageInflight.delete(request.page.index);
        request.reject(new DOMException("Page left window", "AbortError"));
      }
    }
    this.pumpPacks();
  }

  prefetchAround(activeSeriesIndices: number[]): void {
    if (this.disposed || activeSeriesIndices.length === 0) return;
    const minIdx = Math.min(...activeSeriesIndices);
    const maxIdx = Math.max(...activeSeriesIndices);

    const activePage = this.manifest.pages[maxIdx];
    if (!activePage) return;
    const activePack = activePage.pack;

    const pageTargets: number[] = [];
    for (let offset = 1; offset <= (highRes(activePage) ? 1 : 4); offset++) {
      const candidate = maxIdx + offset;
      const entry = this.manifest.pages[candidate];
      if (!entry) break;
      if (entry.pack === activePack || this.packRamCache.has(entry.pack)) {
        pageTargets.push(candidate);
      }
    }
    if (!highRes(activePage) && minIdx > 0) {
      const prevEntry = this.manifest.pages[minIdx - 1];
      if (prevEntry && (prevEntry.pack === activePack || this.packRamCache.has(prevEntry.pack))) {
        pageTargets.push(minIdx - 1);
      }
    }

    for (const idx of pageTargets) {
      if (!this.urlCache.has(idx) && !this.pageInflight.has(idx)) {
        void this.loadPage(idx, true).catch(() => {});
      }
    }

    const next = this.nextPack(maxIdx);
    if (
      next &&
      !this.offlineBacked &&
      !this.packRamCache.has(next) &&
      !this.packInflight.has(next)
    ) {
      this.startPack(next);
    }
  }

  private loadSlice(page: PageEntry, prefetch: boolean): Promise<PageSlice> {
    const hit = this.packRamCache.get(page.pack);
    if (hit) {
      this.putRamPack(page.pack, hit);
      return Promise.resolve({ blob: slicePage(hit, page), source: "ram" });
    }

    return new Promise((resolve, reject) => {
      const request = { page, prefetch, resolve, reject };
      const stream = this.packInflight.get(page.pack);
      if (!stream) {
        this.startPack(page.pack, request);
      } else {
        stream.pending.add(request);
        this.resolveAvailable(stream);
        // A user can jump far ahead while a sequential download is still running.
        if (!prefetch && stream.buffer && page.offset - stream.received > RANGE_THRESHOLD) {
          this.startRange(request, stream, stream.buffer.length);
        }
      }
    });
  }

  private startPack(file: string, first?: PendingPage): void {
    this.packInflight.set(file, {
      abort: new AbortController(),
      pending: new Set(first ? [first] : []),
      received: 0,
    });
    this.pumpPacks();
  }

  private pumpPacks() {
    for (const [file, stream] of [...this.packInflight].slice(0, MAX_MEMORY_PACKS)) {
      if (stream.started) continue;
      stream.started = true;
      void this.fillPack(file, stream).catch((error) => {
        if (stream.abort.signal.aborted) return;
        this.packInflight.delete(file);
        for (const request of stream.pending) request.reject(error);
        this.pumpPacks();
      });
    }
  }

  private resolveAvailable(stream: PackStream): void {
    if (!stream.buffer) return;
    for (const request of stream.pending) {
      const { offset, length, mime } = request.page;
      if (offset + length > stream.received) continue;
      const bytes = stream.buffer.subarray(offset, offset + length);
      request.resolve({
        blob: new Blob([bytes], { type: mime ?? "image/webp" }),
        source: "network",
      });
      stream.pending.delete(request);
    }
  }

  private async fetchPack(file: string, stream: PackStream, range?: string): Promise<Response> {
    const res = await fetch(`${this.baseUrl}/${file}`, {
      credentials: "same-origin",
      redirect: "manual",
      signal: stream.abort.signal,
      headers: range ? { Range: range } : undefined,
    });
    if (
      res.type === "opaqueredirect" ||
      res.status === 401 ||
      res.status === 403 ||
      (res.status >= 300 && res.status < 400)
    ) {
      emitAuthExpired();
      throw new Error("Session expired while loading content pack");
    }
    if (res.status !== (range ? 206 : 200)) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`Failed to fetch pack ${file} (${res.status})`);
    }
    return res;
  }

  private startRange(request: PendingPage, stream: PackStream, size: number) {
    if (stream.range) return;
    // An ignored or failed range leaves the page queued on the full stream.
    stream.range = this.fetchRange(request, stream, size)
      .catch(() => {})
      .finally(() => {
        stream.range = undefined;
      });
  }

  private async fetchRange(request: PendingPage, stream: PackStream, size: number) {
    const { pack, offset, length, mime } = request.page;
    const interval = `${offset}-${offset + length - 1}`;
    const res = await this.fetchPack(pack, stream, `bytes=${interval}`);
    const contentRange = res.headers.get("Content-Range");
    const blob = await res.blob();
    if (contentRange && contentRange !== `bytes ${interval}/${size}`) return;
    if (blob.size === length && stream.pending.delete(request)) {
      request.resolve({ blob: blob.slice(0, length, mime ?? "image/webp"), source: "network" });
    }
  }

  private async streamPack(file: string, stream: PackStream, size: number): Promise<Blob> {
    const res = await this.fetchPack(file, stream);
    const reader = res.body?.getReader?.();
    if (!reader) return res.blob();

    // One bounded allocation. Page Blobs copy only their slice, not the entire backing array.
    stream.buffer = new Uint8Array(size);
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        stream.buffer.set(value, stream.received);
        stream.received += value.byteLength;
        this.resolveAvailable(stream);
      }
      if (stream.received !== size) throw new Error(`Incomplete pack: ${file}`);
      return new Blob([stream.buffer], { type: "application/octet-stream" });
    } finally {
      stream.buffer = undefined;
      reader.releaseLock();
    }
  }

  private async fillPack(file: string, stream: PackStream) {
    const slug = this.manifest.seriesSlug;
    const size = this.manifest.packs[this.packOrderIndex.get(file)!].bytes;
    const cached = await readCachedPackBlob(slug, file).catch(() => null);
    if (stream.abort.signal.aborted) return;
    const cacheHit = cached?.size === size;
    let blob: Blob;
    if (cacheHit) {
      blob = cached;
    } else {
      if (navigator.onLine === false) throw new Error("Pack not available offline");
      const first = [...stream.pending].find((request) => !request.prefetch);
      if (first && first.page.offset > RANGE_THRESHOLD) this.startRange(first, stream, size);
      try {
        blob = await this.streamPack(file, stream, size);
        if (blob.size !== size) throw new Error(`Incomplete pack: ${file}`);
      } catch (error) {
        await stream.range;
        throw error;
      }
    }
    if (stream.abort.signal.aborted) return;
    this.packInflight.delete(file);
    this.pumpPacks();
    this.putRamPack(file, blob);
    for (const { page, resolve } of stream.pending) {
      resolve({ blob: slicePage(blob, page), source: cacheHit ? "cache" : "network" });
    }
    stream.pending.clear();
    if (!cacheHit) {
      const disk = await storeCachedPackBlob(slug, file, blob).catch(() => null);
      if (disk && this.packRamCache.get(file) === blob) this.packRamCache.set(file, disk);
    }
  }

  private putRamPack(packFile: string, blob: Blob): void {
    this.packRamCache.delete(packFile);
    this.packRamCache.set(packFile, blob);
    while (this.packRamCache.size > MAX_MEMORY_PACKS) {
      const oldest = this.packRamCache.keys().next().value;
      if (oldest === undefined) break;
      this.packRamCache.delete(oldest);
    }
  }

  private async fetchAndDecodePage(
    seriesPageIndex: number,
    prefetch: boolean,
  ): Promise<LoadedPage> {
    const page = this.manifest.pages[seriesPageIndex];
    if (!page) {
      throw new RangeError(`Page index out of range: ${seriesPageIndex}`);
    }

    const { blob: slice, source } = await this.loadSlice(page, prefetch);
    const url = URL.createObjectURL(slice);

    if (this.disposed) {
      URL.revokeObjectURL(url);
      throw new Error("SeriesPageLoader disposed");
    }

    if (!highRes(page)) await this.predecode(url);
    if (this.disposed) {
      URL.revokeObjectURL(url);
      throw new Error("SeriesPageLoader disposed");
    }

    const entry: LoadedPage = { index: seriesPageIndex, url, source };
    this.urlCache.set(seriesPageIndex, entry);
    this.evictUrlsIfNeeded();
    return entry;
  }

  private async predecode(url: string): Promise<void> {
    if (typeof Image === "undefined") return;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    try {
      await img.decode();
    } catch {
      // Fallback gracefully if decode rejects or is unsupported.
    }
  }

  private evictUrlsIfNeeded(): void {
    const weight = (i: number) => (highRes(this.manifest.pages[i]) ? 6 : 1);
    let cost = 0;
    for (const i of this.urlCache.keys()) cost += weight(i);
    for (const [index, entry] of this.urlCache) {
      if (cost <= MAX_CACHED_OBJECT_URLS) break;
      if (this.active.has(index)) continue;
      this.urlCache.delete(index);
      cost -= weight(index);
      URL.revokeObjectURL(entry.url);
      this.onEvict?.(index);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.setWindow([]);
    for (const entry of this.urlCache.values()) {
      URL.revokeObjectURL(entry.url);
    }
    this.urlCache.clear();
    this.pageInflight.clear();
    this.packRamCache.clear();
    this.packInflight.clear();
  }
}
