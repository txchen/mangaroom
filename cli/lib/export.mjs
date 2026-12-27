import fs from "node:fs/promises";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { openSeries } from "./library.mjs";

const extensions = new Map([
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
]);
function comicInfo(manifest, unit) {
  const fields = {
    Series: manifest.title,
    Title: unit.title,
    [unit.kind === "volume" ? "Volume" : "Number"]: unit.number ?? unit.sortOrder,
    Writer: manifest.author,
    Summary: manifest.description,
    Genre: manifest.tags?.join(", "),
    PageCount: unit.pageCount,
  };
  const elements = Object.entries(fields).map(([name, value]) => {
    const escaped = String(value ?? "")
      .replace(/[^\t\n\r -\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    return "  <" + name + ">" + escaped + "</" + name + ">";
  });
  return strToU8(
    ['<?xml version="1.0" encoding="UTF-8"?>', "<ComicInfo>", ...elements, "</ComicInfo>", ""].join(
      "\n",
    ),
  );
}

export async function exportSeries(slug, { out, from }) {
  if (!out) throw new Error("Specify --out <dir>");
  const { manifest, read } = await openSeries(slug, from);
  await fs.mkdir(out, { recursive: true });
  let packName, bytes;
  const sizes = new Map(manifest.packs.map((p) => [p.file, p.bytes]));
  const seen = new Set();
  for (const unit of manifest.units) {
    if (
      !/^[a-z0-9][\w.-]*$/i.test(unit.slug) ||
      seen.has(unit.slug) ||
      !Number.isSafeInteger(unit.pageCount) ||
      unit.pageCount < 1 ||
      !Number.isSafeInteger(unit.startPage) ||
      unit.startPage < 0
    )
      throw new Error("Invalid unit: " + unit.slug);
    seen.add(unit.slug);
    const files = {};
    for (let i = 0; i < unit.pageCount; i++) {
      const { pack, offset, length, mime } = manifest.pages[unit.startPage + i];
      const ext = extensions.get(mime ?? "image/webp");
      if (!ext || !/^pack-[\w-]+\.bin$/.test(pack) || !sizes.has(pack))
        throw new Error("Invalid pack or page format: " + pack);
      if (packName !== pack) {
        bytes = await read(pack);
        if (bytes.length !== sizes.get(pack)) throw new Error("Pack size mismatch: " + pack);
        packName = pack;
      }
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        offset + length > bytes.length
      )
        throw new Error("Invalid page bounds in " + pack);
      files[String(i + 1).padStart(Math.max(4, String(unit.pageCount).length), "0") + "." + ext] =
        bytes.subarray(offset, offset + length);
    }
    files["ComicInfo.xml"] = comicInfo(manifest, unit);
    const file = path.join(out, slug + "-" + unit.slug + ".cbz");
    await fs.writeFile(file, zipSync(files, { level: 0 }));
    console.log(file, unit.pageCount, "pages");
  }
}
