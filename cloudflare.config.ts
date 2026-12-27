import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => {
  const isLocal = mode === "development";
  const nodeEnv =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

  const localDevBindings = {
    LOCAL_DEV_USER: bindings.text(nodeEnv.LOCAL_DEV_USER ?? "reader@mangaroom.local"),
    LOCAL_CONTENT_ORIGIN: bindings.text(nodeEnv.LOCAL_CONTENT_ORIGIN ?? "http://127.0.0.1:5399"),
  };

  const productionBindings = {
    MANGA_ASSETS: bindings.worker({ worker: "mangaroom_assets" }),
  };

  return {
    worker: {
      name: "mangaroom",
      compatibilityDate: "2026-04-01",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "./worker/index.ts",
      workersDev: false,
      previewUrls: false,
      observability: {
        enabled: true,
      },
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: ["/api/*", "/c/*"],
      },
      env: {
        ACCESS_ISSUER: bindings.text(
          isLocal ? (nodeEnv.ACCESS_ISSUER ?? "") : "https://example.cloudflareaccess.com",
        ),
        ACCESS_AUD: bindings.text(isLocal ? (nodeEnv.ACCESS_AUD ?? "") : "example"),
        DB: bindings.d1({ name: "mangaroom", id: "00000000-0000-4000-8000-000000000000" }),
        ASSETS: bindings.assets(),
        ...(isLocal ? localDevBindings : productionBindings),
      },
    },
  };
});
