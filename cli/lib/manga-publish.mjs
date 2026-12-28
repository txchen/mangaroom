import fs from "node:fs/promises";
import path from "node:path";
import { scanSeriesSource } from "./archive-reader.mjs";
import {
  buildSeriesSql,
  checkPublishPaths,
  DEFAULT_MAX_PACK_BYTES,
  ingestSeries,
} from "./ingest-lib.mjs";
import {
  assetsConfig,
  cfbox,
  checkSlug,
  libraryFile,
  localSeed,
  readJson,
  saveJson,
  stageDir,
  workerConfig,
} from "./instance.mjs";
import { lookup } from "./bangumi.mjs";
import { checkLivePacks, libraryEntry, updateCatalog } from "./library.mjs";

async function checkFreshUnits(slug, current, basePath, units) {
  const proposed = new Set(units.map((u) => u.slug));
  const previous = new Set(current.units?.map((u) => u.slug));
  const standard = path.resolve(stageDir(slug), "manifest.json");
  for (const file of new Set([basePath, standard])) {
    const manifest = await readJson(file, null);
    if (!manifest) continue;
    if (manifest.seriesSlug !== slug) throw new Error("Mismatched staged manifest: " + file);
    for (const unit of manifest.units) previous.add(unit.slug);
  }
  const omitted = [...previous].filter((name) => !proposed.has(name));
  if (omitted.length)
    throw new Error(
      `Fresh publish would omit units: ${omitted.join(", ")}. Restore them or explicitly use --remove-units ${omitted.join(",")} against the current stage (deletes their progress). If removing all existing units, --append new units in the same command.`,
    );
}

