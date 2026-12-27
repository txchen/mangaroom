import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { authenticateRequest } from "../worker/auth.ts";
import { handleRequest, type WorkerEnv } from "../worker/index.ts";
import {
  cacheControlForPath,
  contentTypeForPath,
  parseByteRange,
  serveBytesWithRange,
} from "../worker/range.ts";

class InMemoryD1 {
  private readonly progress = new Map<string, Record<string, unknown>>();
  readonly series: Array<Record<string, unknown>> = [];
  readonly volumes: Array<Record<string, unknown>> = [];

  prepare(sql: string) {
    const store = this.progress;
    const seriesRows = this.series;
    const volumeRows = this.volumes;
    let params: unknown[] = [];

    const stmt = {
      bind(...args: unknown[]) {
        params = args;
        return stmt;
      },
      async first<T>() {
        if (sql.includes("FROM series WHERE slug = ?")) {
          const slug = String(params[0]);
          return (seriesRows.find((s) => s.slug === slug) as T | undefined) ?? null;
        }
        if (sql.includes("FROM reading_progress")) {
          const key = `${String(params[0])}::${String(params[1])}`;
          return (store.get(key) as T | undefined) ?? null;
        }
        return null;
      },
      async all<T>() {
        if (sql.includes("FROM series")) {
          const sorted = [...seriesRows].sort((a, b) =>
            String(a.title).localeCompare(String(b.title)),
          );
          return { results: sorted as T[] };
        }
        if (sql.includes("FROM volumes WHERE series_slug = ?")) {
          const slug = String(params[0]);
          const filtered = volumeRows
            .filter((v) => v.series_slug === slug)
            .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
          return { results: filtered as T[] };
        }
        if (sql.includes("FROM volumes")) {
          const sorted = [...volumeRows].sort((a, b) => {
            const cmp = String(a.series_slug).localeCompare(String(b.series_slug));
            return cmp !== 0 ? cmp : Number(a.sort_order) - Number(b.sort_order);
          });
          return { results: sorted as T[] };
        }
        if (sql.includes("FROM reading_progress rp")) {
          const email = String(params[0]);
          const slug = String(params[1]);
          const unitIds = new Set(
            volumeRows.filter((v) => v.series_slug === slug).map((v) => String(v.id)),
          );
          const rows = [...store.values()].filter(
            (r) => r.user_email === email && unitIds.has(String(r.volume_id)),
          );
          return { results: rows as T[] };
        }
        if (sql.includes("FROM reading_progress")) {
          const email = String(params[0]);
          const rows = [...store.values()].filter((r) => r.user_email === email);
          return { results: rows as T[] };
        }
        return { results: [] as T[] };
      },
      async run() {
        if (sql.includes("INSERT INTO reading_progress")) {
          const [
            user_email,
            volume_id,
            page_index,
            total_pages,
            reading_mode,
            spread_offset,
            crop_margins,
            version,
            updated_at,
          ] = params;
          const key = `${String(user_email)}::${String(volume_id)}`;
          const existing = store.get(key);
          if (!existing || Number(version) > Number(existing.version)) {
            store.set(key, {
              user_email,
              volume_id,
              page_index,
              total_pages,
              reading_mode,
              spread_offset,
              crop_margins,
              version,
              updated_at,
            });
          }
        }
        return { success: true };
      },
    };
    return stmt;
  }
}

