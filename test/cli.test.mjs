import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";
import { defineMangaRoomConfig } from "mangaroom/config";
import { mergeMetadata, parseSubject } from "../cli/lib/bangumi.mjs";
import { checkLivePacks } from "../cli/lib/library.mjs";
import { migrate } from "../cli/lib/deploy.mjs";
import { ingestSeries, metadataSql, unitOrderSql } from "../cli/lib/ingest-lib.mjs";
import { parseComicInfoXml } from "../cli/lib/archive-reader.mjs";
import { readJson, saveJson } from "../cli/lib/instance.mjs";

const cli = fileURLToPath(new URL("../cli/mangaroom.mjs", import.meta.url));
const run = (root, ...args) =>
  promisify(execFile)(process.execPath, [cli, ...args], {
    env: { ...process.env, MANGAROOM_INSTANCE_DIR: root },
  });

void test("publish refuses overlapping sources before staging or contacting Cloudflare", async (t) => {
  const root = await instance(t);
  const input = path.join(root, "book", "source");
  const sentinel = path.join(input, "1.png");
  await fs.mkdir(input, { recursive: true });
  await fs.writeFile(sentinel, "untouched");
  await fs.symlink(input, path.join(root, "alias"), "dir");
  for (const [out, slug, mode] of [
    [root, "book", "--local"],
    [path.dirname(input), "source", "--dry-run"],
    [path.join(root, "alias", "new"), "book", "--remote"],
  ]) {
    await assert.rejects(
      run(root, "publish", input, "--slug", slug, "--out", out, mode),
      /overlap/,
    );
  }
  await assert.rejects(ingestSeries({ input, seriesSlug: "book", outRoot: root }), /overlap/);
  assert.equal(await fs.readFile(sentinel, "utf8"), "untouched");
});

async function stagedBook(t) {
  const root = await instance(t);
  for (const [name, background] of [
    ["Vol. 1", "red"],
    ["Vol. 2", "blue"],
  ]) {
    const dir = path.join(root, name);
    await fs.mkdir(dir);
    await sharp({ create: { width: 32, height: 48, channels: 3, background } })
      .png()
      .toFile(path.join(dir, "1.png"));
  }
  await run(root, "publish", "Vol. 1", "--slug", "book");
  return root;
}

void test("dry-run applies the same selection rules as publish", async (t) => {
  const root = await stagedBook(t);
  for (const [args, reason] of [
    [["Vol. 2", "--replace-unit", "vol-02"], /Unknown replacement/],
    [["Vol. 2", "--replace-unit", "vol-01"], /not found in source/],
    [["--remove-units", "vol-01"], /whole series/],
    [["Vol. 1", "--append"], /No new units/],
  ]) {
    await assert.rejects(run(root, "publish", "--slug", "book", "--dry-run", ...args), reason);
  }
});

void test("fresh remote publish rejects omitted ledger and manifest units before remote setup", async (t) => {
  const root = await stagedBook(t);
  await saveJson(path.join(root, "library/book.json"), { units: [{ slug: "ch-03" }] });
  await assert.rejects(
    run(root, "publish", "Vol. 2", "--slug", "book", "--remote"),
    /omit units: ch-03, vol-01.*--remove-units ch-03,vol-01/,
  );
});

