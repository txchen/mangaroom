/// <reference types="node" />
import { generateKeyPair, SignJWT } from "jose";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ProgressState } from "../shared/types.ts";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { authenticateRequest } from "../worker/auth.ts";
import { handleRequest, type WorkerEnv } from "../worker/index.ts";
import {
  cacheControlForPath,
  contentTypeForPath,
  parseByteRange,
  serveBytesWithRange,
} from "../worker/range.ts";

function database() {
  const db = new DatabaseSync(":memory:");
  for (const filename of readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(`migrations/${filename}`, "utf8"));
  }
  onTestFinished(() => db.close());
  return {
    exec: (sql: string) => db.exec(sql),
    insert(table: string, ...rows: Record<string, SQLInputValue>[]) {
      for (const row of rows) {
        db.prepare(
          `INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row)
            .map(() => "?")
            .join(",")})`,
        ).run(...Object.values(row));
      }
    },
    batch: (queries: { all: () => unknown }[]) => queries.map((q) => q.all()),
    prepare(sql: string) {
      const statement = db.prepare(sql);
      let args: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) {
          args = values;
          return this;
        },
        first: () => statement.get(...args) ?? null,
        all: () => ({ results: statement.all(...args) }),
        run: () => statement.run(...args),
      };
    },
  };
}

