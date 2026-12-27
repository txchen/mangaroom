import type {
  LibraryResponse,
  ProgressUpdateInput,
  SyncReadingMode,
  ReadingProgress,
  SeriesDetailResponse,
  SeriesMetadata,
  SeriesSummary,
  UnitKind,
  UnitSummary,
} from "../shared/types.ts";
import { authenticateRequest, type AuthEnv, type AuthOptions } from "./auth.ts";
import {
  cacheControlForPath,
  contentTypeForPath,
  parseByteRange,
  serveBytesWithRange,
  sliceStreamToRange,
} from "./range.ts";

export interface WorkerEnv extends AuthEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  MANGA_ASSETS?: Fetcher;
  LOCAL_CONTENT_ORIGIN?: string;
}

export interface HandleRequestOptions {
  auth?: AuthOptions;
  /** Test hook to override outbound fetch for LOCAL_CONTENT_ORIGIN. */
  fetchContent?: typeof fetch;
}

interface SeriesRow {
  slug: string;
  title: string;
  author: string;
  description: string;
  original_title: string | null;
  status: SeriesMetadata["status"];
  tags_json: string | null;
  default_direction: SeriesMetadata["defaultDirection"];
  default_layout: SeriesMetadata["defaultLayout"];
  bangumi_id: number | null;
  cover_path: string;
  unit_kind: string;
  manifest_path: string;
  asset_shard: string;
  unit_count: number;
  page_count: number;
  total_bytes: number;
  updated_at: string;
}

interface VolumeRow {
  id: string;
  series_slug: string;
  slug: string;
  title: string;
  volume_number: number;
  sort_order: number;
  start_page: number;
  unit_kind: string;
  page_count: number;
  total_bytes: number;
  cover_path: string;
  manifest_path: string;
  updated_at: string;
}

