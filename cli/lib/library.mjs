import fs from "node:fs/promises";
import path from "node:path";
import {
  assetsConfig,
  cfbox,
  checkSlug,
  libraryFile,
  query,
  readJson,
  saveJson,
  stageDir,
  workerConfig,
} from "./instance.mjs";
import {
  metadataSql,
  orderUnits,
  validateMetadata,
  withUnitKinds,
  unitOrderSql,
} from "./ingest-lib.mjs";

const fields = [
  "title",
  "originalTitle",
  "author",
  "status",
  "tags",
  "defaultDirection",
  "defaultLayout",
  "bangumiId",
];
export function libraryEntry(
  manifest,
  { preset = "digital", passthrough = false, coverUnit } = {},
) {
  return {
    slug: manifest.seriesSlug,
    ...Object.fromEntries(
      fields.map((key) => [key, manifest[key] ?? (key === "tags" ? [] : null)]),
    ),
    summary: manifest.description ?? "",
    unitKind: manifest.unitKind,
    preset,
    passthrough,
    coverUnit: coverUnit ?? manifest.units[0]?.slug,
    units: manifest.units.map(({ slug, title, number, kind, sortOrder, pageCount }) => ({
      kind: kind ?? manifest.unitKind,
      sortOrder,
      slug,
      title,
      number,
      pageCount,
    })),
  };
}

export function patchMetadata(manifest, entry) {
  if (entry.slug !== manifest.seriesSlug || !entry.title?.trim())
    throw new Error("Expected matching slug and nonempty title");
  const orders = new Map();
  for (const unit of entry.units ?? []) {
    if (unit.sortOrder === undefined) continue;
    if (!Number.isFinite(unit.sortOrder) || orders.has(unit.slug))
      throw new Error("Invalid sortOrder or duplicate unit: " + unit.slug);
    orders.set(unit.slug, unit.sortOrder);
  }
  const units = withUnitKinds(manifest).units.map((unit) => {
    if (!orders.has(unit.slug)) return unit;
    const sortOrder = orders.get(unit.slug);
    orders.delete(unit.slug);
    return { ...unit, sortOrder };
  });
  if (orders.size) throw new Error("Unknown unit in library: " + orders.keys().next().value);
  const sizes = new Map(manifest.packs.map((pack) => [pack.file, pack.bytes]));
  const updated = { ...manifest, ...orderUnits(units, manifest.pages, sizes) };
  for (const key of fields) if (key in entry) updated[key] = entry[key];
  if ("summary" in entry) updated.description = entry.summary ?? "";
  for (const key of ["author", "description", "originalTitle"]) {
    if (updated[key] != null && typeof updated[key] !== "string")
      throw new Error("Expected text for " + key);
  }
  updated.author ??= "";
  validateMetadata(updated);
  return updated;
}

