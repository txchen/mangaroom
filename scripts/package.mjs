import fs from "node:fs/promises";
import { getWorkerAssetsDir, getWorkerBundleDir } from "@cloudflare/build-output-utils";

const root = process.cwd();
await fs.rm("dist", { recursive: true, force: true });
await fs.mkdir("dist/worker", { recursive: true });
await fs.copyFile(getWorkerBundleDir(root) + "/index.js", "dist/worker/index.js");
await fs.cp(getWorkerAssetsDir(root), "dist/client", { recursive: true });
await fs.copyFile("THIRD-PARTY-NOTICES.txt", "dist/client/THIRD-PARTY-NOTICES.txt");
