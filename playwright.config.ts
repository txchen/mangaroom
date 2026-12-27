import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = 4178;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const cacheDir = path.join(os.homedir(), ".cache", "ms-playwright");
  if (!fs.existsSync(cacheDir)) return undefined;
  const entries = fs
    .readdirSync(cacheDir)
    .filter((name) => name.startsWith("chromium-"))
    .sort()
    .reverse();
  for (const dir of entries) {
    const candidate = path.join(cacheDir, dir, "chrome-linux64", "chrome");
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  webServer: {
    command:
      "rm -rf .work/e2e-state && MR_STATE_DIR=.work/e2e-state node scripts/db-local.mjs migrate && MR_STATE_DIR=.work/e2e-state node scripts/db-local.mjs seed && MR_STATE_DIR=.work/e2e-state ./node_modules/.bin/vp build --mode development && MR_STATE_DIR=.work/e2e-state ./node_modules/.bin/vp preview --mode development --port 4178 --host 127.0.0.1",
    url: `${BASE_URL}/api/me`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
