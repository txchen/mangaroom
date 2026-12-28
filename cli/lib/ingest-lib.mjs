import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  isImageFilename,
  naturalCompare,
  readUnitArchive,
  scanSeriesSource,
  seriesUnitKind,
  sortPageNames,
} from "./archive-reader.mjs";

export { isImageFilename, naturalCompare, sortPageNames };

export const DEFAULT_MAX_PACK_BYTES = 24 * 1024 * 1024;
export const MAX_LONG_EDGE = 2000;
export const COVER_WIDTH = 480;
export const SPREAD_ASPECT_RATIO = 1.15;
export const MAX_EDGE_TRIM = 0.15;
export const DEFAULT_CONCURRENCY = Math.max(1, Math.min(os.cpus().length || 4, 6));

const FULL_CROP = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Determines whether an RGB image buffer is predominantly monochrome grayscale.
 */
export function detectGrayscale(rgbBuffer, pixelCount) {
  if (pixelCount <= 0) return true;
  let chromaticPixels = 0;
  for (let i = 0; i < pixelCount * 3; i += 3) {
    const r = rgbBuffer[i];
    const g = rgbBuffer[i + 1];
    const b = rgbBuffer[i + 2];
    const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
    if (maxDiff > 14) {
      chromaticPixels += 1;
    }
  }
  return chromaticPixels / pixelCount < 0.015;
}

/**
 * Computes a normalized [0..1] bounding box of non-white artwork from a single-channel
 * grayscale image buffer, adding a small padding margin so panel borders never clip.
 */