describe("worker/auth", () => {
  it("verifies RS256 Cloudflare Access JWT and fails closed on invalid claims/headers", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const { privateKey: wrongPrivateKey } = await generateKeyPair("RS256");
    const issuer = "https://team.cloudflareaccess.com";
    const aud = "mangaroom-aud-123";
    const getKey = async () => publicKey;

    const validJwt = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject("user-sub-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    const env = { ACCESS_ISSUER: issuer, ACCESS_AUD: aud, LOCAL_DEV_USER: "dev@local" };

    // Valid header JWT succeeds.
    const authedHeader = await authenticateRequest(
      new Request("https://manga.example.com/api/me", {
        headers: { "Cf-Access-Jwt-Assertion": validJwt },
      }),
      env,
      { getKey },
    );
    expect(authedHeader).toEqual({
      email: "alice@example.com",
      sub: "user-sub-1",
      mode: "access",
    });

    // Valid cookie JWT succeeds.
    const authedCookie = await authenticateRequest(
      new Request("https://manga.example.com/api/me", {
        headers: { Cookie: `CF_Authorization=${encodeURIComponent(validJwt)}` },
      }),
      env,
      { getKey },
    );
    expect(authedCookie?.email).toBe("alice@example.com");

    // Fail-closed: raw email header alone is rejected, even on localhost with LOCAL_DEV_USER set.
    const spoofed = await authenticateRequest(
      new Request("http://localhost:5173/api/me", {
        headers: { "Cf-Access-Authenticated-User-Email": "alice@example.com" },
      }),
      env,
      { getKey },
    );
    expect(spoofed).toBeNull();

    const serviceJwt = await new SignJWT({ common_name: "reader.access" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject("service-sub")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    const serviceEnv = { ...env, SERVICE_TOKEN_EMAIL: "service@example.com" };
    const serviceRequest = new Request("https://manga.example.com/api/me", {
      headers: { "Cf-Access-Jwt-Assertion": serviceJwt },
    });
    expect(await authenticateRequest(serviceRequest, env, { getKey })).toBeNull();
    expect(await authenticateRequest(serviceRequest, serviceEnv, { getKey })).toEqual({
      email: "service@example.com",
      sub: "service-sub",
      mode: "access",
    });
    const rawHeaders = new Request("https://manga.example.com/api/me", {
      headers: { "CF-Access-Client-Id": "reader.access", "CF-Access-Client-Secret": "secret" },
    });
    expect(await authenticateRequest(rawHeaders, serviceEnv, { getKey })).toBeNull();

    // Wrong audience rejected.
    const wrongAudJwt = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience("wrong-aud")
      .setSubject("user-sub-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    expect(
      await authenticateRequest(
        new Request("https://manga.example.com/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": wrongAudJwt },
        }),
        env,
        { getKey },
      ),
    ).toBeNull();

    // Expired token rejected.
    const expiredJwt = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject("user-sub-1")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);
    expect(
      await authenticateRequest(
        new Request("https://manga.example.com/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": expiredJwt },
        }),
        env,
        { getKey },
      ),
    ).toBeNull();

    // Wrong signing key rejected.
    const badSigJwt = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject("user-sub-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(wrongPrivateKey);
    expect(
      await authenticateRequest(
        new Request("https://manga.example.com/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": badSigJwt },
        }),
        env,
        { getKey },
      ),
    ).toBeNull();

    // Missing email claim rejected.
    const noEmailJwt = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject("user-sub-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    expect(
      await authenticateRequest(
        new Request("https://manga.example.com/api/me", {
          headers: { "Cf-Access-Jwt-Assertion": noEmailJwt },
        }),
        env,
        { getKey },
      ),
    ).toBeNull();
  });

  it("permits LOCAL_DEV_USER only when ACCESS_ISSUER is unset AND host is local", async () => {
    const localEnv = { ACCESS_ISSUER: "", LOCAL_DEV_USER: "reader@mangaroom.local" };

    const ok = await authenticateRequest(new Request("http://127.0.0.1:5173/api/me"), localEnv);
    expect(ok).toEqual({
      email: "reader@mangaroom.local",
      sub: "local-dev",
      mode: "local-dev",
    });

    const nonLocal = await authenticateRequest(
      new Request("https://manga.example.com/api/me"),
      localEnv,
    );
    expect(nonLocal).toBeNull();
  });
});

