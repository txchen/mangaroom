import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";

const execFileAsync = promisify(execFile);

export const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".tiff",
  ".tif",
  ".bmp",
]);

export const ARCHIVE_EXTENSIONS = new Set([".cbz", ".zip", ".epub", ".cbr", ".rar", ".7z"]);

const naturalCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

export function naturalCompare(a, b) {
  const cmp = naturalCollator.compare(a, b);
  if (cmp !== 0) return cmp;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isImageFilename(entryName) {
  const normalized = entryName.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some((seg) => seg === "__MACOSX" || seg.startsWith("."))) {
    return false;
  }
  const ext = path.extname(segments[segments.length - 1]).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function sortPageNames(names) {
  return [...names].filter(isImageFilename).sort(naturalCompare);
}

export function slugify(input, fallback = "item") {
  const ascii = String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || fallback;
}

function decodeXmlEntities(text) {
  return String(text ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function extractXmlTag(xml, tagName) {
  const re = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`,
    "i",
  );
  const m = re.exec(xml);
  if (!m) return undefined;
  const val = decodeXmlEntities(m[1]).trim();
  return val.length > 0 ? val : undefined;
}

/**
 * Lightweight zero-dependency ComicInfo.xml parser for Suwayomi / Mihon / ComicRack archives.
 */
export function parseComicInfoXml(xmlText) {
  if (!xmlText || typeof xmlText !== "string") return null;
  const series = extractXmlTag(xmlText, "Series");
  const writer = extractXmlTag(xmlText, "Writer");
  const penciller = extractXmlTag(xmlText, "Penciller");
  const summary = extractXmlTag(xmlText, "Summary");
  const tags = extractXmlTag(xmlText, "Genre")
    ?.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const title = extractXmlTag(xmlText, "Title");
  const numberStr = extractXmlTag(xmlText, "Number");
  const volumeStr = extractXmlTag(xmlText, "Volume");

  const number = numberStr !== undefined ? Number.parseFloat(numberStr) : undefined;
  const volume = volumeStr !== undefined ? Number.parseFloat(volumeStr) : undefined;

  if (
    !series &&
    !writer &&
    !penciller &&
    !summary &&
    !tags &&
    !title &&
    numberStr === undefined &&
    volumeStr === undefined
  ) {
    return null;
  }

  return {
    series,
    author: writer ?? penciller,
    writer,
    penciller,
    summary,
    tags,
    title,
    number: Number.isFinite(number) ? number : undefined,
    volume: Number.isFinite(volume) ? volume : undefined,
  };
}

function parseXmlAttributes(tagSource) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagSource)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function normalizeZipPath(zipPath) {
  return path.posix.normalize(zipPath.replaceAll("\\", "/")).replace(/^\/+/, "");
}

function resolveZipRelativePath(baseFile, href) {
  const cleanHref = href.split("#")[0].split("?")[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // Keep raw href if malformed percent-encoding.
  }
  const baseDir = path.posix.dirname(baseFile);
  const joined = baseDir === "." ? decoded : path.posix.join(baseDir, decoded);
  return normalizeZipPath(joined);
}

/**
 * Parses an EPUB archive's `META-INF/container.xml` -> `content.opf` `<manifest>` + `<spine>`
 * -> XHTML `<img src>` / `<image href>` in exact reading order.
 */
export function parseEpubSpineImages(zipEntries) {
  // Build case-insensitive & normalized path lookup for zip entries.
  const entryMap = new Map();
  const lowerMap = new Map();
  for (const [rawKey, bytes] of Object.entries(zipEntries)) {
    const key = normalizeZipPath(rawKey);
    entryMap.set(key, bytes);
    lowerMap.set(key.toLowerCase(), key);
  }

  const getBytes = (relPath) => {
    const norm = normalizeZipPath(relPath);
    if (entryMap.has(norm)) return { key: norm, bytes: entryMap.get(norm) };
    const matchedKey = lowerMap.get(norm.toLowerCase());
    if (matchedKey) return { key: matchedKey, bytes: entryMap.get(matchedKey) };
    return null;
  };

  const decoder = new TextDecoder("utf-8");

  // 1. Find OPF path via META-INF/container.xml (fallback to any *.opf).
  let opfPath = null;
  const container = getBytes("META-INF/container.xml");
  if (container) {
    const containerXml = decoder.decode(container.bytes);
    const rootfileMatch = /<rootfile\b([^>]*)\/?>/i.exec(containerXml);
    if (rootfileMatch) {
      const attrs = parseXmlAttributes(rootfileMatch[1]);
      if (attrs["full-path"]) {
        opfPath = normalizeZipPath(attrs["full-path"]);
      }
    }
  }
  if (!opfPath) {
    opfPath = [...entryMap.keys()].find((k) => k.toLowerCase().endsWith(".opf")) ?? null;
  }
  if (!opfPath) {
    throw new Error("Invalid EPUB: could not locate content.opf via META-INF/container.xml");
  }

  const opfEntry = getBytes(opfPath);
  if (!opfEntry) {
    throw new Error(`Invalid EPUB: OPF file missing (${opfPath})`);
  }
  const opfXml = decoder.decode(opfEntry.bytes);

  const metadata = {
    title: extractXmlTag(opfXml, "title"),
    author: extractXmlTag(opfXml, "creator"),
    description: extractXmlTag(opfXml, "description"),
  };

  // 2. Parse <manifest> items.
  const manifestItems = new Map();
  let coverItemId = null;

  const metaCoverRe = /<meta\b([^>]*)\/?>/gi;
  let metaMatch;
  while ((metaMatch = metaCoverRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(metaMatch[1]);
    if (attrs.name?.toLowerCase() === "cover" && attrs.content) {
      coverItemId = attrs.content;
    }
  }

  const itemRe = /<item\b([^>]*)\/?>/gi;
  let itemMatch;
  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(itemMatch[1]);
    if (!attrs.id || !attrs.href) continue;
    const resolvedPath = resolveZipRelativePath(opfEntry.key, attrs.href);
    const item = {
      id: attrs.id,
      href: attrs.href,
      path: resolvedPath,
      mediaType: (attrs["media-type"] ?? "").toLowerCase(),
      properties: (attrs.properties ?? "").toLowerCase(),
    };
    manifestItems.set(attrs.id, item);
    if (item.properties.split(/\s+/).includes("cover-image")) {
      coverItemId = attrs.id;
    }
  }

  // 3. Walk <spine> <itemref idref="..."> in exact order.
  const orderedImageKeys = [];
  const seenImages = new Set();

  const pushImageKey = (imgPath) => {
    const found = getBytes(imgPath);
    if (!found || !isImageFilename(found.key)) return;
    if (seenImages.has(found.key)) return;
    seenImages.add(found.key);
    orderedImageKeys.push(found.key);
  };

  const spineSectionMatch = /<spine\b[^>]*>([\s\S]*?)<\/spine>/i.exec(opfXml);
  const spineSource = spineSectionMatch ? spineSectionMatch[1] : opfXml;
  const itemrefRe = /<itemref\b([^>]*)\/?>/gi;
  let refMatch;
  while ((refMatch = itemrefRe.exec(spineSource)) !== null) {
    const attrs = parseXmlAttributes(refMatch[1]);
    if (!attrs.idref) continue;
    const item = manifestItems.get(attrs.idref);
    if (!item) continue;

    if (item.mediaType.startsWith("image/") || isImageFilename(item.path)) {
      pushImageKey(item.path);
      continue;
    }

    const docEntry = getBytes(item.path);
    if (!docEntry) continue;
    const xhtml = decoder.decode(docEntry.bytes);

    // Match both HTML <img src="..."> and SVG <image href="..." / xlink:href="..."> in document order.
    const imgTagRe = /<(?:[a-zA-Z0-9_-]+:)?(?:img|image)\b([^>]*)\/?>/gi;
    let imgMatch;
    while ((imgMatch = imgTagRe.exec(xhtml)) !== null) {
      const imgAttrs = parseXmlAttributes(imgMatch[1]);
      const rawRef = imgAttrs.src ?? imgAttrs.href ?? imgAttrs["xlink:href"];
      if (!rawRef || rawRef.startsWith("data:")) continue;
      const resolvedImg = resolveZipRelativePath(docEntry.key, rawRef);
      pushImageKey(resolvedImg);
    }
  }

  // Resolve optional cover image buffer.
  let coverBuffer = null;
  if (coverItemId && manifestItems.has(coverItemId)) {
    const coverEntry = getBytes(manifestItems.get(coverItemId).path);
    if (coverEntry && isImageFilename(coverEntry.key)) {
      coverBuffer = Buffer.from(coverEntry.bytes);
    }
  }

  // Fallback: if spine produced zero images (rare non-standard EPUB), fall back to sorted images.
  if (orderedImageKeys.length === 0) {
    for (const key of sortPageNames([...entryMap.keys()])) {
      orderedImageKeys.push(key);
    }
  }

  const images = orderedImageKeys.map((key) => ({
    name: key,
    buffer: Buffer.from(entryMap.get(key)),
  }));

  return {
    images,
    metadata,
    coverBuffer: coverBuffer ?? images[0]?.buffer ?? null,
  };
}

/**
 * Parses natural & fractional volume/chapter numbers from filenames or ComicInfo metadata.
 * Examples: "Vol. 01", "v3", "第12卷", "Ch. 12.5", "Chapter 0", "第03话", "[01]".
 */
export function parseUnitNumber(rawName, comicInfo = null) {
  const baseName = path.basename(String(rawName ?? "")).replace(/\.[a-z][a-z0-9]*$/i, "");

  if (comicInfo) {
    if (comicInfo.number !== undefined && Number.isFinite(comicInfo.number)) {
      return {
        number: comicInfo.number,
        sortOrder: comicInfo.number,
        detectedKind:
          comicInfo.volume !== undefined && comicInfo.number === undefined ? "volume" : "chapter",
      };
    }
    if (comicInfo.volume !== undefined && Number.isFinite(comicInfo.volume)) {
      return {
        number: comicInfo.volume,
        sortOrder: comicInfo.volume,
        detectedKind: "volume",
      };
    }
  }

  const chapterPatterns = [
    /(?:^|[\s._\-([【])(?:ch(?:apter)?\.?\s*|c\.?\s*)(\d+(?:\.\d+)?)(?=$|[\s._\-)\]}】])/i,
    /第\s*(\d+(?:\.\d+)?)\s*[话話回章]/,
  ];
  for (const re of chapterPatterns) {
    const m = re.exec(baseName);
    if (m) {
      const n = Number.parseFloat(m[1]);
      return { number: n, sortOrder: n, detectedKind: "chapter" };
    }
  }

  const volumePatterns = [
    /(?:^|[\s._\-([【])(?:vol(?:ume)?\.?\s*|v\.?\s*)(\d+(?:\.\d+)?)(?=$|[\s._\-)\]}】])/i,
    /第\s*(\d+(?:\.\d+)?)\s*[卷巻冊册]/,
  ];
  for (const re of volumePatterns) {
    const m = re.exec(baseName);
    if (m) {
      const n = Number.parseFloat(m[1]);
      return { number: n, sortOrder: n, detectedKind: "volume" };
    }
  }

  const bracketMatch = /[[(【]\s*(\d+(?:\.\d+)?)\s*[\])】]/.exec(baseName);
  if (bracketMatch) {
    const n = Number.parseFloat(bracketMatch[1]);
    return { number: n, sortOrder: n, detectedKind: null };
  }

  const genericMatch = /(?:^|[\s._\-#])(\d+(?:\.\d+)?)(?=$|[\s._-])/.exec(baseName);
  if (genericMatch) {
    const n = Number.parseFloat(genericMatch[1]);
    return { number: n, sortOrder: n, detectedKind: null };
  }

  return { number: 1, sortOrder: 1, detectedKind: null };
}

export function seriesUnitKind(units) {
  if (!units.length) throw new Error("Expected at least one unit");
  const kind = units[0].kind;
  return units.every((unit) => unit.kind === kind) ? kind : "mixed";
}

export function formatUnitSlug(unitKind, number, fallbackName) {
  if (Number.isFinite(number)) {
    const prefix = unitKind === "chapter" ? "ch" : "vol";
    const intPart = Math.trunc(number);
    const fracStr = String(number).includes(".") ? String(number).split(".")[1] : "";
    const paddedInt = String(Math.abs(intPart)).padStart(2, "0");
    return fracStr ? `${prefix}-${paddedInt}-${fracStr}` : `${prefix}-${paddedInt}`;
  }
  return slugify(fallbackName, unitKind === "chapter" ? "ch-01" : "vol-01");
}

function formatNumberLabel(number) {
  return Number.isInteger(number) ? String(number) : String(number);
}

export function buildUnitTitle(unitKind, number, rawName, comicInfo = null) {
  const prefix = unitKind === "chapter" ? "Ch." : "Vol.";
  const numStr = formatNumberLabel(number);

  if (comicInfo?.title) {
    const t = comicInfo.title.trim();
    if (/^(?:vol(?:ume)?\.?|ch(?:apter)?\.?|第\s*\d+)/i.test(t)) {
      return t;
    }
    return `${prefix} ${numStr} — ${t}`;
  }

  const baseName = path.basename(rawName, path.extname(rawName)).trim();
  const dashSplit = /\s+[-—–:]\s+(.+)$/.exec(baseName);
  if (dashSplit && dashSplit[1].trim().length > 0) {
    return `${prefix} ${numStr} — ${dashSplit[1].trim()}`;
  }

  return `${prefix} ${numStr}`;
}

async function listFilesRecursive(dirPath, rootDir = dirPath) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(full, rootDir)));
    } else if (entry.isFile()) {
      results.push({
        fullPath: full,
        relPath: path.relative(rootDir, full).replaceAll("\\", "/"),
      });
    }
  }
  return results;
}

async function commandExists(cmd) {
  try {
    await execFileAsync("which", [cmd]);
    return true;
  } catch {
    return false;
  }
}

async function extractExternalArchive(archivePath, targetDir) {
  const ext = path.extname(archivePath).toLowerCase();
  if (await commandExists("7z")) {
    await execFileAsync("7z", ["x", "-y", `-o${targetDir}`, archivePath], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return;
  }
  if ((ext === ".cbr" || ext === ".rar") && (await commandExists("unrar"))) {
    await execFileAsync("unrar", ["x", "-y", "-idq", archivePath, `${targetDir}${path.sep}`], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return;
  }
  if (await commandExists("bsdtar")) {
    await execFileAsync("bsdtar", ["-xf", archivePath, "-C", targetDir], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return;
  }

  throw new Error(
    `Cannot extract ${ext} archive "${archivePath}": install 7z (p7zip), unrar, or bsdtar on PATH.`,
  );
}

async function readDirectoryUnit(dirPath) {
  const files = await listFilesRecursive(dirPath);
  const comicInfoFile = files.find(
    (f) => path.basename(f.relPath).toLowerCase() === "comicinfo.xml",
  );
  let comicInfo = null;
  if (comicInfoFile) {
    const xml = await fs.readFile(comicInfoFile.fullPath, "utf8");
    comicInfo = parseComicInfoXml(xml);
  }

  const imageFiles = files
    .filter((f) => isImageFilename(f.relPath))
    .sort((a, b) => naturalCompare(a.relPath, b.relPath));

  const images = [];
  for (const file of imageFiles) {
    images.push({
      name: file.relPath,
      buffer: await fs.readFile(file.fullPath),
    });
  }

  return {
    images,
    comicInfo,
    epubMetadata: null,
    coverBuffer: images[0]?.buffer ?? null,
  };
}

/**
 * Reads all page images and embedded metadata (`ComicInfo.xml` or EPUB OPF) from a single
 * unit source (directory, `.cbz`, `.zip`, `.epub`, `.cbr`, `.rar`, `.7z`).
 */
export async function readUnitArchive(unitPath) {
  const stat = await fs.stat(unitPath);
  if (stat.isDirectory()) {
    return readDirectoryUnit(unitPath);
  }

  const ext = path.extname(unitPath).toLowerCase();
  if (ext === ".cbz" || ext === ".zip") {
    const zipBytes = await fs.readFile(unitPath);
    const extracted = unzipSync(new Uint8Array(zipBytes));

    const comicKey = Object.keys(extracted).find(
      (k) => path.posix.basename(k.replaceAll("\\", "/")).toLowerCase() === "comicinfo.xml",
    );
    const comicInfo = comicKey
      ? parseComicInfoXml(new TextDecoder("utf-8").decode(extracted[comicKey]))
      : null;

    const sortedNames = sortPageNames(Object.keys(extracted));
    const images = sortedNames.map((name) => ({
      name,
      buffer: Buffer.from(extracted[name]),
    }));

    return {
      images,
      comicInfo,
      epubMetadata: null,
      coverBuffer: images[0]?.buffer ?? null,
    };
  }

  if (ext === ".epub") {
    const zipBytes = await fs.readFile(unitPath);
    const extracted = unzipSync(new Uint8Array(zipBytes));
    const epub = parseEpubSpineImages(extracted);
    return {
      images: epub.images,
      comicInfo: null,
      epubMetadata: epub.metadata,
      coverBuffer: epub.coverBuffer,
    };
  }

  if (ext === ".cbr" || ext === ".rar" || ext === ".7z") {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mangaroom-extract-"));
    try {
      await extractExternalArchive(unitPath, tmpDir);
      return await readDirectoryUnit(tmpDir);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  throw new Error(
    `Unsupported unit format "${ext}" for ${unitPath} (supported: directory, .cbz, .zip, .epub, .cbr, .rar, .7z)`,
  );
}

/**
 * Lightweight scan of a unit (count pages, read ComicInfo/EPUB metadata, compute sourceHash)
 * without keeping decoded image buffers around for `--dry-run`.
 */
export async function computeSourceHash(unitPath) {
  const stat = await fs.stat(unitPath);
  const hash = crypto.createHash("sha256");
  if (stat.isFile()) {
    const bytes = await fs.readFile(unitPath);
    hash.update(bytes);
    return hash.digest("hex").slice(0, 16);
  }
  const files = (await listFilesRecursive(unitPath)).sort((a, b) =>
    naturalCompare(a.relPath, b.relPath),
  );
  for (const f of files) {
    const bytes = await fs.readFile(f.fullPath);
    hash.update(`${f.relPath}:${bytes.length}\n`);
    hash.update(bytes);
  }
  return hash.digest("hex").slice(0, 16);
}

export async function inspectUnitQuick(unitPath) {
  const sourceHash = await computeSourceHash(unitPath);
  const stat = await fs.stat(unitPath);
  if (stat.isDirectory()) {
    const files = await listFilesRecursive(unitPath);
    const comicFile = files.find((f) => path.basename(f.relPath).toLowerCase() === "comicinfo.xml");
    const comicInfo = comicFile
      ? parseComicInfoXml(await fs.readFile(comicFile.fullPath, "utf8"))
      : null;
    const imageFiles = files.filter((f) => isImageFilename(f.relPath));
    return { pageCount: imageFiles.length, comicInfo, epubMetadata: null, sourceHash };
  }

  const ext = path.extname(unitPath).toLowerCase();
  if (ext === ".cbz" || ext === ".zip") {
    const zipBytes = await fs.readFile(unitPath);
    const extracted = unzipSync(new Uint8Array(zipBytes));
    const comicKey = Object.keys(extracted).find(
      (k) => path.posix.basename(k.replaceAll("\\", "/")).toLowerCase() === "comicinfo.xml",
    );
    const comicInfo = comicKey
      ? parseComicInfoXml(new TextDecoder("utf-8").decode(extracted[comicKey]))
      : null;
    const imageNames = sortPageNames(Object.keys(extracted));
    return { pageCount: imageNames.length, comicInfo, epubMetadata: null, sourceHash };
  }

  if (ext === ".epub") {
    const zipBytes = await fs.readFile(unitPath);
    const extracted = unzipSync(new Uint8Array(zipBytes));
    const epub = parseEpubSpineImages(extracted);
    return {
      pageCount: epub.images.length,
      comicInfo: null,
      epubMetadata: epub.metadata,
      sourceHash,
    };
  }

  // For .cbr/.rar/.7z, extract to inspect accurately.
  const loaded = await readUnitArchive(unitPath);
  return {
    pageCount: loaded.images.length,
    comicInfo: loaded.comicInfo,
    epubMetadata: loaded.epubMetadata,
    sourceHash,
  };
}

/**
 * Auto-detects a series source (Suwayomi chapter folder, Tankobon archive folder,
 * single archive, or flat image folder), returning ordered units and resolved series metadata.
 */
export async function scanSeriesSource(inputPath, options = {}) {
  const resolvedInput = path.resolve(inputPath);
  const stat = await fs.stat(resolvedInput);

  let coverFilePath = null;
  let rootComicInfo = null;
  const rawUnits = [];

  if (stat.isFile()) {
    const ext = path.extname(resolvedInput).toLowerCase();
    if (!ARCHIVE_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported input archive: ${resolvedInput}`);
    }
    rawUnits.push({
      path: resolvedInput,
      name: path.basename(resolvedInput),
    });
  } else if (stat.isDirectory()) {
    const entries = await fs.readdir(resolvedInput, { withFileTypes: true });

    // Check for root cover.* and root ComicInfo.xml (Suwayomi / Mihon style).
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const lower = entry.name.toLowerCase();
      if (lower === "comicinfo.xml") {
        rootComicInfo = parseComicInfoXml(
          await fs.readFile(path.join(resolvedInput, entry.name), "utf8"),
        );
      } else if (!coverFilePath && /^cover\.(webp|jpg|jpeg|png|avif)$/i.test(entry.name)) {
        coverFilePath = path.join(resolvedInput, entry.name);
      }
    }

    const archiveEntries = [];
    const subDirEntries = [];
    const directImageEntries = [];

    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
      const fullPath = path.join(resolvedInput, entry.name);
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ARCHIVE_EXTENSIONS.has(ext)) {
          archiveEntries.push({ path: fullPath, name: entry.name });
        } else if (isImageFilename(entry.name) && !/^cover\./i.test(entry.name)) {
          directImageEntries.push({ path: fullPath, name: entry.name });
        }
      } else if (entry.isDirectory()) {
        // Confirm subdirectory has images or nested archives.
        const subFiles = await listFilesRecursive(fullPath);
        if (subFiles.some((f) => isImageFilename(f.relPath))) {
          subDirEntries.push({ path: fullPath, name: entry.name });
        }
      }
    }

    if (archiveEntries.length > 0 || subDirEntries.length > 0) {
      rawUnits.push(...archiveEntries, ...subDirEntries);
    } else if (directImageEntries.length > 0) {
      rawUnits.push({ path: resolvedInput, name: path.basename(resolvedInput) });
    } else {
      throw new Error(`No archives or image directories found in ${resolvedInput}`);
    }
  } else {
    throw new Error(`Input path is neither a file nor directory: ${resolvedInput}`);
  }

  // Inspect each unit for metadata, page count, and sourceHash.
  const inspected = [];
  for (const item of rawUnits) {
    const info = await inspectUnitQuick(item.path);
    const parsedNum = parseUnitNumber(item.name, info.comicInfo);
    inspected.push({
      ...item,
      ...info,
      number: parsedNum.number,
      sortOrder: parsedNum.sortOrder,
      detectedKind: parsedNum.detectedKind,
    });
  }

  if (options.unitKind != null && !["volume", "chapter"].includes(options.unitKind))
    throw new Error("Invalid unit kind");
  const fallback = inspected.some((u) => u.detectedKind === "chapter") ? "chapter" : "volume";
  for (const u of inspected) u.kind = options.unitKind ?? u.detectedKind ?? fallback;
  const unitKind = seriesUnitKind(inspected);
  inspected.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "volume" ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return naturalCompare(a.name, b.name);
  });

  // Resolve series-level metadata (CLI flags > root ComicInfo > first unit ComicInfo > EPUB OPF > folder name).
  const firstComic = rootComicInfo ?? inspected.find((u) => u.comicInfo)?.comicInfo ?? null;
  const firstEpub = inspected.find((u) => u.epubMetadata)?.epubMetadata ?? null;
  const fallbackTitle = stat.isFile()
    ? path.basename(resolvedInput, path.extname(resolvedInput))
    : path.basename(resolvedInput);

  const title = (options.title ?? firstComic?.series ?? firstEpub?.title ?? fallbackTitle).trim();
  const seriesSlug = slugify(options.slug ?? title, "series");
  const author = (options.author ?? firstComic?.author ?? firstEpub?.author ?? "").trim();
  const description = (
    options.description ??
    firstComic?.summary ??
    firstEpub?.description ??
    ""
  ).trim();

  // Assign unique slugs & clean display titles.
  const usedSlugs = new Set();
  const units = inspected.map((u, idx) => {
    const baseSlug = formatUnitSlug(u.kind, u.number, u.name);
    let slug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(slug);

    return {
      index: idx,
      id: `${seriesSlug}/${slug}`,
      slug,
      kind: u.kind,
      title: buildUnitTitle(u.kind, u.number, u.name, u.comicInfo),
      number: u.number,
      sortOrder: unitKind === "mixed" ? idx + 1 : u.sortOrder,
      pageCount: u.pageCount,
      sourcePath: u.path,
      sourceName: u.name,
      sourceHash: u.sourceHash,
      comicInfo: u.comicInfo,
    };
  });

  return {
    seriesSlug,
    title,
    author,
    description,
    tags: firstComic?.tags,
    unitKind,
    coverFilePath,
    units,
    totalSourcePages: units.reduce((sum, u) => sum + u.pageCount, 0),
  };
}