export function detectCropBox(grayBuffer, width, height) {
  const full = { ...FULL_CROP };
  if (width < 4 || height < 4) return full;

  const whiteThreshold = 240;
  const minRowInk = Math.max(2, Math.floor(width * 0.004));
  const minColInk = Math.max(2, Math.floor(height * 0.004));

  let top = 0;
  while (top < height) {
    let dark = 0;
    const rowOffset = top * width;
    for (let x = 0; x < width; x++) {
      if (grayBuffer[rowOffset + x] < whiteThreshold) dark += 1;
    }
    if (dark >= minRowInk) break;
    top += 1;
  }

  if (top >= height) return full;

  let bottom = height - 1;
  while (bottom > top) {
    let dark = 0;
    const rowOffset = bottom * width;
    for (let x = 0; x < width; x++) {
      if (grayBuffer[rowOffset + x] < whiteThreshold) dark += 1;
    }
    if (dark >= minRowInk) break;
    bottom -= 1;
  }

  let left = 0;
  while (left < width) {
    let dark = 0;
    for (let y = top; y <= bottom; y++) {
      if (grayBuffer[y * width + left] < whiteThreshold) dark += 1;
    }
    if (dark >= minColInk) break;
    left += 1;
  }

  let right = width - 1;
  while (right > left) {
    let dark = 0;
    for (let y = top; y <= bottom; y++) {
      if (grayBuffer[y * width + right] < whiteThreshold) dark += 1;
    }
    if (dark >= minColInk) break;
    right -= 1;
  }

  // Add subtle ~0.8% padding so outer ink strokes breathe cleanly.
  const padX = Math.max(1, Math.round(width * 0.008));
  const padY = Math.max(1, Math.round(height * 0.008));
  const x0 = Math.max(0, left - padX);
  const y0 = Math.max(0, top - padY);
  const x1 = Math.min(width, right + 1 + padX);
  const y1 = Math.min(height, bottom + 1 + padY);

  const w = (x1 - x0) / width;
  const h = (y1 - y0) / height;

  // Guard against blank/minimal text pages or negligible margins (<1.5% trim total).
  if (w < 0.25 || h < 0.25) return full;
  if (w > 0.985 && h > 0.985) return full;

  return {
    x: round4(x0 / width),
    y: round4(y0 / height),
    w: round4(w),
    h: round4(h),
  };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isFullBleedCrop(cropBox) {
  return (
    cropBox.x <= 0.01 &&
    cropBox.y <= 0.01 &&
    cropBox.x + cropBox.w >= 0.99 &&
    cropBox.y + cropBox.h >= 0.99
  );
}

/**
 * Stabilizes per-unit crop boxes so sparse/caption pages never over-zoom awkwardly:
 * - Preserves full-bleed covers and spreads untouched.
 * - Clamps every side's trim to <= MAX_EDGE_TRIM (0.15).
 * - Clamps outlier trims against the unit's median ink bounds without ever cutting into artwork
 *   (stabilized trim is always <= raw trim).
 */
export function stabilizeUnitCropBoxes(pages) {
  if (pages.length === 0) return [];

  const edges = pages.map((page) => {
    const box = page.cropBox ?? FULL_CROP;
    const l = Math.max(0, box.x);
    const t = Math.max(0, box.y);
    const r = Math.max(0, 1 - (box.x + box.w));
    const b = Math.max(0, 1 - (box.y + box.h));
    const fullBleed = Boolean(page.isSpread) || isFullBleedCrop(box);
    return { l, t, r, b, fullBleed };
  });

  const interior = edges.filter((e) => !e.fullBleed);
  const hasMedian = interior.length >= 3;
  const medL = hasMedian
    ? Math.min(MAX_EDGE_TRIM, median(interior.map((e) => e.l)))
    : MAX_EDGE_TRIM;
  const medR = hasMedian
    ? Math.min(MAX_EDGE_TRIM, median(interior.map((e) => e.r)))
    : MAX_EDGE_TRIM;
  const medT = hasMedian
    ? Math.min(MAX_EDGE_TRIM, median(interior.map((e) => e.t)))
    : MAX_EDGE_TRIM;
  const medB = hasMedian
    ? Math.min(MAX_EDGE_TRIM, median(interior.map((e) => e.b)))
    : MAX_EDGE_TRIM;

  const stabilizeEdge = (raw, med) => {
    const capped = Math.min(raw, MAX_EDGE_TRIM);
    if (!hasMedian) return capped;
    const ceiling = Math.min(MAX_EDGE_TRIM, med + 0.02);
    return capped > ceiling ? ceiling : capped;
  };

  return pages.map((page, idx) => {
    const e = edges[idx];
    if (e.fullBleed) {
      return { ...page, cropBox: { ...FULL_CROP } };
    }
    const l = round4(stabilizeEdge(e.l, medL));
    const r = round4(stabilizeEdge(e.r, medR));
    const t = round4(stabilizeEdge(e.t, medT));
    const b = round4(stabilizeEdge(e.b, medB));
    const w = round4(1 - l - r);
    const h = round4(1 - t - b);

    if (w > 0.985 && h > 0.985) {
      return { ...page, cropBox: { ...FULL_CROP } };
    }
    return {
      ...page,
      cropBox: { x: l, y: t, w, h },
    };
  });
}

/**
 * Splits a pre-merged landscape double-page scan down the center into RTL `[right, left]` buffers.
 */
export async function splitDoublePageImage(inputBuffer) {
  const oriented = sharp(inputBuffer, { failOn: "none" }).rotate();
  const meta = await oriented.metadata();
  const { width, height } = meta.autoOrient;
  if (width <= 0 || height <= 0 || width <= height * SPREAD_ASPECT_RATIO) {
    return [inputBuffer];
  }

  const normalizedBuf = await oriented.png().toBuffer();
  const halfLeft = Math.floor(width / 2);
  const halfRight = width - halfLeft;

  const [rightBuf, leftBuf] = await Promise.all([
    sharp(normalizedBuf).extract({ left: halfLeft, top: 0, width: halfRight, height }).toBuffer(),
    sharp(normalizedBuf).extract({ left: 0, top: 0, width: halfLeft, height }).toBuffer(),
  ]);

  return [rightBuf, leftBuf];
}

async function analyzePage(image) {
  const sample = image.clone().resize(320, 320, { fit: "inside", withoutEnlargement: true });
  const { data, info } = await sample
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const isGrayscale = channels === 1 || detectGrayscale(data, width * height);
  const gray =
    channels === 1
      ? data
      : await sharp(data, { raw: { width, height, channels } }).grayscale().raw().toBuffer();
  return { isGrayscale, cropBox: detectCropBox(gray, width, height) };
}

function pageInfo(width, height) {
  return { width, height, isSpread: width > height * SPREAD_ASPECT_RATIO };
}

async function processSourceImage(
  input,
  { preset = "digital", maxLongEdge = MAX_LONG_EDGE, passthrough },
) {
  const source = sharp(input, { failOn: "none" }).rotate();
  const webtoon = preset === "webtoon";
  if (passthrough) {
    const meta = await source.metadata();
    const { width, height } = meta.autoOrient;
    const format = meta.format === "heif" && meta.compression === "av1" ? "avif" : meta.format;
    if (["avif", "webp", "jpeg", "png"].includes(format) && !(webtoon && height > 2400)) {
      const analysis = webtoon ? { cropBox: FULL_CROP } : await analyzePage(source);
      return [{ buffer: input, mime: `image/${format}`, ...pageInfo(width, height), ...analysis }];
    }
  }

  const { data, info } = await source
    .resize({
      width: webtoon ? 1080 : maxLongEdge,
      height: webtoon ? undefined : maxLongEdge,
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const image = sharp(data, { raw: { width, height, channels: 3 } });
  if (webtoon) {
    // Resize once before cutting, so adjacent strips share the exact same pixel grid.
    const pages = [];
    const step = height > 2400 ? 2000 : height;
    for (let top = 0; top < height; top += step) {
      const h = Math.min(step, height - top);
      const buffer = await image
        .clone()
        .extract({ left: 0, top, width, height: h })
        .webp({ quality: 84 })
        .toBuffer();
      pages.push({
        buffer,
        mime: "image/webp",
        ...pageInfo(width, h),
        isGrayscale: false,
        cropBox: FULL_CROP,
      });
    }
    return pages;
  }

  const scan = preset === "scan";
  if (scan) image.grayscale().normalize({ lower: 2, upper: 98 });
  const analysis = await analyzePage(image);
  const isGrayscale = scan || analysis.isGrayscale;
  if (isGrayscale) image.grayscale().toColourspace("b-w");
  const buffer = await image.webp({ quality: isGrayscale ? 78 : 84 }).toBuffer();
  return [
    {
      buffer,
      mime: "image/webp",
      ...pageInfo(width, height),
      isGrayscale,
      cropBox: analysis.cropBox,
    },
  ];
}

export async function processPageImage(input, options = {}) {
  const pages = await processSourceImage(input, options);
  return pages.length === 1 ? pages[0] : pages;
}

export async function generateCoverThumbnail(inputBuffer, targetWidth = COVER_WIDTH) {
  return sharp(inputBuffer, { failOn: "none" })
    .rotate()
    .resize({
      width: targetWidth,
      height: targetWidth * 2,
      fit: "inside",
      withoutEnlargement: true,
      kernel: sharp.kernel.lanczos3,
    })
    .webp({ quality: 82, effort: 4 })
    .toBuffer();
}

export async function mapWithConcurrency(items, concurrency, workerFn) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = Array.from({ length: items.length });
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await workerFn(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

// Keep only the unfinished pack between units, even for a long chapter series.
function createPackBuilder(maxPackBytes) {
  if (
    !Number.isSafeInteger(maxPackBytes) ||
    maxPackBytes <= 0 ||
    maxPackBytes > DEFAULT_MAX_PACK_BYTES
  ) {
    throw new Error("Pack size must be positive and at most 24 MiB");
  }
  const pageLocations = [];
  let lastUnit;
  let lastKind;
  let buffers = [];
  let size = 0;

  function flush() {
    if (!buffers.length) return;
    const data = Buffer.concat(buffers, size);
    const shortHash = crypto.createHash("sha256").update(data).digest("hex").slice(0, 10);
    const file = `pack-${shortHash}.bin`;
    const pack = { file, bytes: size, data };
    let offset = 0;
    for (const { length } of buffers) {
      pageLocations.push({ pack: file, offset, length });
      offset += length;
    }
    buffers = [];
    size = 0;
    return pack;
  }

  function add(page, unitSlug, kind) {
    const boundary = unitSlug !== lastUnit && (kind === "volume" || lastKind === "volume");
    lastUnit = unitSlug;
    lastKind = kind;
    if (page.buffer.length > DEFAULT_MAX_PACK_BYTES) {
      throw new Error("Single page exceeds the 24 MiB limit; resize it or disable passthrough");
    }
    const finished = boundary || size + page.buffer.length > maxPackBytes ? flush() : undefined;
    buffers.push(page.buffer);
    size += page.buffer.length;
    return finished;
  }

  return { add, flush, pageLocations };
}

export function buildSeriesPacks(encodedPages, options = {}) {
  const max =
    typeof options === "number" ? options : (options.maxPackBytes ?? DEFAULT_MAX_PACK_BYTES);
  const builder = createPackBuilder(max);
  const packs = new Map();
  for (const page of encodedPages) {
    const pack = builder.add(page, page.unitSlug, page.kind ?? options.unitKind);
    if (pack) packs.set(pack.file, pack);
  }
  const last = builder.flush();
  if (last) packs.set(last.file, last);
  return { packs: [...packs.values()], pageLocations: builder.pageLocations };
}

async function resolveDestination(dir) {
  try {
    return await fs.realpath(dir);
  } catch (err) {
    if (err.code !== "ENOENT" || dir === path.dirname(dir)) throw err;
    // Do not treat a dangling symlink as a directory we can safely create.
    if (
      await fs.lstat(dir).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      })
    )
      throw err;
    return path.join(await resolveDestination(path.dirname(dir)), path.basename(dir));
  }
}

export async function checkPublishPaths(input, destination) {
  if (!input) return;
  const source = path.resolve(input);
  const output = path.resolve(destination);
  const contains = (parent, child) => {
    const rel = path.relative(parent, child);
    return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
  };
  const realSource = await resolveDestination(source);
  const realOutput = await resolveDestination(output);
  if (
    contains(source, output) ||
    contains(output, source) ||
    contains(realSource, realOutput) ||
    contains(realOutput, realSource)
  ) {
    throw new Error(`Input and publish destination overlap: ${source} and ${output}`);
  }
}

function seriesMetadata(source) {
  const { originalTitle, status, tags, defaultDirection, defaultLayout, bangumiId } = source;
  return { originalTitle, status, tags, defaultDirection, defaultLayout, bangumiId };
}

// Unit offsets address the input pages. Rebuild logical order without moving pack bytes.
export function orderUnits(units, pages, packSizes) {
  const orderedPages = [];
  const orderedUnits = [...units]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((unit) => {
      const startPage = orderedPages.length;
      for (const page of pages.slice(unit.startPage, unit.startPage + unit.pageCount)) {
        orderedPages.push({ ...page, index: orderedPages.length });
      }
      return { ...unit, startPage };
    });
  const files = new Set(orderedPages.map((page) => page.pack));
  const packs = [...files].map((file) => ({ file, bytes: packSizes.get(file) }));
  return {
    units: orderedUnits,
    pages: orderedPages,
    packs,
    unitKind: seriesUnitKind(orderedUnits),
  };
}

export function withUnitKinds(manifest) {
  const units = manifest.units.map((unit) => {
    const kind = unit.kind ?? manifest.unitKind;
    if (kind !== "volume" && kind !== "chapter") throw new Error("Invalid unit kind: " + unit.slug);
    return { ...unit, kind };
  });
  return { ...manifest, units, unitKind: seriesUnitKind(units) };
}

function selectUnits(units, baseUnits, removeUnits, replaceUnit) {
  const removed = new Set(removeUnits);
  for (const slug of removed) {
    if (!baseUnits.some((u) => u.slug === slug)) throw new Error("Unknown removal unit: " + slug);
  }
  const target = baseUnits.find((u) => u.slug === replaceUnit);
  if (replaceUnit !== undefined && !target)
    throw new Error(`Unknown replacement unit: ${replaceUnit}`);
  if (target && !units.some((u) => u.slug === replaceUnit)) {
    throw new Error(`Replacement unit not found in source: ${replaceUnit}`);
  }

  const existingSlugs = new Set(baseUnits.map((u) => u.slug));
  const existingHashes = new Set(baseUnits.map((u) => u.sourceHash).filter(Boolean));

  const unitsToEncode = [];
  const skippedUnits = [];
  for (const unit of units) {
    const skip = target
      ? unit.slug !== replaceUnit
      : existingSlugs.has(unit.slug) || (unit.sourceHash && existingHashes.has(unit.sourceHash));
    if (skip) {
      skippedUnits.push(unit);
    } else {
      unitsToEncode.push(unit);
    }
  }

  if (units.length && !unitsToEncode.length)
    throw new Error(
      "No new units to append; use --replace-unit for corrections or omit the source for removal only",
    );
  const retained = baseUnits.filter((u) => u !== target && !removed.has(u.slug));
  if (!retained.length && !unitsToEncode.length)
    throw new Error("Use remove to delete a whole series");
  return { removed, target, retained, unitsToEncode, skippedUnits };
}

export async function ingestSeries({
  dryRun = false,
  input,
  sourceScan,
  seriesSlug,
  title,
  author,
  description,
  unitKind,
  outRoot,
  baseManifest = null,
  baseDir = path.join(outRoot, baseManifest?.seriesSlug ?? ""),
  removeUnits = [],
  preset = "digital",
  passthrough = false,
  replaceUnit,
  originalTitle = baseManifest?.originalTitle,
  status = baseManifest?.status,
  tags = baseManifest?.tags,
  defaultDirection = baseManifest?.defaultDirection,
  defaultLayout = !baseManifest && preset === "webtoon" ? "webtoon" : baseManifest?.defaultLayout,
  bangumiId = baseManifest?.bangumiId,
  maxPackBytes = DEFAULT_MAX_PACK_BYTES,
  maxLongEdge = MAX_LONG_EDGE,
  concurrency = DEFAULT_CONCURRENCY,
  splitDoublePages = false,
}) {
  if (!["digital", "scan", "webtoon"].includes(preset))
    throw new Error(`Unknown preset: ${preset}`);
  validateMetadata({ status, defaultDirection, defaultLayout, tags, bangumiId });
  if (baseManifest) {
    if (baseManifest.version !== 1) throw new Error("Expected a v1 base manifest");
    baseManifest = withUnitKinds(baseManifest);
  }
  const scan =
    sourceScan ??
    (input
      ? await scanSeriesSource(input, {
          slug: seriesSlug,
          title,
          author,
          description,
          unitKind: unitKind ?? baseManifest?.units.find((u) => u.slug === replaceUnit)?.kind,
        })
      : { units: [] });

  const effectiveSlug = baseManifest?.seriesSlug ?? scan.seriesSlug;
  const incremental = Boolean(baseManifest);
  const baseUnits = baseManifest?.units ?? [];
  const { removed, target, retained, unitsToEncode, skippedUnits } = selectUnits(
    scan.units,
    baseUnits,
    removeUnits,
    replaceUnit,
  );
  const seriesDir = path.join(outRoot, effectiveSlug);
  await checkPublishPaths(input, seriesDir);
  if (!input && sourceScan) {
    for (const unit of sourceScan.units) await checkPublishPaths(unit.sourcePath, seriesDir);
  }
  if (dryRun) return { addedUnits: unitsToEncode, skippedUnits };

  const maxOrder = Math.max(...baseUnits.map((u) => u.sortOrder));
  const continueOrder =
    incremental &&
    !target &&
    unitsToEncode.some((unit) => unit.kind !== baseManifest.unitKind || unit.sortOrder <= maxOrder);
  const builder = createPackBuilder(maxPackBytes);
  if (!incremental) {
    await fs.rm(seriesDir, { recursive: true, force: true });
  }
  await fs.mkdir(seriesDir, { recursive: true });

  const writtenFiles = [];
  const newUnitEntries = [];
  const newPageEntries = [];
  const packSizes = new Map((baseManifest?.packs ?? []).map((p) => [p.file, p.bytes]));
  async function writePack(pack) {
    if (!pack || packSizes.has(pack.file)) return;
    await fs.writeFile(path.join(seriesDir, pack.file), pack.data);
    writtenFiles.push(pack.file);
    packSizes.set(pack.file, pack.bytes);
  }
  let grayscaleCount = 0;
  let seriesCoverBuffer = null;
  let extraAssetBytes = 0;

  // In fresh mode, use root cover.* if present.
  if (!incremental && scan.coverFilePath) {
    const rawCover = await fs.readFile(scan.coverFilePath);
    seriesCoverBuffer = await generateCoverThumbnail(rawCover);
  }

  const orphanCovers = [];
  for (const unit of baseUnits) {
    if (!removed.has(unit.slug) || !unit.cover) continue;
    if (!/^(covers\/)?[\w.-]+\.webp$/.test(unit.cover) || unit.cover === baseManifest.cover)
      throw new Error("Invalid unit cover");
    extraAssetBytes -= unit.coverBytes ?? (await fs.stat(path.join(baseDir, unit.cover))).size;
    orphanCovers.push(unit.cover);
  }
  let runningStartPage = baseManifest?.pages.length ?? 0;

  for (const unit of unitsToEncode) {
    const loaded = await readUnitArchive(unit.sourcePath);
    if (loaded.images.length === 0) {
      throw new Error(`No supported images found in unit ${unit.sourcePath}`);
    }

    const rawPageBuffers = [];
    for (const img of loaded.images) {
      if (splitDoublePages) {
        const split = await splitDoublePageImage(img.buffer);
        rawPageBuffers.push(...split);
      } else {
        rawPageBuffers.push(img.buffer);
      }
    }

    const encodedRaw = await mapWithConcurrency(rawPageBuffers, concurrency, (buf) =>
      processSourceImage(buf, { maxLongEdge, preset, passthrough }),
    );
    const stabilizedPages = stabilizeUnitCropBoxes(encodedRaw.flat());

    for (const page of stabilizedPages) {
      const pack = builder.add(page, unit.slug, unit.kind);
      if (pack) await writePack(pack);
      const { mime, width, height, isSpread, cropBox } = page;
      newPageEntries.push({ mime, width, height, isSpread, cropBox });
      if (page.isGrayscale) grayscaleCount++;
    }

    const coverSourceBuf =
      preset === "webtoon"
        ? stabilizedPages[0].buffer
        : (loaded.coverBuffer ?? loaded.images[0].buffer);
    const needsCover = unit.kind === "volume" || (!incremental && !seriesCoverBuffer);
    const thumbnail = needsCover ? await generateCoverThumbnail(coverSourceBuf) : null;
    if (!incremental && !seriesCoverBuffer) seriesCoverBuffer = thumbnail;

    let unitCoverRel;
    if (unit.kind === "volume") {
      unitCoverRel = target?.cover ?? `unit-${unit.slug}-cover.webp`;
      if (!/^(covers\/)?[\w.-]+\.webp$/.test(unitCoverRel)) throw new Error("Invalid unit cover");
      if (target?.cover) {
        const previousSize =
          target.coverBytes ??
          (await fs.stat(path.join(baseDir, target.cover)).catch(() => null))?.size;
        extraAssetBytes -= previousSize ?? thumbnail.length;
      }
      await fs.mkdir(path.dirname(path.join(seriesDir, unitCoverRel)), { recursive: true });
      await fs.writeFile(path.join(seriesDir, unitCoverRel), thumbnail);
      writtenFiles.push(unitCoverRel);
      extraAssetBytes += thumbnail.length;
    }

    newUnitEntries.push({
      id: `${effectiveSlug}/${unit.slug}`,
      slug: unit.slug,
      title: unit.title,
      number: unit.number,
      kind: unit.kind,
      sortOrder:
        target?.sortOrder ??
        (continueOrder ? Math.floor(maxOrder) + 1 + newUnitEntries.length : unit.sortOrder),
      startPage: runningStartPage,
      pageCount: stabilizedPages.length,
      ...(unitCoverRel ? { cover: unitCoverRel, coverBytes: thumbnail.length } : {}),
      sourceHash: unit.sourceHash,
    });

    runningStartPage += stabilizedPages.length;
  }
  await writePack(builder.flush());
  for (const [i, location] of builder.pageLocations.entries()) {
    Object.assign(newPageEntries[i], location);
  }

  if (!incremental) {
    if (!seriesCoverBuffer) {
      throw new Error(`Could not produce series cover for ${effectiveSlug}`);
    }
    await fs.writeFile(path.join(seriesDir, "cover.webp"), seriesCoverBuffer);
    writtenFiles.push("cover.webp");
    extraAssetBytes += seriesCoverBuffer.length;
  }

  const ordered = orderUnits(
    [...retained, ...newUnitEntries],
    [...(baseManifest?.pages ?? []), ...newPageEntries],
    packSizes,
  );
  const referenced = new Set(ordered.packs.map((p) => p.file));
  const orphaned = (baseManifest?.packs ?? []).filter((p) => !referenced.has(p.file));
  const packBytes = (packs) => packs.reduce((sum, p) => sum + p.bytes, 0);
  const oldAssetBytes = (baseManifest?.totalBytes ?? 0) - packBytes(baseManifest?.packs ?? []);

  const manifest = {
    version: 1,
    seriesSlug: effectiveSlug,
    title: title ?? baseManifest?.title ?? scan.title,
    author: author ?? baseManifest?.author ?? scan.author,
    description: description ?? baseManifest?.description ?? scan.description,
    originalTitle,
    status,
    tags,
    defaultDirection,
    defaultLayout,
    bangumiId,
    ...ordered,
    cover: "cover.webp",
    pageCount: ordered.pages.length,
    totalBytes: oldAssetBytes + extraAssetBytes + packBytes(ordered.packs),
  };

  if (!incremental || unitsToEncode.length > 0 || removed.size) {
    await fs.writeFile(
      path.join(seriesDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    writtenFiles.push("manifest.json");
    for (const cover of orphanCovers) await fs.rm(path.join(seriesDir, cover), { force: true });
    for (const { file } of orphaned) {
      if (/^pack-[a-f0-9]+\.bin$/.test(file))
        await fs.rm(path.join(seriesDir, file), { force: true });
    }
  }

  return {
    manifest,
    seriesDir,
    writtenFiles,
    addedUnits: newUnitEntries,
    skippedUnits,
    grayscaleCount,
    spreadCount: newPageEntries.filter((p) => p.isSpread).length,
  };
}

export function validateMetadata({ status, defaultDirection, defaultLayout, tags, bangumiId }) {
  if (status != null && !["ongoing", "completed"].includes(status))
    throw new Error("Invalid status");
  if (defaultDirection != null && !["ltr", "rtl"].includes(defaultDirection))
    throw new Error("Invalid direction");
  if (
    defaultLayout != null &&
    !["auto", "single", "double", "vertical", "webtoon"].includes(defaultLayout)
  ) {
    throw new Error("Invalid layout");
  }
  if (tags != null && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) {
    throw new Error("Tags must be an array of strings");
  }
  if (bangumiId != null && !Number.isSafeInteger(bangumiId)) throw new Error("Invalid Bangumi ID");
}

function sqlString(value) {
  return `'${String(value ?? "").replaceAll("'", "''")}'`;
}

function metadataColumns(manifest) {
  return {
    title: manifest.title,
    author: manifest.author,
    description: manifest.description,
    original_title: manifest.originalTitle,
    status: manifest.status,
    tags_json: manifest.tags == null ? null : JSON.stringify(manifest.tags),
    default_direction: manifest.defaultDirection,
    default_layout: manifest.defaultLayout,
    bangumi_id: manifest.bangumiId,
  };
}

export function metadataSql(manifest) {
  const columns = { ...metadataColumns(manifest), updated_at: new Date().toISOString() };
  const fields = Object.entries(columns).map(
    ([key, value]) => key + "=" + (value == null ? "NULL" : sqlString(value)),
  );
  return (
    "UPDATE series SET " +
    fields.join(", ") +
    " WHERE slug=" +
    sqlString(manifest.seriesSlug) +
    " RETURNING slug;"
  );
}

export function unitOrderSql(manifest) {
  return manifest.units.map((u) => {
    const sort = Number(u.sortOrder);
    const start = Number(u.startPage);
    return `UPDATE volumes SET sort_order=${sort}, start_page=${start} WHERE series_slug=${sqlString(manifest.seriesSlug)} AND slug=${sqlString(u.slug)} AND (sort_order!=${sort} OR start_page!=${start});`;
  });
}

export function buildSeriesSql(manifest, options = {}) {
  const now = options.updatedAt ?? new Date().toISOString();
  const assetShard = options.assetShard ?? "a";
  const prefix = `/c/${manifest.seriesSlug}`;
  const manifestPath = `${prefix}/manifest.json`;
  const seriesCoverPath = `${prefix}/${manifest.cover}`;

  const lines = [];
  const series = {
    slug: manifest.seriesSlug,
    ...metadataColumns(manifest),
    cover_path: seriesCoverPath,
    unit_kind: manifest.unitKind,
    manifest_path: manifestPath,
    asset_shard: assetShard,
    unit_count: manifest.units.length,
    page_count: manifest.pageCount,
    total_bytes: manifest.totalBytes,
    updated_at: now,
  };
  const columns = Object.keys(series);
  const values = Object.values(series).map((v) => (v == null ? "NULL" : sqlString(v)));
  const updates = columns.slice(1).map((key) => `${key}=excluded.${key}`);
  lines.push(
    `INSERT INTO series (${columns.join(", ")}) VALUES (${values.join(", ")}) ON CONFLICT(slug) DO UPDATE SET ${updates.join(", ")};`,
  );

  for (const u of manifest.units) {
    const unitPages = manifest.pages.slice(u.startPage, u.startPage + u.pageCount);
    const unitBytes = unitPages.reduce((sum, p) => sum + p.length, 0);
    const unitCoverPath = u.cover ? `${prefix}/${u.cover}` : seriesCoverPath;
    const volNumber = Number(u.number);
    lines.push(
      `INSERT INTO volumes (id, series_slug, slug, title, volume_number, sort_order, start_page, unit_kind, page_count, total_bytes, cover_path, manifest_path, updated_at) VALUES (${sqlString(u.id)}, ${sqlString(manifest.seriesSlug)}, ${sqlString(u.slug)}, ${sqlString(u.title)}, ${volNumber}, ${Number(u.sortOrder)}, ${Number(u.startPage)}, ${sqlString(u.kind ?? manifest.unitKind)}, ${Number(u.pageCount)}, ${Number(unitBytes)}, ${sqlString(unitCoverPath)}, ${sqlString(manifestPath)}, ${sqlString(now)}) ON CONFLICT(id) DO UPDATE SET title=excluded.title, volume_number=excluded.volume_number, sort_order=excluded.sort_order, start_page=excluded.start_page, unit_kind=excluded.unit_kind, page_count=excluded.page_count, total_bytes=excluded.total_bytes, cover_path=excluded.cover_path, manifest_path=excluded.manifest_path, updated_at=excluded.updated_at;`,
    );
  }

  for (const slug of options.removeUnits ?? []) {
    lines.push(
      `DELETE FROM volumes WHERE series_slug=${sqlString(manifest.seriesSlug)} AND slug=${sqlString(slug)};`,
    );
  }
  return lines;
}

export async function writeCatalogAndSeed(manifests, outRoot, seedSqlPath) {
  const now = new Date().toISOString();
  const catalog = {
    version: 1,
    generatedAt: now,
    series: manifests.map((m) => ({
      slug: m.seriesSlug,
      title: m.title,
      author: m.author,
      description: m.description,
      ...seriesMetadata(m),
      unitKind: m.unitKind,
      coverPath: `/c/${m.seriesSlug}/${m.cover}`,
      manifestPath: `/c/${m.seriesSlug}/manifest.json`,
      unitCount: m.units.length,
      pageCount: m.pageCount,
      totalBytes: m.totalBytes,
      units: m.units,
    })),
  };

  await fs.mkdir(outRoot, { recursive: true });
  await fs.writeFile(path.join(outRoot, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);

  const lines = ["-- Auto-generated by MangaRoom series packer"];
  for (const manifest of manifests) {
    lines.push(...buildSeriesSql(manifest, { updatedAt: now }));
  }

  await fs.mkdir(path.dirname(seedSqlPath), { recursive: true });
  await fs.writeFile(seedSqlPath, `${lines.join("\n")}\n`);

  return { catalog, seedSqlPath };
}
