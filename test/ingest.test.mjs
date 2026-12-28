import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import sharp from "sharp";
import {
  parseComicInfoXml,
  parseEpubSpineImages,
  parseUnitNumber,
  scanSeriesSource,
} from "../cli/lib/archive-reader.mjs";
import {
  buildSeriesPacks,
  DEFAULT_MAX_PACK_BYTES,
  ingestSeries,
  processPageImage,
  sortPageNames,
  stabilizeUnitCropBoxes,
} from "../cli/lib/ingest-lib.mjs";
import {
  discoverSuwayomiSeries,
  formatSeriesTable,
  resolveSuwayomiTarget,
} from "../cli/lib/manga-from-suwayomi.mjs";

void test("natural page sort orders numbers naturally and filters non-images/dotfiles", () => {
  const input = [
    "__MACOSX/._page1.png",
    ".DS_Store",
    "notes.txt",
    "page10.png",
    "page2.png",
    "page1.png",
    "page11.jpg",
    "page3.webp",
  ];
  assert.deepEqual(sortPageNames(input), [
    "page1.png",
    "page2.png",
    "page3.webp",
    "page10.png",
    "page11.jpg",
  ]);
});

void test("parseComicInfoXml extracts Suwayomi/Mihon series and chapter metadata", () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
  <ComicInfo>
    <Series>Akane &amp; Signal</Series>
    <Writer>Renji Takahashi</Writer>
    <Summary>Twilight &lt;FM&gt; broadcast mystery.</Summary>
    <Title>Midnight Extra</Title>
    <Number>12.5</Number>
  </ComicInfo>`;
  const parsed = parseComicInfoXml(xml);
  assert.equal(parsed?.series, "Akane & Signal");
  assert.equal(parsed?.author, "Renji Takahashi");
  assert.equal(parsed?.summary, "Twilight <FM> broadcast mystery.");
  assert.equal(parsed?.title, "Midnight Extra");
  assert.equal(parsed?.number, 12.5);
});

void test("parseUnitNumber handles Vol, Ch, fractional, CJK, and bracketed numbering", () => {
  assert.equal(parseUnitNumber("Vol. 01 - Night Train.cbz").sortOrder, 1);
  assert.equal(parseUnitNumber("Vol. 01 - Night Train.cbz").detectedKind, "volume");
  assert.equal(parseUnitNumber("Series v3.cbz").sortOrder, 3);
  assert.equal(parseUnitNumber("第12卷.cbz").sortOrder, 12);
  assert.equal(parseUnitNumber("第12卷.cbz").detectedKind, "volume");
  assert.equal(parseUnitNumber("Ch. 12.5 - Bonus.cbz").sortOrder, 12.5);
  assert.equal(parseUnitNumber("Ch. 12.5 - Bonus.cbz").detectedKind, "chapter");
  assert.equal(parseUnitNumber("Chapter 0 Prologue.cbz").sortOrder, 0);
  assert.equal(parseUnitNumber("第03话.cbz").sortOrder, 3);
  assert.equal(parseUnitNumber("第03话.cbz").detectedKind, "chapter");
  assert.equal(parseUnitNumber("Manga [04].cbz").sortOrder, 4);

  const sorted = ["Ch. 3.cbz", "Ch. 1.cbz", "Ch. 2.5 - Extra.cbz", "Ch. 2.cbz"].sort(
    (a, b) => parseUnitNumber(a).sortOrder - parseUnitNumber(b).sortOrder,
  );
  assert.deepEqual(sorted, ["Ch. 1.cbz", "Ch. 2.cbz", "Ch. 2.5 - Extra.cbz", "Ch. 3.cbz"]);
});

void test("parseEpubSpineImages reads META-INF/container.xml -> content.opf spine in exact reading order", () => {
  const enc = (s) => new TextEncoder().encode(s);
  const imgZ = enc("IMG_Z_FIRST_IN_SPINE");
  const imgA = enc("IMG_A_SECOND_IN_SPINE");
  const imgM = enc("IMG_M_THIRD_IN_SPINE");

  // Filenames intentionally contradict alphabetical order to prove spine ordering is authoritative.
  const epubEntries = {
    "META-INF/container.xml": enc(`<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`),
    "OEBPS/content.opf": enc(`<?xml version="1.0" encoding="utf-8"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Epub Spine Test</dc:title>
          <dc:creator>Test Mangaka</dc:creator>
        </metadata>
        <manifest>
          <item id="p1" href="text/p_zeta.xhtml" media-type="application/xhtml+xml"/>
          <item id="p2" href="text/p_alpha.xhtml" media-type="application/xhtml+xml"/>
          <item id="p3" href="text/p_mid.xhtml" media-type="application/xhtml+xml"/>
          <item id="i1" href="images/z_cover.webp" media-type="image/webp" properties="cover-image"/>
          <item id="i2" href="images/a_page.jpg" media-type="image/jpeg"/>
          <item id="i3" href="images/m_page.png" media-type="image/png"/>
        </manifest>
        <spine page-progression-direction="rtl">
          <itemref idref="p1"/>
          <itemref idref="p2"/>
          <itemref idref="p3"/>
          <itemref idref="p2"/>
        </spine>
      </package>`),
    "OEBPS/text/p_zeta.xhtml": enc(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/z_cover.webp"/></body></html>`,
    ),
    "OEBPS/text/p_alpha.xhtml": enc(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><svg><image xlink:href="../images/a_page.jpg"/></svg></body></html>`,
    ),
    "OEBPS/text/p_mid.xhtml": enc(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/m_page.png"/></body></html>`,
    ),
    "OEBPS/images/z_cover.webp": imgZ,
    "OEBPS/images/a_page.jpg": imgA,
    "OEBPS/images/m_page.png": imgM,
  };

  const result = parseEpubSpineImages(epubEntries);
  assert.equal(result.metadata.title, "Epub Spine Test");
  assert.equal(result.metadata.author, "Test Mangaka");
  assert.deepEqual(
    result.images.map((i) => i.name),
    [
      "OEBPS/images/z_cover.webp",
      "OEBPS/images/a_page.jpg",
      "OEBPS/images/m_page.png",
      "OEBPS/images/a_page.jpg",
    ],
  );
  assert.deepEqual(result.coverBuffer, Buffer.from(imgZ));
  assert.equal(result.images[0].buffer.toString(), "IMG_Z_FIRST_IN_SPINE");
  assert.equal(result.images[1].buffer.toString(), "IMG_A_SECOND_IN_SPINE");
  assert.equal(result.images[2].buffer.toString(), "IMG_M_THIRD_IN_SPINE");
});

