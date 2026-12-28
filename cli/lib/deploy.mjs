import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanBuildOutputDir,
  getWorkerBundleDir,
  writeAssets,
  writeWorkerConfig,
  writeRootConfig,
} from "@cloudflare/build-output-utils";
import { cf, context, packageRoot, query, workerConfig } from "./instance.mjs";

export async function migrate(worker, run = query) {
  const migrations = (await fs.readdir(path.join(packageRoot, "migrations")))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const statements = await Promise.all(
    migrations.map((file) => fs.readFile(path.join(packageRoot, "migrations", file), "utf8")),
  );
  await run(
    `${statements.join("\n")}
    CREATE TABLE IF NOT EXISTS _mangaroom_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO _mangaroom_migrations(name) VALUES ${migrations.map((file) => `('${file}')`).join(", ")};
    DELETE FROM _mangaroom_migrations WHERE name IN ('0002_series_units.sql', '0003_series_metadata.sql');
  `,
    worker,
  );
  console.log("Applied:", migrations.join(", "));
}

export async function deploy(flags) {
  const root = process.cwd();
  const worker = await workerConfig();
  const client = path.resolve(path.dirname(worker.entrypoint), "../client");
  await fs.access(path.join(client, "index.html"));
  await fs.access(worker.entrypoint);
  await cleanBuildOutputDir(root);
  await writeRootConfig(root, undefined, context);
  await writeWorkerConfig({
    root,
    config: worker,
    manifest: { type: "partial", mainModule: "index.js", modules: {} },
  });
  const bundle = getWorkerBundleDir(root);
  await fs.mkdir(bundle, { recursive: true });
  await fs.copyFile(worker.entrypoint, path.join(bundle, "index.js"));
  await writeAssets({ root, sourceDirectory: client });
  if (flags.migrate && !flags["dry-run"]) await migrate(worker);
  process.stdout.write(
    await cf("deploy", "--prebuilt", ...(flags["dry-run"] ? ["--dry-run"] : [])),
  );
}
