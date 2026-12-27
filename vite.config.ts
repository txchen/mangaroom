import { cloudflare } from "@cloudflare/vite-plugin";
import vue from "@vitejs/plugin-vue";
import { defineConfig, lazyPlugins } from "vite-plus";
import { localContentPlugin } from "./vite-plugins/local-content-plugin.ts";
import { serviceWorkerPlugin } from "./vite-plugins/sw-plugin.ts";

export default defineConfig({
  fmt: {
    ignorePatterns: [".work/**", ".wrangler/**", ".cloudflare/**", "dist/**"],
  },
  lint: {
    ignorePatterns: [".work/**", ".wrangler/**", ".cloudflare/**", "dist/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: false },
  },
  // Preserve viewport fallbacks when minifying CSS for older tablets.
  build: { cssTarget: ["chrome100", "safari15"] },
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/.wrangler/**", "**/.cloudflare/**", "**/.work/**"],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
  },
  plugins: lazyPlugins(() => [
    vue(),
    localContentPlugin(),
    serviceWorkerPlugin(),
    cloudflare({
      persistState: { path: process.env.MR_STATE_DIR ?? ".wrangler/state" },
    }),
  ]),
  test: {
    projects: [
      {
        extends: false,
        test: {
          name: "node",
          environment: "node",
          include: ["test/**/*.test.ts"],
        },
      },
    ],
  },
});
