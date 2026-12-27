# AGENTS.md

Repository guidance for working on **MangaRoom**.

## Stack & Conventions
- **Frontend**: Vue 3 + Vue Router + TypeScript + `vite-plus` (`vp dev`, `vp build`, `vp lint`, `vp fmt`, `vp test run`).
- **Backend**: Cloudflare Worker (`worker/index.ts`) configured via `cloudflare.config.ts` (`cf/config`, not Wrangler), backed by D1 (`migrations/0001_init.sql`) and `cfbox` Static Assets (`cfbox.json`, worker `mangaroom_assets`, ledger `assets-manifest`).
- **Scripting**: Node.js / TypeScript (`.mjs` / `.ts`) only. Do not introduce Python scripts.

## Key Commands
- `npm run sample:build` — Generate synthetic 2-volume sample manga, ingest to `.work/publish/c/`, migrate and seed local D1.
- `npm run dev` — Start local `vp dev` with Miniflare Worker + local D1 + loopback Range content server.
- `npm run check` — Run `vp lint` and full TypeScript checks (`cf workers types`, `vue-tsc`, worker & node tsconfigs).
- `npm test` — Run unit tests (`vp test run` + `node --test test/ingest.test.mjs`).
- `npm run build` — Run production build (`vp build`) including build-time generated `sw.js`.
- `npm run test:e2e` — Run focused Playwright E2E suite against a local production-bundled preview build.

## Architecture Invariants
- **Auth (`worker/auth.ts`)**: Strict Cloudflare Access RS256 JWT verification via `jose` (`ACCESS_ISSUER` JWKS + `ACCESS_AUD` + `exp`/`iat`/`sub` and either `email` or signed `common_name` with explicit `SERVICE_TOKEN_EMAIL`). Whenever `ACCESS_ISSUER` is configured, fail closed and never fall back to `LOCAL_DEV_USER` or raw email headers. `LOCAL_DEV_USER` is accepted only when `ACCESS_ISSUER` is unset and the request host is loopback.
- **Content Packs**: Pack complete pages into immutable files up to 24 MiB. Volumes start new packs; chapters may share packs. Stream whole packs progressively, using a page Range for cold starts past 2 MiB. Offline reading slices local OPFS/Cache blobs without network requests.
- **Service Worker (`vite-plugins/sw-plugin.ts`)**: Generated at build time; uses `redirect: "manual"` and response usability checks so Cloudflare Access redirects never poison caches, and supports `/?reauth` bypass.
- **Formatting & Language**: Write all code, identifiers, comments, and documentation in English. Keep implementations concise and free of speculative abstractions.