void test("remote append preserves the synced stage and replayable D1 seed on catalog failure", async (t) => {
  const root = await stagedBook(t);
  const stage = path.join(root, ".work/publish/c/book");
  const [pack] = (await readJson(path.join(stage, "manifest.json"))).packs;
  await saveJson(path.join(root, "assets-manifest/c%2Fbook.json"), {
    files: { ["/c/book/" + pack.file]: { size: pack.bytes } },
  });
  await fs.mkdir(path.join(root, "node_modules"));
  await fs.symlink(
    path.resolve(path.dirname(cli), ".."),
    path.join(root, "node_modules/mangaroom"),
    "dir",
  );
  const config = path.join(root, "cloudflare.config.ts");
  const id = "11111111-1111-4111-8111-111111111111";
  await fs.writeFile(
    config,
    (await fs.readFile(config, "utf8"))
      .replace("00000000-0000-4000-8000-000000000000", id)
      .replace("replace-with-access-audience", "audience"),
  );
  const cfbox = path.join(root, "cfbox");
  await fs.writeFile(
    cfbox,
    `#!/usr/bin/env node
    import { writeFileSync } from "node:fs";
    writeFileSync("synced", process.argv.slice(2).join(" "));
  `,
    { mode: 0o755 },
  );
  await fs.writeFile(path.join(root, "stub.mjs"), 'if (process.argv[2] === "d1") process.exit(1);');
  const { stderr } = await promisify(execFile)(
    process.execPath,
    [cli, "publish", "Vol. 2", "--slug", "book", "--append", "--remote"],
    {
      cwd: root,
      env: { PATH: process.env.PATH, CFBOX_BIN: cfbox, NODE_OPTIONS: "--import=./stub.mjs" },
    },
  ).catch((error) => error);
  assert.match(stderr, /Remote assets synced, but D1 catalog update failed/);
  assert.match(stderr, /seed-book\.sql/);
  const [, dir] = /Stage: (\.work\/publish-\w+\/book)/.exec(stderr);
  assert.match(await fs.readFile(path.join(root, "synced"), "utf8"), /sync .*--overlay/);
  const manifest = await readJson(path.join(root, dir, "manifest.json"));
  assert.equal(manifest.units.length, 2);
  await fs.access(path.join(root, dir, manifest.packs[1].file));
  assert.deepEqual(await readJson(path.join(stage, "manifest.json")), manifest);
  assert.equal((await readJson(path.join(root, "library/book.json"))).units.length, 2);
  const batch = path.join(path.dirname(dir), "batch-1.json");
  assert.ok(stderr.includes(`npx cf d1 query ${id} --batch @${batch}`));
  const sql = (await readJson(path.join(root, batch))).map((row) => row.sql).join("\n") + "\n";
  assert.equal(sql, await fs.readFile(path.join(root, ".work/seed-book.sql"), "utf8"));
});

void test("refuse stale staged packs before a remote overlay", async (t) => {
  const root = await instance(t);
  const box = { ledger: path.join(root, "ledger") };
  await saveJson(path.join(box.ledger, "c%2Fbook.json"), {
    files: { "/c/book/pack-a.bin": { size: 4 } },
  });
  const book = { seriesSlug: "book", packs: [{ file: "pack-a.bin", bytes: 4 }] };
  await checkLivePacks(box, book);
  book.packs[0].file = "pack-b.bin";
  await assert.rejects(checkLivePacks(box, book), /differ from live ledger/);
});

void test("Suwayomi uses instance downloads and ComicInfo when GraphQL is offline", async (t) => {
  const root = await instance(t);
  await saveJson(path.join(root, "instance.json"), {
    suwayomiDownloads: "downloads",
    suwayomiUrl: "http://127.0.0.1:1",
  });
  const folder = path.join(root, "downloads/mangas/Source/Books/Chapter 1");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    path.join(folder, "ComicInfo.xml"),
    "<ComicInfo><Series>Books</Series><Writer>Artist</Writer><Genre>Drama, Mystery</Genre></ComicInfo>",
  );
  await sharp({ create: { width: 32, height: 48, channels: 3, background: "white" } })
    .png()
    .toFile(path.join(folder, "1.png"));
  await run(root, "from-suwayomi", "1");
  const entry = await readJson(path.join(root, "library/books.json"));
  assert.equal(entry.unitKind, "chapter");
  assert.equal(entry.author, "Artist");
  assert.deepEqual(entry.tags, ["Drama", "Mystery"]);
});

async function instance(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mangaroom-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await run(root, "init");
  return root;
}