void test("processPageImage detects grayscale vs color, isSpread, cropBox margins, and downscales without upscaling", async () => {
  const monoSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200">
      <rect width="800" height="1200" fill="#ffffff" />
      <rect x="96" y="144" width="608" height="912" fill="#222222" />
    </svg>`;
  const monoInput = await sharp(Buffer.from(monoSvg)).png().toBuffer();
  const mono = await processPageImage(monoInput);

  assert.equal(mono.isGrayscale, true);
  assert.equal(mono.isSpread, false);
  assert.equal(mono.width, 800);
  assert.equal(mono.height, 1200);
  assert.equal(mono.mime, "image/webp");
  assert.ok(
    mono.cropBox.x > 0.08 && mono.cropBox.x < 0.15,
    `unexpected cropBox.x=${mono.cropBox.x}`,
  );
  assert.ok(
    mono.cropBox.y > 0.08 && mono.cropBox.y < 0.15,
    `unexpected cropBox.y=${mono.cropBox.y}`,
  );

  const colorSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2400">
      <rect width="1600" height="2400" fill="#1d4e89" />
      <circle cx="800" cy="1200" r="500" fill="#e63946" />
    </svg>`;
  const colorInput = await sharp(Buffer.from(colorSvg)).png().toBuffer();
  const color = await processPageImage(colorInput);

  assert.equal(color.isGrayscale, false);
  assert.equal(color.isSpread, false);
  assert.equal(color.height, 2000);
  assert.ok(color.width < 2000);
  assert.deepEqual(color.cropBox, { x: 0, y: 0, w: 1, h: 1 });

  const spreadSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="2200" height="1400">
      <rect width="2200" height="1400" fill="#111111" />
    </svg>`;
  const spreadInput = await sharp(Buffer.from(spreadSvg)).png().toBuffer();
  const spread = await processPageImage(spreadInput);

  assert.equal(spread.isSpread, true);
  assert.equal(spread.width, 2000);
});

void test("stabilizeUnitCropBoxes clamps sparse caption pages <= 0.15 and preserves full-bleed spreads", () => {
  const pages = [
    // Full-bleed cover
    { isSpread: false, cropBox: { x: 0, y: 0, w: 1, h: 1 } },
    // Normal interior pages (~0.08 margin)
    { isSpread: false, cropBox: { x: 0.08, y: 0.09, w: 0.84, h: 0.82 } },
    { isSpread: false, cropBox: { x: 0.085, y: 0.085, w: 0.83, h: 0.83 } },
    { isSpread: false, cropBox: { x: 0.075, y: 0.095, w: 0.85, h: 0.81 } },
    // Sparse caption page with huge raw trim (0.30 on each side!)
    { isSpread: false, cropBox: { x: 0.3, y: 0.32, w: 0.4, h: 0.36 } },
    // Wide spread with slight white margin — should remain uncropped full frame
    { isSpread: true, cropBox: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 } },
  ];

  const stabilized = stabilizeUnitCropBoxes(pages);
  // Full-bleed cover and spread untouched.
  assert.deepEqual(stabilized[0].cropBox, { x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(stabilized[5].cropBox, { x: 0, y: 0, w: 1, h: 1 });

  // Sparse caption page clamped smoothly toward median + 0.02 and strictly <= 0.15 per side.
  const sparse = stabilized[4].cropBox;
  assert.ok(sparse.x <= 0.11, `sparse.x=${sparse.x}`);
  assert.ok(sparse.y <= 0.12, `sparse.y=${sparse.y}`);
  assert.ok(1 - (sparse.x + sparse.w) <= 0.15);
  assert.ok(1 - (sparse.y + sparse.h) <= 0.15);

  // Normal pages never clipped deeper than their raw margin.
  assert.ok(stabilized[1].cropBox.x <= 0.08);
  assert.ok(stabilized[3].cropBox.x <= 0.075);
});

void test("buildSeriesPacks uses the same limit from byte zero and round-trips page offsets", () => {
  const pages = [20, 20, 30, 50, 120, 15].map((bytes, i) => ({ buffer: Buffer.alloc(bytes, i) }));
  const { packs, pageLocations } = buildSeriesPacks(pages, { maxPackBytes: 90 });
  assert.deepEqual(
    packs.map((p) => p.bytes),
    [70, 50, 120, 15],
  );

  for (const pack of packs) {
    assert.match(pack.file, /^pack-[0-9a-f]{10}\.bin$/);
  }

  const packByFile = new Map(packs.map((p) => [p.file, p.data]));
  for (let i = 0; i < pages.length; i++) {
    const loc = pageLocations[i];
    const packData = packByFile.get(loc.pack);
    assert.ok(packData, `missing pack ${loc.pack}`);
    const extracted = packData.subarray(loc.offset, loc.offset + loc.length);
    assert.deepEqual(extracted, pages[i].buffer);
  }
});

void test("a mixed batch flushes packs on both sides of every volume", () => {
  const pages = ["chapter", "chapter", "volume", "volume", "chapter", "chapter"].map((kind, i) => ({
    kind,
    unitSlug: String(i),
    buffer: Buffer.from([i]),
  }));
  const { packs } = buildSeriesPacks(pages);
  assert.deepEqual(
    packs.map((p) => [...p.data]),
    [[0, 1], [2], [3], [4, 5]],
  );
});

void test("24 MiB packs split oversized volumes at page boundaries without mixing volumes", () => {
  const mib = 1024 * 1024;
  assert.equal(DEFAULT_MAX_PACK_BYTES, 24 * mib);
  const pages = [12, 12, 1, 2].map((size, i) => ({
    unitSlug: i === 3 ? "vol-02" : "vol-01",
    buffer: Buffer.alloc(size * mib, i),
  }));
  const { packs, pageLocations } = buildSeriesPacks(pages, { unitKind: "volume" });
  assert.deepEqual(
    packs.map((p) => p.bytes / mib),
    [24, 1, 2],
  );
  assert.deepEqual(
    pageLocations.map((p) => p.offset / mib),
    [0, 12, 0, 0],
  );
  assert.throws(() => buildSeriesPacks([{ buffer: Buffer.alloc(24 * mib + 1) }]), /24 MiB/);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mangaroom-ingest-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, "src");
  await fs.mkdir(input);
  return { input, outRoot: path.join(root, "out"), seriesSlug: "demo" };
}

function solid(background, width = 80, height = 120) {
  return sharp({ create: { background, width, height, channels: 3 } });
}

void test("webtoon resizes by width and slices a tall strip in order, even with passthrough", async (t) => {
  const job = await fixture(t);
  const strip = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="5000">
    <rect width="1200" height="2200" fill="red"/>
    <rect y="2200" width="1200" height="2200" fill="lime"/>
    <rect y="4400" width="1200" height="600" fill="blue"/></svg>`);
  await sharp(strip).png().toFile(path.join(job.input, "1.png"));
  const { manifest, seriesDir } = await ingestSeries({
    ...job,
    preset: "webtoon",
    passthrough: true,
  });
  assert.equal(manifest.defaultLayout, "webtoon");
  assert.deepEqual(
    manifest.pages.map((p) => p.height),
    [2000, 2000, 500],
  );
  const pack = await fs.readFile(path.join(seriesDir, manifest.packs[0].file));
  for (const page of manifest.pages) {
    assert.equal(page.width, 1080);
    assert.equal(page.mime, "image/webp");
    const data = pack.subarray(page.offset, page.offset + page.length);
    const rgb = await sharp(data).resize(1, 1).raw().toBuffer();
    assert.ok(rgb[page.index] > 220, `wrong strip order: ${rgb.toString("hex")}`);
  }
});

