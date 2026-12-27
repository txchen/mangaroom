import { fileURLToPath } from "node:url";
import { bindings, defineConfig } from "cf/config";

export function defineMangaRoomConfig({
  domain,
  workerName = "mangaroom",
  d1,
  assetsWorker,
  access,
  serviceTokenEmail,
}) {
  if (
    ![domain, workerName, d1?.id, d1?.name, assetsWorker, access?.issuer, access?.aud].every(
      (v) => typeof v === "string" && v.trim(),
    ) ||
    !/^https:\/\/[^/]+\/?$/.test(access.issuer) ||
    !/^[\w.-]+$/.test(domain) ||
    assetsWorker === workerName
  )
    throw new Error(
      "Expected a domain, distinct Worker names, D1 name/id and HTTPS Access issuer/audience",
    );
  return defineConfig({
    worker: {
      name: workerName,
      compatibilityDate: "2026-04-01",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: fileURLToPath(new URL("../dist/worker/index.js", import.meta.url)),
      domains: [domain],
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*", "/c/*"] },
      env: {
        ACCESS_ISSUER: bindings.text(access.issuer),
        ACCESS_AUD: bindings.text(access.aud),
        ...(serviceTokenEmail ? { SERVICE_TOKEN_EMAIL: bindings.text(serviceTokenEmail) } : {}),
        DB: bindings.d1(d1),
        ASSETS: bindings.assets(),
        MANGA_ASSETS: bindings.worker({ worker: assetsWorker }),
      },
    },
  });
}