void test("config binds production services and resolves the shipped bundle independent of cwd", () => {
  const options = {
    domain: "books.example.org",
    d1: { name: "books", id: "11111111-1111-4111-8111-111111111111" },
    assetsWorker: "books_assets",
    access: { issuer: "https://example.cloudflareaccess.com", aud: "audience" },
  };
  const { worker } = defineMangaRoomConfig(options);
  assert.equal(
    worker.entrypoint,
    fileURLToPath(new URL("../dist/worker/index.js", import.meta.url)),
  );
  assert.equal(worker.name, "mangaroom");
  assert.deepEqual(worker.domains, [options.domain]);
  assert.equal(worker.env.MANGA_ASSETS.worker, options.assetsWorker);
  assert.equal(worker.env.DB.id, options.d1.id);
  assert.equal(worker.env.ACCESS_AUD.value, "audience");
  assert.equal(worker.env.LOCAL_DEV_USER, undefined);
  assert.equal(worker.env.SERVICE_TOKEN_EMAIL, undefined);
  assert.equal(
    defineMangaRoomConfig({ ...options, serviceTokenEmail: "reader@example.org" }).worker.env
      .SERVICE_TOKEN_EMAIL.value,
    "reader@example.org",
  );
  assert.throws(() => defineMangaRoomConfig({ ...options, access: {} }));
});

void test("Bangumi handles nested infobox values, aliases, noisy tags and manual overrides", () => {
  const metadata = parseSubject(
    {
      id: 42,
      type: 1,
      name: "本",
      name_cn: " 书 ",
      summary: "  A story.\n",
      infobox: [
        { key: "作画", value: [{ v: "Artist" }] },
        { key: "原作", value: "Writer" },
        { key: "作者", value: "Artist" },
      ],
      tags: ["漫画", "Artist", "1999", "青春", "青春", "校园", "棒球", "恋爱", "体育"].map(
        (name) => ({ name }),
      ),
    },
    new Map([["Artist", "画家"]]),
  );
  assert.deepEqual(metadata, {
    bangumiId: 42,
    title: "书",
    originalTitle: "本",
    summary: "A story.",
    author: "画家 / Writer",
    tags: ["青春", "校园", "棒球", "恋爱", "体育"],
  });
  const original = { title: "Edited", tags: [], slug: "book" };
  assert.deepEqual(mergeMetadata(original, metadata), {
    ...metadata,
    slug: "book",
    title: "Edited",
  });
  assert.deepEqual(mergeMetadata(original, metadata, true), { ...metadata, slug: "book" });
  assert.equal(original.title, "Edited");
});

void test("migration is repeatable, preserves rows and consolidates its history", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const apply = () => migrate({}, (sql) => db.exec(sql));
  await apply();
  db.exec(`INSERT INTO series (slug, title, updated_at) VALUES ('book','Book','now');
    INSERT INTO user_favorites VALUES ('reader', 'book', 'then');
    INSERT INTO _mangaroom_migrations(name) VALUES ('0002_series_units.sql'), ('0003_series_metadata.sql');`);
  await apply();
  assert.equal(db.prepare("SELECT title FROM series").get().title, "Book");
  assert.equal(db.prepare("SELECT created_at FROM user_favorites").get().created_at, "then");
  assert.deepEqual(
    db
      .prepare("SELECT name FROM _mangaroom_migrations ORDER BY name")
      .all()
      .map((r) => r.name),
    ["0001_init.sql", "0003_favorites.sql", "0004_progress_resets.sql"],
  );
});

void test("instance precedence and init keep existing files unless forced", async (t) => {
  const root = await instance(t);
  const pkg = await readJson(new URL("../package.json", import.meta.url));
  assert.equal(
    (await readJson(path.join(root, "package.json"))).dependencies.mangaroom,
    "^" + pkg.version,
  );
  const child = path.join(root, "nested");
  await run(root, "init", "--instance", child);
  const file = path.join(child, "instance.json");
  await saveJson(file, { custom: true });
  await run(root, "init", "nested");
  assert.equal((await readJson(file)).custom, true);
  await run(root, "init", "nested", "--force");
  assert.equal((await readJson(file)).custom, undefined);
  await assert.rejects(run(root, "remove", "../nested"), /slug/);
});

