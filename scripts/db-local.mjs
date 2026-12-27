import fs from "node:fs/promises";
import path from "node:path";
import { Miniflare } from "miniflare";
import defineConfig from "../cloudflare.config.ts";

const stateDir = process.env.MR_STATE_DIR ?? ".wrangler/state";

function splitSqlStatements(sql) {
  // Keep quoted metadata intact, including semicolons and escaped apostrophes.
  return (sql.match(/(?:'(?:''|[^'])*'|[^;'])+/g) ?? [])
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

const HELPER_WORKER = `
export default {
  async fetch(request, env) {
    const body = await request.json();
    if (body.op === "all") {
      const res = await env.DB.prepare(body.sql).bind(...(body.params ?? [])).all();
      return Response.json(res);
    }
    if (body.op === "run") {
      const res = await env.DB.prepare(body.sql).bind(...(body.params ?? [])).run();
      return Response.json(res);
    }
    return new Response("unknown op", { status: 400 });
  },
};
`;

async function openLocalD1() {
  const config =
    typeof defineConfig === "function" ? defineConfig({ mode: "development" }) : defineConfig;
  const dbId = config.worker.env.DB.id;

  const mf = new Miniflare({
    cf: false,
    resourcePersistencePath: path.resolve(stateDir, "v3"),
    workers: [
      {
        config: {
          name: "mangaroom-db-local",
          compatibilityDate: "2026-04-01",
          env: {
            DB: { type: "d1", id: dbId },
          },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": { type: "esm", contents: HELPER_WORKER },
            },
          },
        },
      },
    ],
  });

  async function query(op, sql, params = []) {
    const res = await mf.dispatchFetch("http://localhost/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, sql, params }),
    });
    if (!res.ok) {
      throw new Error(`D1 ${op} failed (${res.status}): ${await res.text()}`);
    }
    return res.json();
  }

  return { mf, query };
}

async function applyMigrations(query) {
  await query(
    "run",
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT NOT NULL)",
  );

  const appliedRows = await query("all", "SELECT name FROM d1_migrations");
  const applied = new Set((appliedRows.results ?? []).map((r) => r.name));

  const migrationsDir = path.resolve("migrations");
  const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();

  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
    for (const stmt of splitSqlStatements(sql)) {
      await query("run", stmt);
    }
    await query("run", "INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)", [
      file,
      new Date().toISOString(),
    ]);
    console.log(`Applied migration: ${file}`);
    count += 1;
  }

  if (count === 0) {
    console.log("Local D1 migrations already up to date.");
  }
}

async function applySeed(query, seedFile) {
  const sql = await fs.readFile(path.resolve(seedFile), "utf8");
  const statements = splitSqlStatements(sql);
  for (const stmt of statements) {
    await query("run", stmt);
  }
  console.log(`Seeded local D1 with ${statements.length} statement(s) from ${seedFile}`);
}

async function main() {
  const [action, arg] = process.argv.slice(2);
  if (!["migrate", "seed"].includes(action)) {
    throw new Error("Usage: node scripts/db-local.mjs <migrate|seed> [seed.sql]");
  }

  const { mf, query } = await openLocalD1();
  try {
    await applyMigrations(query);
    if (action === "seed") {
      await applySeed(query, arg ?? ".work/seed.sql");
    }
  } finally {
    await mf.dispose();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