interface ProgressRow {
  user_email: string;
  volume_id: string;
  page_index: number;
  total_pages: number;
  reading_mode: string;
  spread_offset: number;
  crop_margins: number;
  version: number;
  updated_at: string;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function toReadingMode(value: unknown): SyncReadingMode {
  if (value === "single" || value === "double" || value === "auto") {
    return value;
  }
  return "auto";
}

function toUnitKind(value: unknown): UnitKind {
  return value === "chapter" ? "chapter" : "volume";
}

function mapProgressRow(row: ProgressRow): ReadingProgress {
  return {
    userEmail: row.user_email,
    volumeId: row.volume_id,
    pageIndex: row.page_index,
    totalPages: row.total_pages,
    readingMode: toReadingMode(row.reading_mode),
    spreadOffset: row.spread_offset === 1,
    cropMargins: row.crop_margins === 1,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function mapVolumeRow(row: VolumeRow, progress: ReadingProgress | null): UnitSummary {
  return {
    id: row.id,
    seriesSlug: row.series_slug,
    slug: row.slug,
    title: row.title,
    volumeNumber: row.volume_number,
    sortOrder: Number.isFinite(row.sort_order) ? row.sort_order : row.volume_number,
    startPage: Number.isFinite(row.start_page) ? row.start_page : 0,
    unitKind: toUnitKind(row.unit_kind),
    pageCount: row.page_count,
    totalBytes: row.total_bytes,
    coverPath: row.cover_path,
    manifestPath: row.manifest_path,
    updatedAt: row.updated_at,
    progress,
  };
}

function parseTags(json: string | null): string[] | undefined {
  if (!json) return;
  try {
    const tags: unknown = JSON.parse(json);
    if (Array.isArray(tags)) return tags.filter((tag): tag is string => typeof tag === "string");
  } catch {
    // Malformed optional metadata should not hide the library.
  }
}

function mapSeriesRow(row: SeriesRow, units: UnitSummary[]): SeriesSummary {
  const unitCount = row.unit_count > 0 ? row.unit_count : units.length;
  const pageCount =
    row.page_count > 0 ? row.page_count : units.reduce((sum, u) => sum + u.pageCount, 0);
  const totalBytes =
    row.total_bytes > 0 ? row.total_bytes : units.reduce((sum, u) => sum + u.totalBytes, 0);

  return {
    slug: row.slug,
    title: row.title,
    author: row.author,
    description: row.description,
    originalTitle: row.original_title ?? undefined,
    status: row.status ?? undefined,
    tags: parseTags(row.tags_json),
    defaultDirection: row.default_direction ?? undefined,
    defaultLayout: row.default_layout ?? undefined,
    bangumiId: row.bangumi_id ?? undefined,
    unitKind: row.unit_kind === "mixed" ? "mixed" : toUnitKind(row.unit_kind),
    coverPath: row.cover_path,
    manifestPath: row.manifest_path || `/c/${row.slug}/manifest.json`,
    assetShard: row.asset_shard || "a",
    unitCount,
    pageCount,
    totalBytes,
    updatedAt: row.updated_at,
    units,
  };
}

function isSafeContentPath(pathname: string): boolean {
  if (!pathname.startsWith("/c/")) return false;
  if (pathname.includes("\0") || pathname.includes("\\")) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const segments = decoded.split("/");
  return !segments.some((seg) => seg === ".." || seg === ".");
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

const SERIES_COLUMNS = `slug, title, author, description, original_title, status, tags_json,
  default_direction, default_layout, bangumi_id, cover_path, unit_kind, manifest_path,
  asset_shard, unit_count, page_count, total_bytes, updated_at`;

async function handleLibrary(env: WorkerEnv, email: string, mode: "access" | "local-dev") {
  const [seriesRes, volumesRes, progressRes] = await Promise.all([
    env.DB.prepare(
      `SELECT ${SERIES_COLUMNS} FROM series ORDER BY title COLLATE NOCASE ASC`,
    ).all<SeriesRow>(),
    env.DB.prepare(
      `SELECT id, series_slug, slug, title, volume_number, sort_order, start_page, unit_kind, page_count, total_bytes, cover_path, manifest_path, updated_at
       FROM volumes ORDER BY series_slug ASC, sort_order ASC, start_page ASC`,
    ).all<VolumeRow>(),
    env.DB.prepare(
      `SELECT user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at
       FROM reading_progress WHERE user_email = ? ORDER BY updated_at DESC`,
    )
      .bind(email)
      .all<ProgressRow>(),
  ]);

  const progressByVolume = new Map<string, ReadingProgress>();
  for (const row of progressRes.results ?? []) {
    progressByVolume.set(row.volume_id, mapProgressRow(row));
  }

  const unitsBySeries = new Map<string, UnitSummary[]>();
  const unitLookup = new Map<string, UnitSummary>();

  for (const row of volumesRes.results ?? []) {
    const summary = mapVolumeRow(row, progressByVolume.get(row.id) ?? null);
    const list = unitsBySeries.get(row.series_slug) ?? [];
    list.push(summary);
    unitsBySeries.set(row.series_slug, list);
    unitLookup.set(row.id, summary);
  }

  const seriesMetaBySlug = new Map<string, SeriesSummary>();
  const series: SeriesSummary[] = (seriesRes.results ?? []).map((row) => {
    const mapped = mapSeriesRow(row, unitsBySeries.get(row.slug) ?? []);
    seriesMetaBySlug.set(row.slug, mapped);
    return mapped;
  });

  const continueReading: LibraryResponse["continueReading"] = [];
  for (const row of progressRes.results ?? []) {
    const unit = unitLookup.get(row.volume_id);
    if (!unit) continue;
    const parent = seriesMetaBySlug.get(unit.seriesSlug);
    continueReading.push({
      seriesSlug: unit.seriesSlug,
      seriesTitle: parent?.title ?? unit.seriesSlug,
      seriesCoverPath: parent?.coverPath ?? unit.coverPath,
      unitKind: unit.unitKind,
      unit,
    });
  }

  const body: LibraryResponse = {
    user: { email, mode },
    series,
    continueReading,
  };
  return jsonResponse(body);
}

async function handleSeriesDetail(
  env: WorkerEnv,
  email: string,
  mode: "access" | "local-dev",
  slug: string,
) {
  const [seriesRow, volumesRes, progressRes] = await Promise.all([
    env.DB.prepare(`SELECT ${SERIES_COLUMNS} FROM series WHERE slug = ?`)
      .bind(slug)
      .first<SeriesRow>(),
    env.DB.prepare(
      `SELECT id, series_slug, slug, title, volume_number, sort_order, start_page, unit_kind, page_count, total_bytes, cover_path, manifest_path, updated_at
       FROM volumes WHERE series_slug = ? ORDER BY sort_order ASC, start_page ASC`,
    )
      .bind(slug)
      .all<VolumeRow>(),
    env.DB.prepare(
      `SELECT rp.user_email, rp.volume_id, rp.page_index, rp.total_pages, rp.reading_mode, rp.spread_offset, rp.crop_margins, rp.version, rp.updated_at
       FROM reading_progress rp
       INNER JOIN volumes v ON v.id = rp.volume_id
       WHERE rp.user_email = ? AND v.series_slug = ?`,
    )
      .bind(email, slug)
      .all<ProgressRow>(),
  ]);

  if (!seriesRow) {
    return jsonResponse({ error: "Series not found" }, 404);
  }

  const progressByVolume = new Map<string, ReadingProgress>();
  for (const row of progressRes.results ?? []) {
    progressByVolume.set(row.volume_id, mapProgressRow(row));
  }

  const units = (volumesRes.results ?? []).map((row) =>
    mapVolumeRow(row, progressByVolume.get(row.id) ?? null),
  );

  const body: SeriesDetailResponse = {
    user: { email, mode },
    series: mapSeriesRow(seriesRow, units),
  };
  return jsonResponse(body);
}

async function handleGetProgress(env: WorkerEnv, email: string, volumeId: string) {
  const row = await env.DB.prepare(
    "SELECT user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at FROM reading_progress WHERE user_email = ? AND volume_id = ?",
  )
    .bind(email, volumeId)
    .first<ProgressRow>();

  return jsonResponse({ progress: row ? mapProgressRow(row) : null });
}

function parseProgressPayload(raw: unknown): ProgressUpdateInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const pageIndex = obj.pageIndex;
  const totalPages = obj.totalPages;
  const version = obj.version;
  if (
    typeof pageIndex !== "number" ||
    !Number.isInteger(pageIndex) ||
    pageIndex < 0 ||
    typeof totalPages !== "number" ||
    !Number.isInteger(totalPages) ||
    totalPages < 0 ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    return null;
  }

  return {
    pageIndex,
    totalPages,
    readingMode: toReadingMode(obj.readingMode),
    spreadOffset: Boolean(obj.spreadOffset),
    cropMargins: Boolean(obj.cropMargins),
    version,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : undefined,
  };
}

async function handlePutProgress(
  request: Request,
  env: WorkerEnv,
  email: string,
  volumeId: string,
) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const payload = parseProgressPayload(rawBody);
  if (!payload) {
    return jsonResponse({ error: "Invalid progress payload" }, 400);
  }

  const existing = await env.DB.prepare(
    "SELECT user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at FROM reading_progress WHERE user_email = ? AND volume_id = ?",
  )
    .bind(email, volumeId)
    .first<ProgressRow>();

  if (existing && existing.version >= payload.version) {
    return jsonResponse({
      applied: false,
      stale: true,
      progress: mapProgressRow(existing),
    });
  }

  const now = new Date().toISOString();
  const clampedPage =
    payload.totalPages > 0
      ? Math.min(payload.pageIndex, payload.totalPages - 1)
      : payload.pageIndex;

  await env.DB.prepare(
    `INSERT INTO reading_progress (
      user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_email, volume_id) DO UPDATE SET
      page_index = excluded.page_index,
      total_pages = excluded.total_pages,
      reading_mode = excluded.reading_mode,
      spread_offset = excluded.spread_offset,
      crop_margins = excluded.crop_margins,
      version = excluded.version,
      updated_at = excluded.updated_at
    WHERE excluded.version > reading_progress.version`,
  )
    .bind(
      email,
      volumeId,
      clampedPage,
      payload.totalPages,
      payload.readingMode,
      payload.spreadOffset ? 1 : 0,
      payload.cropMargins ? 1 : 0,
      payload.version,
      now,
    )
    .run();

  const updated = await env.DB.prepare(
    "SELECT user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at FROM reading_progress WHERE user_email = ? AND volume_id = ?",
  )
    .bind(email, volumeId)
    .first<ProgressRow>();

  const applied = updated ? updated.version === payload.version : false;
  return jsonResponse({
    applied,
    stale: !applied,
    progress: updated ? mapProgressRow(updated) : null,
  });
}

async function handleContentProxy(
  request: Request,
  env: WorkerEnv,
  pathname: string,
  options: HandleRequestOptions,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  if (!isSafeContentPath(pathname)) {
    return new Response("Bad Request", { status: 400 });
  }

  const forwardHeaders = new Headers();
  for (const header of ["Range", "If-None-Match", "If-Modified-Since"]) {
    const val = request.headers.get(header);
    if (val) forwardHeaders.set(header, val);
  }

  let upstream: Response;
  if (env.MANGA_ASSETS) {
    const assetUrl = new URL(pathname, request.url);
    const assetRequest = new Request(assetUrl.toString(), {
      method: request.method,
      headers: forwardHeaders,
    });
    upstream = await env.MANGA_ASSETS.fetch(assetRequest);
  } else if (env.LOCAL_CONTENT_ORIGIN && isLoopbackOrigin(env.LOCAL_CONTENT_ORIGIN)) {
    const targetUrl = new URL(pathname, env.LOCAL_CONTENT_ORIGIN).toString();
    const fetcher = options.fetchContent ?? fetch;
    upstream = await fetcher(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
    });
  } else {
    return new Response("Content asset backend not configured", { status: 503 });
  }

  const cacheControl = cacheControlForPath(pathname);
  const rangeHeader = request.headers.get("Range");

  // Whole-pack path (no Range header): pass straight through with immutable Cache-Control
  // and zero Worker stream-slicing overhead.
  if (!rangeHeader) {
    const headers = new Headers(upstream.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", contentTypeForPath(pathname));
    }
    if (!headers.has("Accept-Ranges")) {
      headers.set("Accept-Ranges", "bytes");
    }
    if (upstream.status === 200) {
      headers.set("Cache-Control", cacheControl);
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }

  // Explicit Range fallback: if upstream ignored Range and returned 200 OK for uncompressed bytes,
  // stream-slice the requested byte range into 206 Partial Content.
  if (upstream.status === 200 && !upstream.headers.has("Content-Encoding")) {
    const contentLengthRaw = upstream.headers.get("Content-Length");
    const totalSize = contentLengthRaw !== null ? Number(contentLengthRaw) : Number.NaN;

    if (Number.isSafeInteger(totalSize) && totalSize > 0) {
      const parsed = parseByteRange(rangeHeader, totalSize);
      const headers = new Headers(upstream.headers);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Cache-Control", cacheControl);
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", contentTypeForPath(pathname));
      }

      if (parsed.kind === "unsatisfiable") {
        await upstream.body?.cancel().catch(() => {});
        headers.delete("Content-Length");
        headers.set("Content-Range", `bytes */${totalSize}`);
        return new Response(null, { status: 416, headers });
      }

      if (parsed.kind === "valid") {
        const { start, end } = parsed.range;
        const sliceLen = end - start + 1;
        headers.set("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        headers.set("Content-Length", String(sliceLen));
        if (request.method === "HEAD" || !upstream.body) {
          await upstream.body?.cancel().catch(() => {});
          return new Response(null, { status: 206, headers });
        }
        return new Response(sliceStreamToRange(upstream.body, start, end), {
          status: 206,
          headers,
        });
      }
    } else if (request.method === "GET") {
      const bytes = new Uint8Array(await upstream.arrayBuffer());
      return serveBytesWithRange(
        bytes,
        request,
        upstream.headers.get("Content-Type") ?? contentTypeForPath(pathname),
        cacheControl,
      );
    }
  }

  const headers = new Headers(upstream.headers);
  if (!headers.has("Accept-Ranges")) {
    headers.set("Accept-Ranges", "bytes");
  }
  if (upstream.status === 200 || upstream.status === 206) {
    headers.set("Cache-Control", cacheControl);
  }

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export async function handleRequest(
  request: Request,
  env: WorkerEnv,
  options: HandleRequestOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  const isApi = pathname.startsWith("/api/");
  const isContent = pathname.startsWith("/c/");

  if (isApi || isContent) {
    const user = await authenticateRequest(request, env, options.auth);
    if (!user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    if (isContent) {
      return handleContentProxy(request, env, pathname, options);
    }

    if (pathname === "/api/me" && request.method === "GET") {
      return jsonResponse({
        email: user.email,
        sub: user.sub,
        mode: user.mode,
      });
    }

    if (pathname === "/api/library" && request.method === "GET") {
      return handleLibrary(env, user.email, user.mode);
    }

    const seriesMatch = /^\/api\/series\/([^/]+)$/.exec(pathname);
    if (seriesMatch) {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method Not Allowed" }, 405);
      }
      let slug: string;
      try {
        slug = decodeURIComponent(seriesMatch[1]);
      } catch {
        return jsonResponse({ error: "Invalid series slug" }, 400);
      }
      return handleSeriesDetail(env, user.email, user.mode, slug);
    }

    const progressMatch = /^\/api\/volumes\/(.+)\/progress$/.exec(pathname);
    if (progressMatch) {
      let volumeId: string;
      try {
        volumeId = decodeURIComponent(progressMatch[1]);
      } catch {
        return jsonResponse({ error: "Invalid volumeId" }, 400);
      }

      if (request.method === "GET") {
        return handleGetProgress(env, user.email, volumeId);
      }
      if (request.method === "PUT") {
        return handlePutProgress(request, env, user.email, volumeId);
      }
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    return jsonResponse({ error: "Not Found" }, 404);
  }

  if (env.ASSETS) {
    return env.ASSETS.fetch(request);
  }
  return new Response("Not Found", { status: 404 });
}

export default {
  fetch(request: Request, env: WorkerEnv) {
    return handleRequest(request, env);
  },
};