void test("publish, metadata-only sync and local STORE export round-trip all passthrough formats", async (t) => {
  const root = await instance(t);
  const folder = path.join(root, "source", "Vol. 1");
  await fs.mkdir(folder, { recursive: true });
  const images = {};
  for (const [i, ext] of ["webp", "avif", "jpg", "png"].entries()) {
    const name = String(i + 1).padStart(4, "0") + "." + ext;
    const data = await sharp({
      create: { width: 32, height: 48, channels: 3, background: "white" },
    })
      .toFormat(ext)
      .toBuffer();
    await fs.writeFile(path.join(folder, name), data);
    images[name] = data;
  }
  const args = ["publish", "source", "--slug", "book", "--unit-kind", "volume", "--passthrough"];
  await run(root, ...args, "--dry-run");
  assert.deepEqual(await fs.readdir(path.join(root, "library")), []);
  await run(root, ...args);
  const file = path.join(root, "library/book.json");
  const dir = path.join(root, ".work/publish/c/book");
  const before = await readJson(path.join(dir, "manifest.json"));
  const pack = path.join(dir, before.packs[0].file);
  const stat = await fs.stat(pack);
  const entry = await readJson(file);
  assert.equal(entry.passthrough, true);
  await saveJson(file, {
    ...entry,
    title: "A & B",
    summary: "<A> & B's",
    author: "A. Writer",
    tags: ["Music"],
    units: [],
  });
  await run(root, "sync-meta", "--all");
  const updated = await readJson(path.join(dir, "manifest.json"));
  for (const key of ["pages", "units", "packs", "totalBytes"])
    assert.deepEqual(updated[key], before[key]);
  assert.equal(updated.description, "<A> & B's");
  assert.equal((await fs.stat(pack)).mtimeMs, stat.mtimeMs);
  assert.doesNotMatch(metadataSql(updated), /volumes|page_count|manifest_path/);
  await run(root, "export", "book", "--out", "exports", "--from", ".work/publish");
  const archive = await fs.readFile(path.join(root, "exports/book-vol-01.cbz"));
  assert.equal(archive.readUInt16LE(8), 0);
  const files = unzipSync(archive);
  for (const [name, bytes] of Object.entries(images))
    assert.deepEqual(Buffer.from(files[name]), bytes);
  const xml = strFromU8(files["ComicInfo.xml"]);
  assert.match(xml, /<Genre>Music<\/Genre>/);
  assert.match(xml, /<PageCount>4<\/PageCount>/);
  assert.equal(parseComicInfoXml(xml).series, "A & B");
  assert.equal(parseComicInfoXml(xml).summary, "<A> & B's");
  await run(root, "remove", "book");
  await assert.rejects(fs.access(file));
  await assert.rejects(fs.access(dir));
});

