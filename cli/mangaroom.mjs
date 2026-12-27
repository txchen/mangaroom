#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { doctor, init } from "./lib/instance.mjs";

const usage = `mangaroom [--instance <dir>] <command>
  init [dir] [--force]
  doctor
  deploy [--migrate] [--dry-run]
  publish [source] [--slug name] [--title title] [--author name] [--unit-kind chapter|volume]
    [--preset digital|scan|webtoon] [--passthrough] [--split-double-pages]
    [--append | --replace-unit slug] [--remove-units slug1,slug2] [--lookup bangumi | --bangumi-id id] [--dry-run] [--remote]
  from-suwayomi [name|index] [--downloads dir] [publish options]
  meta fetch <slug> [--query title | --id id] [--overwrite] [--dry-run]
  sync-meta <slug> | --all [--manifest-origin dir|url] [--remote]
  export <slug> --out dir [--from dir|url]
  remove <slug> [--remote]`;

const options = { help: { type: "boolean", short: "h" } };
for (const key of "force migrate dry-run append passthrough publish remote local split-double-pages list all overwrite".split(
  " ",
))
  options[key] = { type: "boolean" };
for (const key of "instance input slug title author description unit-kind preset replace-unit remove-units lookup bangumi-id out downloads ledger query id from manifest-origin base-manifest seed concurrency pack-mb max-edge original-title status tags default-direction default-layout".split(
  " ",
))
  options[key] = { type: "string" };

async function main() {
  const {
    values: flags,
    positionals: [command, arg, slug, ...extra],
  } = parseArgs({ options, allowPositionals: true });
  if (!command || flags.help || command === "help") {
    console.log(usage);
    return;
  }
  if (extra.length || (slug && command !== "meta")) throw new Error(usage);
  if (flags.remote && flags.local) throw new Error("Choose either --remote or --local");
  if (flags["dry-run"] && !["publish", "from-suwayomi", "meta", "deploy"].includes(command))
    throw new Error("This command does not support --dry-run");
  const dir = path.resolve(flags.instance ?? process.env.MANGAROOM_INSTANCE_DIR ?? process.cwd());
  if (command === "init") return init(path.resolve(dir, arg ?? "."), flags.force);
  process.chdir(dir);
  switch (command) {
    case "doctor":
      return doctor();
    case "deploy":
      return (await import("./lib/deploy.mjs")).deploy(flags);
    case "publish":
      return (await import("./lib/manga-publish.mjs")).publish(arg ?? flags.input, flags);
    case "from-suwayomi":
      return (await import("./lib/manga-from-suwayomi.mjs")).fromSuwayomi(arg, flags);
    case "meta":
      if (arg !== "fetch") throw new Error(usage);
      return (await import("./lib/bangumi.mjs")).fetchMetadata(slug, flags);
    case "sync-meta": {
      if (Boolean(arg) === Boolean(flags.all)) throw new Error("Choose a slug or --all");
      const { syncMetadata } = await import("./lib/library.mjs");
      const slugs = flags.all
        ? (await fs.readdir("library"))
            .filter((f) => f.endsWith(".json"))
            .map((f) => f.slice(0, -5))
        : [arg];
      for (const name of slugs) await syncMetadata(name, flags);
      return;
    }
    case "export":
      return (await import("./lib/export.mjs")).exportSeries(arg, flags);
    case "remove":
      return (await import("./lib/manga-remove.mjs")).remove(arg ?? flags.slug, flags);
    default:
      throw new Error(usage);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