describe("worker/range & content proxy", () => {
  it("parses valid and unsatisfiable byte ranges and serves 206 / 416 accurately", async () => {
    const payload = new Uint8Array(100);
    for (let i = 0; i < 100; i++) payload[i] = i;

    expect(parseByteRange("bytes=10-19", 100)).toEqual({
      kind: "valid",
      range: { start: 10, end: 19 },
    });
    expect(parseByteRange("bytes=-10", 100)).toEqual({
      kind: "valid",
      range: { start: 90, end: 99 },
    });
    expect(parseByteRange("bytes=100-120", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseByteRange("bytes=50-10", 100)).toEqual({ kind: "unsatisfiable" });

    const r206 = serveBytesWithRange(
      payload,
      new Request("http://127.0.0.1/c/s/v/pack-deadbeef01.bin", {
        headers: { Range: "bytes=10-19" },
      }),
      contentTypeForPath("/c/s/v/pack-deadbeef01.bin"),
      cacheControlForPath("/c/s/v/pack-deadbeef01.bin"),
    );
    expect(r206.status).toBe(206);
    expect(r206.headers.get("Content-Range")).toBe("bytes 10-19/100");
    expect(r206.headers.get("Accept-Ranges")).toBe("bytes");
    expect(r206.headers.get("Cache-Control")).toContain("immutable");
    const slice = new Uint8Array(await r206.arrayBuffer());
    expect([...slice]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

    const r416 = serveBytesWithRange(
      payload,
      new Request("http://127.0.0.1/c/s/v/pack-deadbeef01.bin", {
        headers: { Range: "bytes=500-600" },
      }),
      "application/octet-stream",
      "public, max-age=31536000, immutable",
    );
    expect(r416.status).toBe(416);
    expect(r416.headers.get("Content-Range")).toBe("bytes */100");
  });

  it("enforces monotonic progress version updates and proxies /c/* Range requests", async () => {
    const db = new InMemoryD1() as unknown as D1Database;
    const packData = new TextEncoder().encode("0123456789abcdefghijklmnopqrstuvwxyz");

    const env: WorkerEnv = {
      DB: db,
      LOCAL_DEV_USER: "reader@mangaroom.local",
      LOCAL_CONTENT_ORIGIN: "http://127.0.0.1:5399",
    };

    const put = (version: number, pageIndex: number) =>
      handleRequest(
        new Request("http://127.0.0.1/api/volumes/kiri-no-machi%2Fvol-01/progress", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pageIndex,
            totalPages: 25,
            readingMode: "double",
            spreadOffset: true,
            cropMargins: false,
            version,
          }),
        }),
        env,
      );

    // Version 1 applied.
    const res1 = (await (await put(1, 4)).json()) as {
      applied: boolean;
      progress: { pageIndex: number; version: number };
    };
    expect(res1.applied).toBe(true);
    expect(res1.progress.pageIndex).toBe(4);
    expect(res1.progress.version).toBe(1);

    // Version 3 applied.
    const res3 = (await (await put(3, 12)).json()) as {
      applied: boolean;
      progress: { pageIndex: number; version: number };
    };
    expect(res3.applied).toBe(true);
    expect(res3.progress.pageIndex).toBe(12);

    // Stale version 2 does not overwrite version 3.
    const resStale = (await (await put(2, 6)).json()) as {
      applied: boolean;
      stale: boolean;
      progress: { pageIndex: number; version: number };
    };
    expect(resStale.applied).toBe(false);
    expect(resStale.stale).toBe(true);
    expect(resStale.progress.pageIndex).toBe(12);
    expect(resStale.progress.version).toBe(3);

    // Content proxy preserves Range + 206 + immutable Cache-Control.
    const rangeRes = await handleRequest(
      new Request("http://127.0.0.1/c/kiri-no-machi/vol-01/pack-1234abcd99.bin", {
        headers: { Range: "bytes=10-15" },
      }),
      env,
      {
        fetchContent: async (input, init) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          return serveBytesWithRange(
            packData,
            new Request(url, init),
            "application/octet-stream",
            "public, max-age=300",
          );
        },
      },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe(`bytes 10-15/${packData.byteLength}`);
    expect(rangeRes.headers.get("Cache-Control")).toContain("immutable");
    expect(await rangeRes.text()).toBe("abcdef");
  });

  it("stream-slices MANGA_ASSETS 200 OK responses into 206 Partial Content when Range is requested", async () => {
    const db = new InMemoryD1() as unknown as D1Database;
    const packData = new TextEncoder().encode("0123456789abcdefghijklmnopqrstuvwxyz");

    const mockMangaAssets = {
      fetch: async () => {
        // Emit 5-byte chunks to verify cross-chunk stream slicing.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < packData.byteLength; i += 5) {
              controller.enqueue(packData.subarray(i, Math.min(i + 5, packData.byteLength)));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(packData.byteLength),
          },
        });
      },
    } as unknown as Fetcher;

    const env: WorkerEnv = {
      DB: db,
      LOCAL_DEV_USER: "reader@mangaroom.local",
      MANGA_ASSETS: mockMangaAssets,
    };

    const res206 = await handleRequest(
      new Request("http://127.0.0.1/c/kiri-no-machi/vol-01/pack-1234abcd99.bin", {
        headers: { Range: "bytes=8-17" },
      }),
      env,
    );
    expect(res206.status).toBe(206);
    expect(res206.headers.get("Content-Range")).toBe(`bytes 8-17/${packData.byteLength}`);
    expect(res206.headers.get("Content-Length")).toBe("10");
    expect(res206.headers.get("Cache-Control")).toContain("immutable");
    expect(await res206.text()).toBe("89abcdefgh");

    const res416 = await handleRequest(
      new Request("http://127.0.0.1/c/kiri-no-machi/vol-01/pack-1234abcd99.bin", {
        headers: { Range: "bytes=999-1024" },
      }),
      env,
    );
    expect(res416.status).toBe(416);
    expect(res416.headers.get("Content-Range")).toBe(`bytes */${packData.byteLength}`);

    // Whole-pack GET without Range passes straight through MANGA_ASSETS with 200 OK + immutable.
    const res200 = await handleRequest(
      new Request("http://127.0.0.1/c/kiri-no-machi/pack-1234abcd99.bin"),
      env,
    );
    expect(res200.status).toBe(200);
    expect(res200.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(await res200.text()).toBe("0123456789abcdefghijklmnopqrstuvwxyz");
  });

  it("serves /api/library and /api/series/:slug with sort_order ordering and 404 for unknown series", async () => {
    const db = new InMemoryD1();
    db.series.push({
      slug: "akane-signal",
      title: "Akane Signal",
      author: "Renji Takahashi",
      original_title: "Original",
      status: "ongoing",
      tags_json: '["棒球","青春"]',
      default_direction: "ltr",
      default_layout: "webtoon",
      bangumi_id: 42,
      description: "FM 78.4 mystery",
      cover_path: "/c/akane-signal/cover.webp",
      unit_kind: "chapter",
      manifest_path: "/c/akane-signal/manifest.json",
      asset_shard: "a",
      unit_count: 3,
      page_count: 22,
      total_bytes: 1800000,
      updated_at: "2026-12-26T00:00:00Z",
    });
    db.volumes.push(
      {
        id: "akane-signal/ch-02-5",
        series_slug: "akane-signal",
        slug: "ch-02-5",
        title: "Ch. 2.5 — Midnight Extra",
        volume_number: 3,
        sort_order: 2.5,
        start_page: 16,
        unit_kind: "chapter",
        page_count: 6,
        total_bytes: 400000,
        cover_path: "/c/akane-signal/cover.webp",
        manifest_path: "/c/akane-signal/manifest.json",
        updated_at: "2026-12-26T00:00:00Z",
      },
      {
        id: "akane-signal/ch-01",
        series_slug: "akane-signal",
        slug: "ch-01",
        title: "Ch. 1 — Static at Dusk",
        volume_number: 1,
        sort_order: 1,
        start_page: 0,
        unit_kind: "chapter",
        page_count: 8,
        total_bytes: 700000,
        cover_path: "/c/akane-signal/cover.webp",
        manifest_path: "/c/akane-signal/manifest.json",
        updated_at: "2026-12-26T00:00:00Z",
      },
      {
        id: "akane-signal/ch-02",
        series_slug: "akane-signal",
        slug: "ch-02",
        title: "Ch. 2 — Rooftop Frequency",
        volume_number: 2,
        sort_order: 2,
        start_page: 8,
        unit_kind: "chapter",
        page_count: 8,
        total_bytes: 700000,
        cover_path: "/c/akane-signal/cover.webp",
        manifest_path: "/c/akane-signal/manifest.json",
        updated_at: "2026-12-26T00:00:00Z",
      },
    );

    const env: WorkerEnv = {
      DB: db as unknown as D1Database,
      LOCAL_DEV_USER: "reader@mangaroom.local",
    };

    const libRes = await handleRequest(new Request("http://127.0.0.1/api/library"), env);
    expect(libRes.status).toBe(200);
    const lib = (await libRes.json()) as {
      series: Array<{
        slug: string;
        unitKind: string;
        manifestPath: string;
        units: Array<{ slug: string; sortOrder: number }>;
      }>;
    };
    expect(lib.series).toHaveLength(1);
    const metadata = {
      originalTitle: "Original",
      status: "ongoing",
      tags: ["棒球", "青春"],
      defaultDirection: "ltr",
      defaultLayout: "webtoon",
      bangumiId: 42,
    };
    expect(lib.series[0]).toMatchObject(metadata);
    expect(lib.series[0].unitKind).toBe("chapter");
    expect(lib.series[0].manifestPath).toBe("/c/akane-signal/manifest.json");
    expect(lib.series[0].units.map((u) => u.sortOrder)).toEqual([1, 2, 2.5]);

    const detailRes = await handleRequest(
      new Request("http://127.0.0.1/api/series/akane-signal"),
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      series: { slug: string; units: Array<{ slug: string }> };
    };
    expect(detail.series.slug).toBe("akane-signal");
    expect(detail.series).toMatchObject(metadata);
    expect(detail.series.units.map((u) => u.slug)).toEqual(["ch-01", "ch-02", "ch-02-5"]);

    const missingRes = await handleRequest(
      new Request("http://127.0.0.1/api/series/does-not-exist"),
      env,
    );
    expect(missingRes.status).toBe(404);
  });
});
