import { readJson } from "./instance.mjs";
import { publish } from "./manga-publish.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { ARCHIVE_EXTENSIONS, isImageFilename, naturalCompare, slugify } from "./archive-reader.mjs";

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

async function inspectSeriesDir(seriesDir) {
  let chapterCount = 0;
  let totalBytes = 0;
  let hasCover = false;

  const entries = await fs.readdir(seriesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    const fullPath = path.join(seriesDir, entry.name);

    if (entry.isFile()) {
      const st = await fs.stat(fullPath);
      totalBytes += st.size;
      if (/^cover\.(webp|jpg|jpeg|png|avif)$/i.test(entry.name)) {
        hasCover = true;
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (ARCHIVE_EXTENSIONS.has(ext)) {
        chapterCount += 1;
      }
    } else if (entry.isDirectory()) {
      const subEntries = await fs.readdir(fullPath, { withFileTypes: true });
      let dirHasImages = false;
      for (const sub of subEntries) {
        if (sub.name.startsWith(".") || !sub.isFile()) continue;
        const st = await fs.stat(path.join(fullPath, sub.name));
        totalBytes += st.size;
        if (isImageFilename(sub.name)) {
          dirHasImages = true;
        }
      }
      if (dirHasImages) {
        chapterCount += 1;
      }
    }
  }

  return { chapterCount, totalBytes, hasCover };
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function isDirEntry(parentDir, entry) {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return (await fs.stat(path.join(parentDir, entry.name))).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Scans `<downloadsRoot>/<Source>/<Series>/` directories and cross-checks
 * against `assets-manifest/c%2F<slug>.json` to detect already-published series.
 */
export async function discoverSuwayomiSeries(downloadsRoot, options = {}) {
  const root = path.resolve(downloadsRoot);
  const ledgerDir = path.resolve(options.ledgerDir ?? "assets-manifest");

  let sourceEntries;
  try {
    sourceEntries = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const discovered = [];
  for (const sourceEntry of sourceEntries) {
    if (sourceEntry.name.startsWith(".") || !(await isDirEntry(root, sourceEntry))) continue;
    const sourceDir = path.join(root, sourceEntry.name);
    const seriesEntries = await fs.readdir(sourceDir, { withFileTypes: true });

    for (const seriesEntry of seriesEntries) {
      if (seriesEntry.name.startsWith(".") || !(await isDirEntry(sourceDir, seriesEntry))) continue;
      const seriesPath = path.join(sourceDir, seriesEntry.name);
      const { chapterCount, totalBytes, hasCover } = await inspectSeriesDir(seriesPath);
      if (chapterCount === 0) continue;

      const slug = slugify(seriesEntry.name, "series");
      const ledgerFile = path.join(ledgerDir, `c%2F${slug}.json`);
      const published = await pathExists(ledgerFile);

      discovered.push({
        index: 0,
        source: sourceEntry.name,
        series: seriesEntry.name,
        slug,
        path: seriesPath,
        chapters: chapterCount,
        bytes: totalBytes,
        hasCover,
        published,
        ledgerFile,
      });
    }
  }

  discovered.sort((a, b) => {
    const bySeries = naturalCompare(a.series, b.series);
    return bySeries !== 0 ? bySeries : naturalCompare(a.source, b.source);
  });

  return discovered.map((item, idx) => ({ ...item, index: idx + 1 }));
}

/**
 * Resolves a target query (1-based `#index` / `index`, exact title/slug, or case-insensitive substring).
 */
export function resolveSuwayomiTarget(entries, query) {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) {
    throw new Error("Missing series name or #index");
  }

  const indexMatch = /^#?(\d+)$/.exec(trimmed);
  if (indexMatch) {
    const idx = Number.parseInt(indexMatch[1], 10);
    const found = entries.find((e) => e.index === idx);
    if (!found) {
      throw new Error(
        `Series index #${idx} out of range (found ${entries.length} downloaded series).`,
      );
    }
    return found;
  }

  const qLower = trimmed.toLowerCase();
  const exact = entries.filter(
    (e) =>
      e.series.toLowerCase() === qLower ||
      e.slug.toLowerCase() === qLower ||
      `${e.source}/${e.series}`.toLowerCase() === qLower,
  );
  if (exact.length === 1) return exact[0];

  const partial = entries.filter(
    (e) =>
      e.series.toLowerCase().includes(qLower) ||
      e.slug.toLowerCase().includes(qLower) ||
      `${e.source}/${e.series}`.toLowerCase().includes(qLower),
  );

  if (partial.length === 1) return partial[0];
  if (partial.length === 0) {
    throw new Error(
      `No downloaded Suwayomi series matched "${trimmed}". Run "mangaroom from-suwayomi" to list available series.`,
    );
  }

  const candidates = partial.map((e) => `  #${e.index}  ${e.series} (${e.source})`).join("\n");
  throw new Error(
    `Ambiguous match for "${trimmed}". Specify an exact name or #index:\n${candidates}`,
  );
}

export function formatSeriesTable(entries) {
  const rows = entries.map((e) => ({
    num: String(e.index),
    series: e.series,
    source: e.source,
    chapters: String(e.chapters),
    size: formatBytes(e.bytes),
    status: e.published ? "published" : "new",
  }));

  const cols = [
    { key: "num", header: "#", align: "right" },
    { key: "series", header: "Series", align: "left" },
    { key: "source", header: "Source", align: "left" },
    { key: "chapters", header: "Chapters", align: "right" },
    { key: "size", header: "Size", align: "right" },
    { key: "status", header: "Status", align: "left" },
  ];

  const widths = Object.fromEntries(
    cols.map((c) => [c.key, Math.max(c.header.length, ...rows.map((r) => r[c.key].length))]),
  );

  const fmt = (row) =>
    cols
      .map((c) =>
        c.align === "right" ? row[c.key].padStart(widths[c.key]) : row[c.key].padEnd(widths[c.key]),
      )
      .join("  ");

  const headerLine = fmt(Object.fromEntries(cols.map((c) => [c.key, c.header])));
  const sepLine = cols.map((c) => "-".repeat(widths[c.key])).join("  ");
  return [headerLine, sepLine, ...rows.map(fmt)].join("\n");
}

async function enrichment(url, title) {
  try {
    const response = await fetch(new URL("/api/graphql", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(3000),
      body: JSON.stringify({
        query:
          "query ByTitle($title: String!) { mangas(condition: {title: $title}) { nodes { title author description status genre } } }",
        variables: { title },
      }),
    });
    if (!response.ok) return {};
    const { data } = await response.json();
    const match = data?.mangas?.nodes?.find((m) => m.title === title);
    if (!match) return {};
    return {
      author: match.author || undefined,
      description: match.description || undefined,
      status: { COMPLETED: "completed", ONGOING: "ongoing" }[match.status],
      tags: match.genre?.join(","),
    };
  } catch {
    return {};
  }
}

export async function fromSuwayomi(target, flags) {
  const config = await readJson("instance.json", {});
  let downloads = flags.downloads ?? config.suwayomiDownloads;
  if (!downloads) throw new Error("Set suwayomiDownloads in instance.json or pass --downloads");
  if (await pathExists(path.join(downloads, "mangas"))) downloads = path.join(downloads, "mangas");
  const entries = await discoverSuwayomiSeries(downloads, {
    ledgerDir: flags.ledger ?? (await readJson("cfbox.json", {})).ledger,
  });
  if (!target || flags.list) {
    console.log(entries.length ? formatSeriesTable(entries) : "No downloads found in " + downloads);
    return;
  }
  const entry = resolveSuwayomiTarget(entries, target);
  const meta = await enrichment(config.suwayomiUrl ?? "http://127.0.0.1:4567", entry.series);
  return publish(entry.path, { "unit-kind": "chapter", ...meta, ...flags });
}