void test("mixed append, custom order, shared pack removal and collected volume replacement", async (t) => {
  const root = await instance(t);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  await migrate({}, (sql) => db.exec(sql));
  const publish = async (...args) => {
    await run(root, "publish", "--slug", "book", ...args);
    db.exec(await fs.readFile(path.join(root, ".work/seed-book.sql"), "utf8"));
  };
  const dir = path.join(root, ".work/publish/c/book");
  const manifest = () => readJson(path.join(dir, "manifest.json"));
  const file = path.join(root, "library/book.json");
  for (const [name, background] of Object.entries({
    "Vol. 12": "red",
    "batch/Ch. 1": "blue",
    "batch/Ch. 1.5": "green",
    "Vol. 13": "pink",
  })) {
    const folder = path.join(root, name);
    await fs.mkdir(folder, { recursive: true });
    await sharp({ create: { width: 32, height: 48, channels: 3, background } })
      .png()
      .toFile(path.join(folder, "1.png"));
  }
  await publish("Vol. 12");
  const first = await manifest();
  assert.equal(first.version, 1);
  const sibling = path.join(dir, first.packs[0].file);
  const stat = await fs.stat(sibling);
  delete first.units[0].kind;
  await saveJson(path.join(dir, "manifest.json"), first);
  await publish("batch", "--unit-kind", "chapter", "--append");
  const mixed = await manifest();
  assert.equal(mixed.unitKind, "mixed");
  assert.deepEqual(
    mixed.units.map((u) => [u.kind, u.number, u.sortOrder]),
    [
      ["volume", 12, 12],
      ["chapter", 1, 13],
      ["chapter", 1.5, 14],
    ],
  );
  assert.equal(mixed.packs.length, 2);
  assert.equal(mixed.pages[1].pack, mixed.pages[2].pack);
  assert.notEqual(mixed.pages[0].pack, mixed.pages[1].pack);
  const shared = path.join(dir, mixed.pages[1].pack);
  const entry = await readJson(file);
  entry.units[2].sortOrder = 12.5;
  await saveJson(file, entry);
  await run(root, "sync-meta", "book");
  const sorted = await manifest();
  db.exec(unitOrderSql(sorted).join("\n"));
  assert.deepEqual(
    sorted.units.map((u) => u.slug),
    ["vol-12", "ch-01-5", "ch-01"],
  );
  assert.deepEqual(sorted.pages[1], { ...mixed.pages[2], index: 1 });
  assert.deepEqual(
    db
      .prepare(
        "SELECT unit_kind,volume_number,sort_order,start_page FROM volumes ORDER BY sort_order",
      )
      .all()
      .map(Object.values),
    [
      ["volume", 12, 12, 0],
      ["chapter", 1.5, 12.5, 1],
      ["chapter", 1, 13, 2],
    ],
  );
  await publish("--remove-units", "ch-01-5");
  await fs.access(shared);
  const reduced = await manifest();
  assert.equal(reduced.units[1].startPage, 1);
  assert.deepEqual(
    reduced.pages.map((p) => p.index),
    [0, 1],
  );
  await publish("Vol. 13", "--append", "--remove-units", "ch-01");
  await assert.rejects(fs.access(shared), { code: "ENOENT" });
  const collected = await manifest();
  assert.equal(collected.unitKind, "volume");
  assert.equal(collected.packs.length, 2);
  assert.equal((await fs.stat(sibling)).mtimeMs, stat.mtimeMs);
  assert.deepEqual(
    db
      .prepare("SELECT slug FROM volumes ORDER BY sort_order")
      .all()
      .map((r) => r.slug),
    ["vol-12", "vol-13"],
  );
  await assert.rejects(
    run(root, "publish", "--slug", "book", "--remove-units", "vol-12,vol-13"),
    /whole series/,
  );
});

void test("fresh sync fetches only the manifest; HTTP export slices shared packs", async (t) => {
  const root = await instance(t);
  const manifest = {
    version: 1,
    unitKind: "chapter",
    seriesSlug: "book",
    title: "Old",
    packs: [{ file: "pack-abc.bin", bytes: 4 }],
    units: [
      { slug: "ch-01", startPage: 0, pageCount: 1 },
      { slug: "ch-02", startPage: 1, pageCount: 1 },
    ],
    pages: [0, 2].map((offset) => ({ pack: "pack-abc.bin", offset, length: 2 })),
  };
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.end(req.url.endsWith("manifest.json") ? JSON.stringify(manifest) : "abcd");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  await saveJson(path.join(root, "library/book.json"), { slug: "book", title: "New" });
  await run(root, "sync-meta", "book", "--manifest-origin", origin);
  assert.deepEqual(requests, ["/c/book/manifest.json"]);
  assert.equal(
    (await readJson(path.join(root, ".work/publish/c/book/manifest.json"))).title,
    "New",
  );
  await run(root, "export", "book", "--out", "exports", "--from", origin);
  assert.deepEqual(requests.slice(1), ["/c/book/manifest.json", "/c/book/pack-abc.bin"]);
  const files = unzipSync(await fs.readFile(path.join(root, "exports/book-ch-02.cbz")));
  assert.equal(strFromU8(files["0001.webp"]), "cd");
});
