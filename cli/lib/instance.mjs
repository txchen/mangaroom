import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs/promises";

export const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
export const { version } = await readJson(path.join(packageRoot, "package.json"));
const exec = promisify(execFile);
const cfBin = fileURLToPath(new URL("bin/cf", import.meta.resolve("cf/package.json")));
function runCfbox(args) {
  const bin = process.env.CFBOX_BIN || "cfbox";
  // Prefer the system installation; also support an instance-local binary.
  const PATH = [process.env.PATH, path.resolve(".work/bin")].join(path.delimiter);
  return exec(bin, args, { env: { ...process.env, PATH }, maxBuffer: 32 * 1024 * 1024 });
}
export async function cf(...args) {
  const { stdout, stderr } = await exec(process.execPath, [cfBin, ...args], {
    maxBuffer: 32 * 1024 * 1024,
  });
  if (stderr) process.stderr.write(stderr);
  return stdout;
}
export async function cfbox(...args) {
  const { stdout, stderr } = await runCfbox(args);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}
export async function localSeed(file) {
  const script = path.join(packageRoot, "scripts/db-local.mjs");
  try {
    await fs.access(script);
  } catch {
    throw new Error("--local D1 seeding requires the engine checkout");
  }
  const { stdout } = await exec(process.execPath, [script, "seed", file]);
  process.stdout.write(stdout);
}
export function checkSlug(slug) {
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(slug))
    throw new Error("Expected a lowercase series slug");
  return slug;
}
export const libraryFile = (slug) => path.join("library", checkSlug(slug) + ".json");
export const stageDir = (slug) => path.join(".work/publish/c", checkSlug(slug));
export const json = (data) => JSON.stringify(data, null, 2) + "\n";
export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}
export async function saveJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, json(data));
}

export const context = { mode: "production", isPreview: false };
export async function workerConfig() {
  const { loadAndParseConfig } = await import("@cloudflare/config");
  const { result } = await loadAndParseConfig(path.resolve("cloudflare.config.ts"), context);
  if (!result.success) throw result.error;
  const { worker } = result.data;
  const { DB, ACCESS_AUD, ACCESS_ISSUER, MANGA_ASSETS } = worker.env;
  if (
    !worker.domains?.[0] ||
    !MANGA_ASSETS?.worker ||
    !DB?.id ||
    !ACCESS_ISSUER?.value ||
    !ACCESS_AUD?.value ||
    ACCESS_AUD.value === "replace-with-access-audience" ||
    DB.id.startsWith("00000000-0000-4000-8000-000000000000")
  )
    throw new Error(
      "Complete cloudflare.config.ts with your domain, database, assets Worker and Access settings",
    );
  return worker;
}

export async function assetsConfig(worker) {
  const box = await readJson("cfbox.json");
  if (
    !box.worker ||
    !box.ledger ||
    typeof box.worker !== "string" ||
    typeof box.ledger !== "string" ||
    (worker && box.worker !== worker.env.MANGA_ASSETS.worker)
  )
    throw new Error("Check the assets Worker name and ledger in cfbox.json");
  return box;
}

export async function query(sql, worker) {
  const id = (worker ?? (await workerConfig())).env.DB.id;
  const rows = JSON.parse(await cf("d1", "query", id, "--sql", sql));
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => !r.success))
    throw new Error("D1 query failed");
  return rows;
}

export async function init(dir, force) {
  await fs.mkdir(path.join(dir, "library"), { recursive: true });
  const files = {
    "package.json": json({
      private: true,
      type: "module",
      dependencies: { mangaroom: `^${version}` },
    }),
    "instance.json": json({ suwayomiDownloads: "", suwayomiUrl: "http://127.0.0.1:4567" }),
    ".gitignore": "node_modules/\n.work/\n.cloudflare/\n.dev.vars\n.env\n",
  };
  for (const ext of ["cloudflare.config.ts", "cfbox.json"]) {
    files[ext] = await fs.readFile(
      path.join(packageRoot, "config", ext.replace(/(\.[^.]+)$/, ".example$1")),
      "utf8",
    );
  }
  for (const [file, content] of Object.entries(files)) {
    try {
      await fs.writeFile(path.join(dir, file), content, { flag: force ? "w" : "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.log("Kept existing", file);
    }
  }
  console.log("Initialized", dir);
}

export async function doctor() {
  let failed = false;
  async function check(label, test, optional = false) {
    try {
      if (!(await test())) throw new Error("invalid or missing");
      console.log("OK", label);
    } catch (error) {
      if (!optional) failed = true;
      console.log(optional ? "Optional" : "FAIL", label, error.message.split("\n")[0]);
    }
  }
  await check(
    "Node " + process.version + " (cf requires >=22)",
    () => Number(process.versions.node.split(".")[0]) >= 22,
  );
  await check("cf", () => cf("--version"));
  await check("cf auth whoami", async () => {
    const auth = JSON.parse(await cf("auth", "whoami"));
    return auth.authenticated && auth.tokenValid !== false;
  });
  await check("cfbox", () => runCfbox(["sync", "--help"]));
  for (const name of ["7z", "unrar"]) await check(name, () => exec(name, []), true);
  let worker;
  await check("cloudflare.config.ts", async () => {
    worker = await workerConfig();
    return fs.access(worker.entrypoint).then(() => true);
  });
  await check("cfbox.json", () => assetsConfig(worker));
  await check("instance.json", async () => {
    const cfg = await readJson("instance.json");
    return (
      cfg &&
      typeof cfg === "object" &&
      !Array.isArray(cfg) &&
      (cfg.suwayomiDownloads === undefined || typeof cfg.suwayomiDownloads === "string") &&
      (cfg.suwayomiUrl === undefined || /^https?:$/.test(new URL(cfg.suwayomiUrl).protocol))
    );
  });
  await check("library/", async () => (await fs.stat("library")).isDirectory());
  if (failed) process.exitCode = 1;
}