describe("per-reader library", () => {
  it("serves /api/library and /api/series/:slug with sort_order ordering and 404 for unknown series", async () => {
    const db = database();
    db.insert("series", {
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
    db.insert(
      "volumes",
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

  function readers() {
    const db = database();
    db.exec(`
      INSERT INTO series (slug, title, updated_at) VALUES ('a','A','now'), ('b','B','now');
      INSERT INTO volumes (id, series_slug, slug, title, page_count, cover_path, manifest_path, updated_at)
      VALUES ('a/1','a','1','One',12,'','','now'), ('a/2','a','2','Two',4,'','','now'),
             ('a/3','a','3','Three',8,'','','now'), ('b/1','b','1','One',6,'','','now');
    `);
    const reader =
      (email: string) =>
      (path: string, method = "GET", body?: object) =>
        handleRequest(
          new Request("http://127.0.0.1/api/" + path, {
            method,
            ...(body && {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
          }),
          { DB: db as unknown as D1Database, LOCAL_DEV_USER: email },
        );
    return { db, first: reader("one@example.test"), second: reader("two@example.test") };
  }

  it("sets favorites idempotently and scopes library and detail to the reader", async () => {
    const { first, second } = readers();
    const path = "series/a/favorite";
    expect((await first(path, "PUT", { favorite: 1 })).status).toBe(400);
    expect((await first("series/missing/favorite", "PUT", { favorite: true })).status).toBe(404);
    for (const favorite of [true, true, false, false]) {
      expect(await (await first(path, "PUT", { favorite })).json()).toEqual({ favorite });
      for (const reader of [first, second]) {
        const isFavorite = reader === first && favorite;
        expect(await (await reader("series/a")).json()).toMatchObject({ series: { isFavorite } });
        expect(await (await reader("library")).json()).toMatchObject({
          series: [{ isFavorite }, { isFavorite: false }],
        });
      }
    }
  });

  it("marks all units, increments versions and clears only the selected user's unit or series", async () => {
    const { first, second } = readers();
    const path = "series/a/progress";
    const mark = { action: "mark-read" };
    expect((await first(path, "POST", { action: "reset" })).status).toBe(400);
    expect((await first("series/missing/progress", "POST", mark)).status).toBe(404);
    await second(path, "POST", mark);
    await first("series/b/progress", "POST", mark);
    const unit = "volumes/a%2F1/progress";
    await first(unit, "PUT", { pageIndex: 2, totalPages: 12, version: 7, spreadOffset: true });
    const { changes } = (await (await first(path, "POST", mark)).json()) as {
      changes: ProgressState[];
    };
    expect(
      changes.sort((a, b) => a.volumeId.localeCompare(b.volumeId)).map((c) => c.progress),
    ).toMatchObject([
      { volumeId: "a/1", pageIndex: 11, version: 8, spreadOffset: true },
      { volumeId: "a/2", pageIndex: 3, version: 1 },
      { volumeId: "a/3", pageIndex: 7, version: 1 },
    ]);
    await first(unit, "DELETE");
    expect(await (await first(unit)).json()).toMatchObject({ progress: null, revision: 2 });
    expect(await (await first("volumes/a%2F2/progress")).json()).toMatchObject({
      progress: { version: 1 },
    });
    await first(path, "POST", { action: "clear" });
    expect(await (await first("series/a")).json()).toMatchObject({
      series: { units: [{ progress: null }, { progress: null }, { progress: null }] },
    });
    for (const [reader, slug] of [
      [first, "b"],
      [second, "a"],
    ] as const) {
      expect(await (await reader(`volumes/${slug}%2F1/progress`)).json()).toMatchObject({
        progress: { version: 1 },
      });
    }
  });

  it("reports one winner for equal versions and rejects delayed writes across resets", async () => {
    const { first } = readers();
    const path = "volumes/a%2F1/progress";
    const put = async (pageIndex: number, version: number, baseRevision = 0) =>
      (
        await first(path, "PUT", { pageIndex, totalPages: 12, version, baseRevision })
      ).json() as Promise<{ applied: boolean; progress: unknown }>;
    const results = await Promise.all([put(2, 7), put(5, 7)]);
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(results[0].progress).toEqual(results[1].progress);
    expect(await put(4, 6)).toMatchObject({ stale: true, progress: results[0].progress });
    await first("series/a/progress", "POST", { action: "clear" });
    expect(await put(7, 999)).toMatchObject({
      applied: false,
      stale: true,
      progress: null,
      revision: 1,
    });
    expect(await put(3, 1, 1)).toMatchObject({ applied: true });
    await first("series/a/progress", "POST", { action: "mark-read", volumeId: "a/1" });
    expect(await put(7, 1000, 1)).toMatchObject({
      stale: true,
      progress: { pageIndex: 11 },
      revision: 2,
    });
    const payload = { pageIndex: 0, totalPages: 4, version: 10 };
    expect(await (await first("volumes/a%2F2/progress", "PUT", payload)).json()).toMatchObject({
      stale: true,
      progress: null,
    });
    expect((await first("volumes/missing/progress", "PUT", payload)).status).toBe(404);
  });

  it("rejects reader mismatches and non-JSON resets", async () => {
    const { db } = readers();
    const post = (headers: Record<string, string>) =>
      handleRequest(
        new Request("http://localhost/api/series/a/progress", {
          method: "POST",
          headers,
          body: '{"action":"clear"}',
        }),
        { DB: db as unknown as D1Database, LOCAL_DEV_USER: "one@example.test" },
      );
    expect((await post({})).status).toBe(415);
    expect(
      (await post({ "X-MangaRoom-Reader": "other", "Content-Type": "application/json" })).status,
    ).toBe(401);
  });

  it("continues only the most recent unfinished unit per series, newest series first", async () => {
    const { db, first } = readers();
    db.exec(`
      INSERT INTO reading_progress (user_email, volume_id, page_index, updated_at) VALUES
      ('one@example.test','a/1',1,'2026-01-01'), ('one@example.test','a/2',2,'2026-01-02'),
      ('one@example.test','b/1',3,'2026-01-03'), ('one@example.test','a/3',7,'2026-01-04');
    `);
    expect(await (await first("library")).json()).toMatchObject({
      continueReading: [{ unit: { id: "b/1" } }, { unit: { id: "a/2" } }],
    });
  });
});

describe("worker/auth", () => {
  it("treats a malformed cookie as unauthenticated", async () => {
    const response = await handleRequest(
      new Request("https://example.test/api/me", { headers: { Cookie: "CF_Authorization=%xy" } }),
      {
        DB: database() as unknown as D1Database,
        ACCESS_AUD: "test",
        ACCESS_ISSUER: "https://example.test",
      },
    );
    expect(response.status).toBe(401);
  });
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

  it("preserves partial responses from the local content server", async () => {
    const packData = new TextEncoder().encode("0123456789abcdefghijklmnopqrstuvwxyz");
    const env: WorkerEnv = {
      DB: database() as unknown as D1Database,
      LOCAL_DEV_USER: "reader@mangaroom.local",
      LOCAL_CONTENT_ORIGIN: "http://127.0.0.1:5399",
    };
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
    expect(rangeRes.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect(await rangeRes.text()).toBe("abcdef");
  });

  it("stream-slices MANGA_ASSETS 200 OK responses into 206 Partial Content when Range is requested", async () => {
    const db = database();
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
      DB: db as unknown as D1Database,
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
    expect(res200.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect(await res200.text()).toBe("0123456789abcdefghijklmnopqrstuvwxyz");
  });
});
