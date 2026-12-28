import type {
  LibraryResponse,
  ProgressUpdateInput,
  ProgressState,
  SyncReadingMode,
  ReadingProgress,
  SeriesDetailResponse,
  SeriesMetadata,
  SeriesSummary,
  UnitKind,
  UnitSummary,
} from "../shared/types.ts";
import { continueReading } from "../shared/unit-progress.ts";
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
  is_favorite: number;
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

function mapVolumeRow(row: VolumeRow, state?: ProgressState): UnitSummary {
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
    progress: state?.progress ?? null,
    revision: state?.revision ?? 0,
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
    isFavorite: row.is_favorite === 1,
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
  asset_shard, unit_count, page_count, total_bytes, updated_at,
  EXISTS (SELECT 1 FROM user_favorites WHERE user_email = ? AND series_slug = series.slug) AS is_favorite`;

const PROGRESS_QUERY = `SELECT v.id, COALESCE(r.revision, 0) AS revision, p.*
  FROM volumes v
  LEFT JOIN progress_resets r ON r.volume_id = v.id AND r.user_email = ?1
  LEFT JOIN reading_progress p ON p.volume_id = v.id AND p.user_email = ?1`;

type StateRow = ProgressRow & { id: string; revision: number };

function progressState(row: StateRow): ProgressState {
  return {
    volumeId: row.id,
    revision: row.revision,
    progress: row.volume_id ? mapProgressRow(row) : null,
  };
}

async function progressByVolume(env: WorkerEnv, email: string, slug?: string) {
  const { results } = await env.DB.prepare(
    PROGRESS_QUERY + (slug ? " WHERE v.series_slug = ?2" : ""),
  )
    .bind(email, ...(slug ? [slug] : []))
    .all<StateRow>();
  return new Map(results.map((row) => [row.id, progressState(row)]));
}

async function handleLibrary(env: WorkerEnv, email: string, mode: "access" | "local-dev") {
  const [seriesRes, volumesRes, progress] = await Promise.all([
    env.DB.prepare(`SELECT ${SERIES_COLUMNS} FROM series ORDER BY title COLLATE NOCASE ASC`)
      .bind(email)
      .all<SeriesRow>(),
    env.DB.prepare(
      `SELECT id, series_slug, slug, title, volume_number, sort_order, start_page, unit_kind, page_count, total_bytes, cover_path, manifest_path, updated_at
       FROM volumes ORDER BY series_slug ASC, sort_order ASC, start_page ASC`,
    ).all<VolumeRow>(),
    progressByVolume(env, email),
  ]);

  const unitsBySeries = new Map<string, UnitSummary[]>();

  for (const row of volumesRes.results ?? []) {
    const summary = mapVolumeRow(row, progress.get(row.id));
    const list = unitsBySeries.get(row.series_slug) ?? [];
    list.push(summary);
    unitsBySeries.set(row.series_slug, list);
  }

  const series = (seriesRes.results ?? []).map((row) =>
    mapSeriesRow(row, unitsBySeries.get(row.slug) ?? []),
  );

  const body: LibraryResponse = {
    user: { email, mode },
    series,
    continueReading: continueReading(series),
  };
  return jsonResponse(body);
}

async function handleSeriesDetail(
  env: WorkerEnv,
  email: string,
  mode: "access" | "local-dev",
  slug: string,
) {
  const [seriesRow, volumesRes, progress] = await Promise.all([
    env.DB.prepare(`SELECT ${SERIES_COLUMNS} FROM series WHERE slug = ?`)
      .bind(email, slug)
      .first<SeriesRow>(),
    env.DB.prepare(
      `SELECT id, series_slug, slug, title, volume_number, sort_order, start_page, unit_kind, page_count, total_bytes, cover_path, manifest_path, updated_at
       FROM volumes WHERE series_slug = ? ORDER BY sort_order ASC, start_page ASC`,
    )
      .bind(slug)
      .all<VolumeRow>(),
    progressByVolume(env, email, slug),
  ]);

  if (!seriesRow) return jsonResponse({ error: "Series not found" }, 404);

  const units = (volumesRes.results ?? []).map((row) => mapVolumeRow(row, progress.get(row.id)));

  const body: SeriesDetailResponse = {
    user: { email, mode },
    series: mapSeriesRow(seriesRow, units),
  };
  return jsonResponse(body);
}

async function handleSeriesAction(
  request: Request,
  env: WorkerEnv,
  email: string,
  slug: string,
  resource: string,
) {
  if (
    resource === "progress" &&
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  ) {
    return jsonResponse({ error: "Expected JSON" }, 415);
  }
  const exists = await env.DB.prepare("SELECT 1 FROM series WHERE slug = ?").bind(slug).first();
  if (!exists) return jsonResponse({ error: "Series not found" }, 404);

  const body = await request
    .json<{ favorite?: unknown; action?: unknown; volumeId?: unknown }>()
    .catch(() => null);
  if (resource === "favorite") {
    if (typeof body?.favorite !== "boolean")
      return jsonResponse({ error: "Invalid favorite" }, 400);
    if (body.favorite) {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO user_favorites (user_email, series_slug, created_at) VALUES (?, ?, ?)",
      )
        .bind(email, slug, new Date().toISOString())
        .run();
    } else {
      await env.DB.prepare("DELETE FROM user_favorites WHERE user_email = ? AND series_slug = ?")
        .bind(email, slug)
        .run();
    }
    return jsonResponse({ favorite: body.favorite });
  }

  if (body?.action !== "clear" && body?.action !== "mark-read")
    return jsonResponse({ error: "Invalid action" }, 400);
  if (
    body.volumeId !== undefined &&
    (typeof body.volumeId !== "string" || !body.volumeId.startsWith(slug + "/"))
  ) {
    return jsonResponse({ error: "Invalid volume" }, 400);
  }
  return resetProgress(env, email, body.action, slug, body.volumeId);
}

async function resetProgress(
  env: WorkerEnv,
  email: string,
  action: "clear" | "mark-read",
  slug: string,
  volumeId?: string,
) {
  const filter = volumeId ? "series_slug = ? AND id = ?" : "series_slug = ?";
  const args = volumeId ? [slug, volumeId] : [slug];
  const reset = env.DB.prepare(
    `INSERT INTO progress_resets(user_email, volume_id, revision)
     SELECT ?, id, 1 FROM volumes WHERE ${filter}
     ON CONFLICT(user_email, volume_id) DO UPDATE SET revision = revision + 1
     RETURNING volume_id, revision`,
  ).bind(email, ...args);
  const change =
    action === "clear"
      ? env.DB.prepare(`DELETE FROM reading_progress WHERE user_email = ?
        AND volume_id IN (SELECT id FROM volumes WHERE ${filter})`).bind(email, ...args)
      : env.DB.prepare(
          `INSERT INTO reading_progress (user_email, volume_id, page_index, total_pages, updated_at)
       SELECT ?, id, MAX(0, page_count - 1), page_count, ? FROM volumes WHERE ${filter}
       ON CONFLICT(user_email, volume_id) DO UPDATE SET
         page_index = excluded.page_index, total_pages = excluded.total_pages,
         version = reading_progress.version + 1, updated_at = excluded.updated_at
       RETURNING *`,
        ).bind(email, new Date().toISOString(), ...args);
  const [resets, records] = await env.DB.batch<ProgressRow & { revision: number }>([reset, change]);
  const byId = new Map(records.results.map((row) => [row.volume_id, mapProgressRow(row)]));
  const changes = resets.results.map((row) => ({
    volumeId: row.volume_id,
    revision: row.revision,
    progress: byId.get(row.volume_id) ?? null,
  }));
  if (volumeId && !changes.length) return jsonResponse({ error: "Volume not found" }, 404);
  return jsonResponse({ changes });
}

async function handleGetProgress(env: WorkerEnv, email: string, volumeId: string, stale = false) {
  const row = await env.DB.prepare(PROGRESS_QUERY + " WHERE v.id = ?2")
    .bind(email, volumeId)
    .first<StateRow>();
  if (!row) return jsonResponse({ error: "Volume not found" }, 404);
  const state = progressState(row);
  return jsonResponse(stale ? { ...state, applied: false, stale: true } : state);
}

function parseProgressPayload(raw: unknown): ProgressUpdateInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const pageIndex = obj.pageIndex;
  const totalPages = obj.totalPages;
  const version = obj.version;
  const baseRevision = obj.baseRevision ?? 0;
  if (typeof baseRevision !== "number" || !Number.isSafeInteger(baseRevision) || baseRevision < 0)
    return null;
  if (
    typeof pageIndex !== "number" ||
    !Number.isInteger(pageIndex) ||
    pageIndex < 0 ||
    typeof totalPages !== "number" ||
    !Number.isInteger(totalPages) ||
    totalPages < 0 ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    return null;
  }

  return {
    baseRevision,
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

  const now = new Date().toISOString();
  const clampedPage =
    payload.totalPages > 0
      ? Math.min(payload.pageIndex, payload.totalPages - 1)
      : payload.pageIndex;

  const updated = await env.DB.prepare(
    `INSERT INTO reading_progress (
      user_email, volume_id, page_index, total_pages, reading_mode, spread_offset, crop_margins, version, updated_at
    ) SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM volumes
    WHERE id = ?2 AND COALESCE((SELECT revision FROM progress_resets
      WHERE user_email = ?1 AND volume_id = ?2), 0) = ?10
    ON CONFLICT(user_email, volume_id) DO UPDATE SET
      page_index = excluded.page_index,
      total_pages = excluded.total_pages,
      reading_mode = excluded.reading_mode,
      spread_offset = excluded.spread_offset,
      crop_margins = excluded.crop_margins,
      version = excluded.version,
      updated_at = excluded.updated_at
    WHERE excluded.version > reading_progress.version RETURNING *`,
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
      payload.baseRevision,
    )
    .first<ProgressRow>();
  if (!updated) return handleGetProgress(env, email, volumeId, true);
  return jsonResponse({
    volumeId,
    revision: payload.baseRevision,
    applied: true,
    stale: false,
    progress: mapProgressRow(updated),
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
    if ([200, 206, 304].includes(upstream.status)) {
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
  if ([200, 206, 304].includes(upstream.status)) {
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

    const expected = request.headers.get("X-MangaRoom-Reader");
    if (expected !== null && expected !== encodeURIComponent(user.email)) {
      return jsonResponse({ error: "Reader changed" }, 401);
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

    const seriesMatch = /^\/api\/series\/([^/]+)(?:\/(favorite|progress))?$/.exec(pathname);
    if (seriesMatch) {
      const resource = seriesMatch[2];
      const method = resource === "favorite" ? "PUT" : resource === "progress" ? "POST" : "GET";
      if (request.method !== method) {
        return jsonResponse({ error: "Method Not Allowed" }, 405);
      }
      let slug: string;
      try {
        slug = decodeURIComponent(seriesMatch[1]);
      } catch {
        return jsonResponse({ error: "Invalid series slug" }, 400);
      }
      if (resource) return handleSeriesAction(request, env, user.email, slug, resource);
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
      if (request.method === "DELETE") {
        return resetProgress(env, user.email, "clear", volumeId.split("/")[0], volumeId);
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
