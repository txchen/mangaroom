import fs from "node:fs/promises";
import path from "node:path";
import { ingestSeries, writeCatalogAndSeed } from "../cli/lib/ingest-lib.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = "true";
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outRoot = path.resolve(args.out ?? ".work/publish/c");
  const seedSqlPath = path.resolve(args.seed ?? ".work/seed.sql");

  if (!args.manifest) {
    console.error(
      "Usage: node scripts/ingest.mjs --manifest <plan.json> [--out .work/publish/c] [--seed .work/seed.sql]\nFor single series publishing, use: npm run manga:publish -- <source> [options]",
    );
    process.exit(1);
  }

  const raw = await fs.readFile(path.resolve(args.manifest), "utf8");
  const plan = JSON.parse(raw);
  const jobs = plan.series ?? [];

  const manifests = [];
  for (const job of jobs) {
    const res = await ingestSeries({
      ...job,
      input: path.resolve(job.input),
      outRoot,
    });
    manifests.push(res.manifest);
    const mb = (res.manifest.totalBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `Ingested ${res.manifest.seriesSlug} (${res.manifest.unitKind}): ${res.manifest.units.length} unit(s), ${res.manifest.pageCount} pages (${res.grayscaleCount} mono, ${res.spreadCount} spreads), ${res.manifest.packs.length} pack(s), ${mb} MiB`,
    );
  }

  await writeCatalogAndSeed(manifests, outRoot, seedSqlPath);
  console.log(`Wrote ${path.join(outRoot, "catalog.json")} and ${seedSqlPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