export async function publish(input, flags) {
  const removeUnits = flags["remove-units"]?.split(",").map((s) => s.trim()) ?? [];
  if (!input && !(removeUnits.length && flags.slug))
    throw new Error("Expected a source or --slug with --remove-units");
  if (removeUnits.length && flags["replace-unit"])
    throw new Error("Cannot replace and remove together");
  const replaceUnit = flags["replace-unit"];
  if (flags.append && replaceUnit) throw new Error("Use --replace-unit without --append");
  if (flags.lookup && flags.lookup !== "bangumi")
    throw new Error("Only --lookup bangumi is supported");
  if (flags.slug) checkSlug(flags.slug);
  const scan = input
    ? await scanSeriesSource(input, {
        slug: flags.slug,
        title: flags.title,
        unitKind: flags["unit-kind"],
      })
    : { seriesSlug: flags.slug, units: [] };
  const slug = checkSlug(scan.seriesSlug);
  if (slug === "series" && !flags.slug) throw new Error("Specify a unique --slug for this title");
  const file = libraryFile(slug);
  const current = await readJson(file, {});
  const outRoot = path.resolve(flags.out ?? ".work/publish/c");
  const cache = path.join(outRoot, slug);
  await checkPublishPaths(input, cache);
  const seed = flags.seed ?? ".work/seed-" + slug + ".sql";
  if (flags.seed) {
    await checkPublishPaths(input, seed);
    await checkPublishPaths(cache, seed);
  }
  const basePath = flags["base-manifest"] ?? path.join(cache, "manifest.json");
  const prune = Boolean(replaceUnit || removeUnits.length);
  const incremental = flags.append || prune || flags["base-manifest"];
  const base = incremental ? await readJson(basePath) : null;
  if (incremental && (base?.version !== 1 || base.seriesSlug !== slug))
    throw new Error("Expected matching v1 base manifest");
  if (flags.remote && !incremental) await checkFreshUnits(slug, current, basePath, scan.units);
  const preset = flags.preset ?? current.preset ?? "digital";
  const maxPackBytes = Math.round(Number(flags["pack-mb"] ?? 24) * 1048576);
  if (
    !Number.isSafeInteger(maxPackBytes) ||
    maxPackBytes < 1 ||
    maxPackBytes > DEFAULT_MAX_PACK_BYTES
  )
    throw new Error("--pack-mb must be positive and at most 24");
  if (!["digital", "scan", "webtoon"].includes(preset)) throw new Error("Invalid preset");
  const meta =
    flags.lookup || flags["bangumi-id"]
      ? await lookup({
          id: flags["bangumi-id"],
          query: flags.query ?? scan.title,
          dryRun: flags["dry-run"],
        })
      : {};
  const target = replaceUnit && base.units.find((u) => u.slug === replaceUnit);
  const options = {
    input,
    seriesSlug: slug,
    baseManifest: base,
    baseDir: path.dirname(basePath),
    removeUnits,
    replaceUnit,
    preset,
    maxPackBytes,
    title: flags.title ?? current.title ?? meta.title,
    author: flags.author ?? (current.author || meta.author || undefined),
    description: flags.description ?? (current.summary || meta.summary || undefined),
    originalTitle: flags["original-title"] ?? current.originalTitle ?? meta.originalTitle,
    status: flags.status ?? current.status,
    tags:
      flags.tags
        ?.split(",")
        .map((t) => t.trim())
        .filter(Boolean) ??
      (current.tags?.length ? current.tags : (meta.tags ?? base?.tags ?? scan.tags)),
    defaultDirection: flags["default-direction"] ?? current.defaultDirection,
    defaultLayout: flags["default-layout"] ?? current.defaultLayout,
    bangumiId: meta.bangumiId ?? current.bangumiId,
    unitKind: flags["unit-kind"] ?? (target ? (target.kind ?? base.unitKind) : scan.unitKind),
    passthrough: flags.passthrough ?? current.passthrough ?? false,
    splitDoublePages: flags["split-double-pages"],
    maxLongEdge: flags["max-edge"] ? Number(flags["max-edge"]) : undefined,
    concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
  };
  if (options.unitKind === scan.unitKind) options.sourceScan = scan;
  if (flags["dry-run"]) {
    const { addedUnits } = await ingestSeries({ ...options, outRoot, dryRun: true });
    console.log(
      slug,
      options.title ?? scan.title,
      options.author ?? scan.author,
      preset,
      options.unitKind,
    );
    for (const name of removeUnits) console.log("Remove", name);
    for (const unit of addedUnits) console.log(unit.slug, unit.title, unit.pageCount, "pages");
    return;
  }
  const worker = flags.remote ? await workerConfig() : null;
  if (worker) {
    const box = await assetsConfig(worker);
    if (base) await checkLivePacks(box, base);
  }
  await fs.mkdir(".work", { recursive: true });
  const temporary = flags.remote ? await fs.mkdtemp(".work/publish-") : null;
  let preserve = false;
  try {
    const { seriesDir, manifest, writtenFiles } = await ingestSeries({
      ...options,
      outRoot: temporary ?? outRoot,
    });
    const lines = buildSeriesSql(manifest, { removeUnits });
    await fs.mkdir(path.dirname(seed), { recursive: true });
    await fs.writeFile(seed, lines.join("\n") + "\n");
    if (flags.remote) {
      const args = ["sync", "--prefix", "/c/" + slug + "/", "--dir", seriesDir];
      if (prune) {
        // A full prefix sync drops orphans but reuses unchanged assets by hash.
        for (const asset of [
          manifest.cover,
          ...manifest.units.map((u) => u.cover),
          ...manifest.packs.map((p) => p.file),
        ]) {
          if (!asset || writtenFiles.includes(asset)) continue;
          if (!/^(covers\/)?[\w.-]+\.(webp|bin)$/.test(asset))
            throw new Error("Invalid asset: " + asset);
          await fs.mkdir(path.dirname(path.join(seriesDir, asset)), { recursive: true });
          await fs.copyFile(path.join(path.dirname(basePath), asset), path.join(seriesDir, asset));
        }
      } else if (incremental) args.push("--overlay");
      await cfbox(...args);
      preserve = true;
      if (!incremental || prune) await fs.rm(cache, { recursive: true, force: true });
      await fs.cp(seriesDir, cache, { recursive: true });
    } else if (flags.local || flags.publish) await localSeed(seed);
    await saveJson(
      file,
      libraryEntry(manifest, {
        ...options,
        coverUnit: removeUnits.includes(current.coverUnit) ? undefined : current.coverUnit,
      }),
    );
    if (worker) {
      await updateCatalog(worker, lines, { temporary, seriesDir, seed });
      preserve = false;
    }
    console.log(
      flags.remote ? "Published" : "Staged",
      slug,
      manifest.units.length,
      "units,",
      manifest.pageCount,
      "pages,",
      manifest.packs.length,
      "packs",
    );
  } finally {
    if (temporary && !preserve) await fs.rm(temporary, { recursive: true, force: true });
  }
}