void test("passthrough keeps full spread dimensions but generates a WebP cover", async (t) => {
  const job = await fixture(t);
  await solid("teal", 2100, 128).png().toFile(path.join(job.input, "1.png"));
  const { manifest, seriesDir } = await ingestSeries({ ...job, passthrough: true });
  const [page] = manifest.pages;
  assert.deepEqual([page.width, page.height, page.isSpread], [2100, 128, true]);
  assert.equal((await sharp(path.join(seriesDir, manifest.cover)).metadata()).format, "webp");
});

void test("split-double-pages uses EXIF orientation and keeps the odd pixel on the RTL right", async (t) => {
  const job = await fixture(t);
  const top = await solid("red", 80, 101).png().toBuffer();
  await solid("blue", 80, 201)
    .composite([{ input: top, left: 0, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toFile(path.join(job.input, "1.jpg"));
  await solid("white", 200, 80)
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toFile(path.join(job.input, "2.jpg"));
  const { manifest, seriesDir } = await ingestSeries({ ...job, splitDoublePages: true });
  assert.deepEqual(
    manifest.pages.map((p) => [p.width, p.height]),
    [
      [101, 80],
      [100, 80],
      [80, 200],
    ],
  );
  const pack = await fs.readFile(path.join(seriesDir, manifest.packs[0].file));
  for (const page of manifest.pages.slice(0, 2)) {
    const data = pack.subarray(page.offset, page.offset + page.length);
    const rgb = await sharp(data).resize(1, 1).raw().toBuffer();
    assert.ok(rgb[page.index === 0 ? 0 : 2] > 220);
  }
});

void test("scan cleans tinted paper and deepens ink without discarding midtones", async () => {
  const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">
    <rect width="100" height="200" fill="#332211"/>
    <rect x="100" width="100" height="200" fill="#888888"/>
    <rect x="200" width="100" height="200" fill="#eadfc8"/></svg>`);
  const scan = await processPageImage(data, { preset: "scan" });
  assert.equal(scan.isGrayscale, true);
  const pixels = await sharp(scan.buffer).raw().toBuffer();
  for (const x of [50, 150, 250]) {
    const [r, g, b] = pixels.subarray(3 * x, 3 * x + 3);
    assert.equal(r, g);
    assert.equal(g, b);
  }
  assert.ok(pixels[150] < 15);
  assert.ok(pixels[450] > 75 && pixels[450] < 195);
  assert.ok(pixels[750] > 240);
});

void test("replace-unit updates only its volume, removes orphans and reindexes later pages", async (t) => {
  const job = await fixture(t);
  const v1 = path.join(job.input, "Vol. 01");
  const second = path.join(job.input, "Vol. 02");
  await fs.mkdir(v1);
  await fs.mkdir(second);
  await solid("red").png().toFile(path.join(v1, "1.png"));
  await solid("blue").png().toFile(path.join(second, "1.png"));
  const { manifest: baseManifest, seriesDir } = await ingestSeries({
    ...job,
    status: "ongoing",
    tags: ["A"],
  });
  const [oldPack, sibling] = baseManifest.packs;
  const siblingPath = path.join(seriesDir, sibling.file);
  const prior = await fs.stat(siblingPath);
  const coverPath = path.join(seriesDir, baseManifest.units[0].cover);
  const oldCover = await fs.readFile(coverPath);
  await solid("lime").png().toFile(path.join(v1, "1.png"));
  await solid("gray").png().toFile(path.join(v1, "2.png"));
  const { manifest, writtenFiles } = await ingestSeries({
    ...job,
    baseManifest,
    replaceUnit: "vol-01",
  });
  assert.equal(manifest.status, "ongoing");
  assert.deepEqual(manifest.tags, ["A"]);
  assert.equal(manifest.packs.length, 2);
  assert.equal(manifest.units[1].startPage, 2);
  assert.deepEqual(manifest.pages[2], { ...baseManifest.pages[1], index: 2 });
  assert.equal(manifest.pageCount, 3);
  assert.deepEqual(manifest.packs[1], sibling);
  assert.equal((await fs.stat(siblingPath)).mtimeMs, prior.mtimeMs);
  assert.ok(!writtenFiles.includes(sibling.file));
  assert.notDeepEqual(await fs.readFile(coverPath), oldCover);
  await assert.rejects(fs.stat(path.join(seriesDir, oldPack.file)), { code: "ENOENT" });
  const assets = [
    manifest.cover,
    ...manifest.units.map((u) => u.cover),
    ...manifest.packs.map((p) => p.file),
  ];
  const sizes = await Promise.all(assets.map((file) => fs.stat(path.join(seriesDir, file))));
  assert.equal(
    manifest.totalBytes,
    sizes.reduce((sum, st) => sum + st.size, 0),
  );
  await assert.rejects(ingestSeries({ ...job, baseManifest, replaceUnit: "vol-99" }), /Unknown/);
});

void test("ingestSeries --append preserves existing packs/units/pages and encodes only new chapters", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mangaroom-append-test-"));
  try {
    const srcDir = path.join(tmpRoot, "src");
    const outRoot = path.join(tmpRoot, "out");
    const overlayRoot = path.join(tmpRoot, "overlay");
    await fs.mkdir(srcDir, { recursive: true });

    const makePng = async (label) =>
      sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#fff"/><rect x="30" y="45" width="240" height="360" fill="#222"/><text x="150" y="225" fill="#fff" font-size="32">${label}</text></svg>`,
        ),
      )
        .png()
        .toBuffer();

    const makeChapterCbz = async (filename, number, pages) => {
      const files = {
        "ComicInfo.xml": new TextEncoder().encode(
          `<ComicInfo><Series>Append Test</Series><Writer>Tester</Writer><Title>Episode ${number}</Title><Number>${number}</Number></ComicInfo>`,
        ),
      };
      for (let i = 0; i < pages.length; i++) {
        files[`00${i + 1}.png`] = new Uint8Array(await makePng(`${number}-${i + 1}`));
      }
      await fs.writeFile(path.join(srcDir, filename), Buffer.from(zipSync(files, { level: 0 })));
    };

    await makeChapterCbz("Ch. 01.cbz", 1, [1, 2]);
    await makeChapterCbz("Ch. 02.cbz", 2, [1, 2]);

    const scan1 = await scanSeriesSource(srcDir);
    assert.equal(scan1.unitKind, "chapter");
    assert.deepEqual(
      scan1.units.map((u) => u.sortOrder),
      [1, 2],
    );

    const res1 = await ingestSeries({
      input: srcDir,
      seriesSlug: "append-test",
      outRoot,
    });
    assert.equal(res1.manifest.version, 1);
    assert.equal(res1.manifest.units.length, 2);
    assert.equal(res1.manifest.pageCount, 4);
    assert.equal(res1.manifest.packs.length, 1);

    const originalPackFile = res1.manifest.packs[0].file;
    const originalPagesSnapshot = structuredClone(res1.manifest.pages);

    // Add Ch. 2.5 and Ch. 3, then run incremental append against res1.manifest.
    await makeChapterCbz("Ch. 02.5.cbz", 2.5, [1, 2]);
    await makeChapterCbz("Ch. 03.cbz", 3, [1]);

    const res2 = await ingestSeries({
      input: srcDir,
      seriesSlug: "append-test",
      outRoot: overlayRoot,
      baseManifest: res1.manifest,
    });

    assert.equal(res2.skippedUnits.length, 2);
    assert.equal(res2.addedUnits.length, 2);
    assert.equal(res2.manifest.units.length, 4);
    assert.deepEqual(
      res2.manifest.units.map((u) => u.sortOrder),
      [1, 2, 2.5, 3],
    );
    assert.equal(res2.manifest.pageCount, 7);
    assert.equal(res2.manifest.packs[0].file, originalPackFile);
    assert.equal(res2.manifest.packs.length, 2);
    assert.deepEqual(res2.manifest.pages.slice(0, 4), originalPagesSnapshot);

    // Overlay directory contains ONLY new pack + updated manifest.json (never re-writes old pack or cover).
    assert.ok(!res2.writtenFiles.includes(originalPackFile));
    assert.ok(!res2.writtenFiles.includes("cover.webp"));
    assert.ok(res2.writtenFiles.includes("manifest.json"));
    assert.ok(res2.writtenFiles.includes(res2.manifest.packs[1].file));

    await makeChapterCbz("Ch. 01.cbz", 1, [1]);
    const replacement = await ingestSeries({
      input: srcDir,
      outRoot,
      baseManifest: res1.manifest,
      replaceUnit: "ch-01",
    });
    assert.equal(replacement.manifest.packs.length, 2);
    assert.equal(replacement.manifest.pages[1].pack, originalPackFile);
    assert.equal(replacement.manifest.units[1].startPage, 1);
    await fs.access(path.join(res1.seriesDir, originalPackFile));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

void test("discoverSuwayomiSeries scans <Source>/<Series>, detects published ledgers, and resolves targets cleanly", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mangaroom-suwayomi-test-"));
  try {
    const downloads = path.join(tmpRoot, "downloads", "mangas");
    const ledgerDir = path.join(tmpRoot, "assets-manifest");

    const akaneDir = path.join(downloads, "MangaDex (EN)", "Akane Signal");
    const yotsubaDir = path.join(downloads, "MangaDex (EN)", "Yotsuba Walk");
    const yotsubaExtraDir = path.join(downloads, "Mirror Source", "Yotsuba Stories");
    const chDir = path.join(yotsubaDir, "Ch. 01");

    await Promise.all([
      fs.mkdir(akaneDir, { recursive: true }),
      fs.mkdir(chDir, { recursive: true }),
      fs.mkdir(yotsubaExtraDir, { recursive: true }),
      fs.mkdir(ledgerDir, { recursive: true }),
    ]);

    await fs.writeFile(path.join(akaneDir, "Ch. 01.cbz"), Buffer.alloc(1200, 1));
    await fs.writeFile(path.join(akaneDir, "Ch. 02.cbz"), Buffer.alloc(1400, 2));
    await fs.writeFile(path.join(chDir, "001.jpg"), Buffer.alloc(800, 3));
    await fs.writeFile(path.join(yotsubaExtraDir, "Ch. 01.cbz"), Buffer.alloc(600, 4));

    // Mark Akane Signal as already published via matching assets-manifest ledger file.
    await fs.writeFile(
      path.join(ledgerDir, "c%2Fakane-signal.json"),
      JSON.stringify({ version: 1 }),
    );

    const entries = await discoverSuwayomiSeries(downloads, { ledgerDir });
    assert.equal(entries.length, 3);
    assert.deepEqual(
      entries.map((e) => ({
        index: e.index,
        series: e.series,
        source: e.source,
        chapters: e.chapters,
        published: e.published,
      })),
      [
        { index: 1, series: "Akane Signal", source: "MangaDex (EN)", chapters: 2, published: true },
        {
          index: 2,
          series: "Yotsuba Stories",
          source: "Mirror Source",
          chapters: 1,
          published: false,
        },
        {
          index: 3,
          series: "Yotsuba Walk",
          source: "MangaDex (EN)",
          chapters: 1,
          published: false,
        },
      ],
    );

    // Index, exact name, and unique substring resolution.
    assert.equal(resolveSuwayomiTarget(entries, "#1").slug, "akane-signal");
    assert.equal(resolveSuwayomiTarget(entries, "3").slug, "yotsuba-walk");
    assert.equal(resolveSuwayomiTarget(entries, "akane").slug, "akane-signal");
    assert.equal(resolveSuwayomiTarget(entries, "Yotsuba Walk").slug, "yotsuba-walk");

    // Ambiguous substring throws clear error listing candidates.
    assert.throws(() => resolveSuwayomiTarget(entries, "yotsuba"), /Ambiguous match/);
    assert.throws(() => resolveSuwayomiTarget(entries, "#9"), /out of range/);

    // Table formatting includes headers, counts, and status.
    const table = formatSeriesTable(entries);
    assert.match(table, /Akane Signal/);
    assert.match(table, /published/);
    assert.match(table, /new/);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