async function download(url) {
  const headers = {};
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = process.env;
  if (id && secret && url.origin === "https://" + (await workerConfig()).domains[0]) {
    headers["CF-Access-Client-Id"] = id;
    headers["CF-Access-Client-Secret"] = secret;
  }
  const response = await fetch(url, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(
      `HTTP ${response.status} reading ${url.pathname}. Check Access credentials or use a local copy.`,
    );
  return Buffer.from(await response.arrayBuffer());
}

export async function openSeries(slug, from) {
  checkSlug(slug);
  let read;
  if (/^https?:\/\//i.test(from)) {
    const url = new URL(from);
    let base = url.pathname.replace(/\/manifest\.json$|\/$/, "");
    if (!base.endsWith("/" + slug)) base += (base.endsWith("/c") ? "" : "/c") + "/" + slug;
    url.pathname = base + "/";
    read = (name) => download(new URL(name, url));
  } else {
    const dir = from ?? stageDir(slug);
    for (const candidate of [dir, path.join(dir, slug), path.join(dir, "c", slug)]) {
      try {
        await fs.access(path.join(candidate, "manifest.json"));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      read = (name) => fs.readFile(path.join(candidate, name));
      break;
    }
    if (!read) {
      if (from) throw new Error("No manifest.json under " + dir);
      return openSeries(slug, "https://" + (await workerConfig()).domains[0]);
    }
  }
  const manifest = JSON.parse(await read("manifest.json"));
  if (
    manifest.version !== 1 ||
    manifest.seriesSlug !== slug ||
    !Array.isArray(manifest.units) ||
    !Array.isArray(manifest.pages) ||
    !Array.isArray(manifest.packs)
  )
    throw new Error("Invalid manifest for " + slug);
  return { manifest: withUnitKinds(manifest), read };
}

export async function checkLivePacks(box, manifest) {
  const slug = checkSlug(manifest.seriesSlug);
  const ledger = await readJson(path.join(box.ledger, "c%2F" + slug + ".json"));
  const prefix = "/c/" + slug + "/";
  const packs = Object.keys(ledger.files).filter((file) => file.endsWith(".bin"));
  if (
    packs.length !== manifest.packs.length ||
    manifest.packs.some((p) => ledger.files[prefix + p.file]?.size !== p.bytes)
  )
    throw new Error(
      "Staged packs differ from live ledger. Supply --manifest-origin with the current manifest.",
    );
}

export async function updateCatalog(worker, lines, { temporary, seriesDir, seed, metadataSlug }) {
  const batches = [];
  for (let i = 0; i < lines.length; i += 50) batches.push(lines.slice(i, i + 50));
  try {
    for (const [i, batch] of batches.entries()) {
      const [result] = await query(batch.join("\n"), worker);
      if (metadataSlug && i === 0 && result.results.length !== 1)
        throw new Error("Missing D1 series: " + metadataSlug);
    }
  } catch (error) {
    const commands = [];
    for (const [i, batch] of batches.entries()) {
      const file = path.join(temporary, `batch-${i + 1}.json`);
      await saveJson(
        file,
        batch.map((sql) => ({ sql })),
      );
      commands.push(`npx cf d1 query ${worker.env.DB.id} --batch @${file}`);
    }
    throw new Error(
      `Remote assets synced, but D1 catalog update failed. Stage: ${seriesDir}. Seed SQL: ${seed}.\n` +
        `Fix the error and replay these idempotent batches from the instance directory:\n${commands.join("\n")}\n${error.stderr?.trim() || error.message}`,
      { cause: error },
    );
  }
}

export async function syncMetadata(slug, flags) {
  const entry = await readJson(libraryFile(slug));
  const { manifest } = await openSeries(slug, flags["manifest-origin"]);
  const updated = patchMetadata(manifest, entry);
  if (flags.remote) {
    const worker = await workerConfig();
    await checkLivePacks(await assetsConfig(worker), manifest);
    const prefix = "/c/" + slug + "/";
    await fs.mkdir(".work", { recursive: true });
    const temporary = await fs.mkdtemp(".work/meta-");
    const seriesDir = path.join(temporary, slug);
    const seed = path.join(temporary, "seed.sql");
    const lines = [metadataSql(updated)];
    if (entry.units?.some((u) => u.sortOrder !== undefined)) lines.push(...unitOrderSql(updated));
    let preserve = false;
    try {
      await saveJson(path.join(seriesDir, "manifest.json"), updated);
      await fs.writeFile(seed, lines.join("\n") + "\n");
      await cfbox("sync", "--overlay", "--prefix", prefix, "--dir", seriesDir);
      preserve = true;
      await saveJson(path.join(stageDir(slug), "manifest.json"), updated);
      await updateCatalog(worker, lines, { temporary, seriesDir, seed, metadataSlug: slug });
      preserve = false;
    } finally {
      if (!preserve) await fs.rm(temporary, { recursive: true, force: true });
    }
    console.log("Updated D1 series:", slug);
  } else {
    await saveJson(path.join(stageDir(slug), "manifest.json"), updated);
  }
  console.log("Updated manifest:", slug);
}
