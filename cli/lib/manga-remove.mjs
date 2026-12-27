import fs from "node:fs/promises";
import {
  cfbox,
  checkSlug,
  libraryFile,
  localSeed,
  query,
  assetsConfig,
  stageDir,
  workerConfig,
} from "./instance.mjs";

export async function remove(slug, flags) {
  checkSlug(slug);
  const sql = "DELETE FROM series WHERE slug='" + slug + "';";
  if (flags.remote) {
    const worker = await workerConfig();
    await assetsConfig(worker);
    await cfbox("remove", "--prefix", "/c/" + slug + "/");
    await query(sql, worker);
  } else if (flags.local) {
    await fs.mkdir(".work", { recursive: true });
    const file = ".work/remove-" + slug + ".sql";
    await fs.writeFile(file, sql);
    try {
      await localSeed(file);
    } finally {
      await fs.rm(file);
    }
  }
  await fs.rm(stageDir(slug), { recursive: true, force: true });
  await fs.rm(libraryFile(slug), { force: true });
  await fs.rm(".work/seed-" + slug + ".sql", { force: true });
  console.log("Removed", slug);
}
