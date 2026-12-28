# MangaRoom

[![MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue)](LICENSE)
[![declauded](https://raw.githubusercontent.com/delip/declauded/main/svg/declauded.svg)](https://github.com/delip/declauded)

MangaRoom is a self-hosted manga library and offline reader for phones, tablets and desktops. Install the PWA, open a book on one device and resume it on another. Each screen keeps its own layout, theme and controls. The interface supports English and Simplified Chinese.

- Read single pages, paired spreads or vertical strips. Choose right-to-left or left-to-right navigation.
- Keep collected volumes and new chapters in one series. Browse the volume grid and chapter list together. Turn the page across the boundary.
- Stream complete images from immutable packs up to 24 MiB. A cold resume deep in a pack requests just the current page while the full download continues.
- Encode WebP or keep original AVIF, WebP, JPEG and PNG bytes. Save units offline and export them as standard CBZ files.
- Store books in Cloudflare Workers Static Assets with no egress fee. Worker requests, D1 and asset limits still apply. See the [capacity calculation](docs/data-format.md#why-packs).

## Architecture

```text
Browser PWA  <-->  Cloudflare Access  <-->  MangaRoom Worker  <-->  D1
   |                                        |      |
   +-- OPFS / Cache API, IndexedDB          |      +-- ASSETS: PWA files
                                            |
                                            +-- MANGA_ASSETS (service binding)
                                                   |
                                            private cfbox Worker
                                            Static Assets: /c/*
```

The **engine** is the `mangaroom` npm package: CLI, configuration helper, compiled app, Worker and schema. Your **instance** is a separate private directory or repository. It owns the hostname, database binding, Access settings, library entries and complete `cfbox` ledger. Upgrading the app does not require rebuilding books. Hosting a library does not require a frontend build.

## Five-minute self-hosting quick start

Start with Node.js 22 or later, npm, `cfbox` on your PATH, a Cloudflare account and a hostname on Cloudflare. The package includes `cf`. Use only books you have the right to host.

```sh
mkdir my-library && cd my-library
npm install mangaroom
npx mangaroom init
npx cf auth login
npx cf d1 create --name mangaroom
```

1. Protect the hostname with a Cloudflare Access self-hosted application. Allow your reader accounts. For pre-login PWA installation, bypass Access only for `/manifest.webmanifest`.
2. Fill in `cloudflare.config.ts` with the hostname, D1 name and ID, Access issuer and audience. Choose a **new, dedicated** assets Worker. Match its name in `cfbox.json`.
3. Bootstrap that new Worker with `cfbox apply`. **Never apply an empty ledger to an existing library.** See [setup and authentication](docs/cli.md#cloudflare-setup) before reusing any resources.

```sh
npx mangaroom doctor
npx mangaroom deploy --migrate
npx mangaroom publish ./books/harbor --slug harbor --dry-run
npx mangaroom publish ./books/harbor --slug harbor --remote
```

Open the configured hostname and sign in. Back up the private instance, original books and D1. The ledger describes every deployed prefix; it does not contain the books. Serialize content changes so two publishers cannot overwrite each other's ledger.

**Upgrading from 0.1.x:** After updating the package in your private instance, run `npx mangaroom deploy --migrate`. This applies `0003_favorites.sql` and `0004_progress_resets.sql` before deploying the app. No book rebuild is needed.

## Commands

Run `npx mangaroom` followed by one of these commands in the instance. Content changes stay local unless you pass `--remote`. `deploy` is remote by default.

| Command | Action |
| --- | --- |
| `init [dir]` | Create instance files without overwriting existing ones. |
| `doctor` | Check tools, authentication and configuration. |
| `deploy --migrate` | Apply the schema and deploy the bundled reader and Worker. |
| `publish <source> --slug harbor` | Stage a series. Use `--append`, `--replace-unit` or `--remove-units` for incremental edits. |
| `from-suwayomi [name or index]` | List downloads or publish one selection. |
| `meta fetch harbor` | Fill missing metadata from Bangumi. |
| `sync-meta harbor` | Apply metadata and reading-order edits without repacking. |
| `export harbor --out ./exports` | Write one CBZ with `ComicInfo.xml` per unit. |
| `remove harbor` | Remove a whole series. Remote removal also deletes progress, reset revisions and favorites. |

Read the [CLI reference](docs/cli.md) for all options, mixed-series updates and backups. The [v1 data format](docs/data-format.md) specifies the manifest, byte layout, loading protocol, D1 schema and device state.

## Develop the engine

Use a current Node.js LTS release. Run these commands in the **source checkout**, not the instance:

```sh
npm ci
npm run sample:build
npm run dev
```

The sample build generates synthetic volume, chapter and mixed series, packs them under `.work/publish/c/` and seeds local D1. Development uses Miniflare, a loopback content server with Range support and a loopback-only reader identity. No production credentials are needed.

```sh
npm run check                 # lint and TypeScript checks
npm test                      # unit, CLI and ingest tests
npx playwright install chromium
npm run test:e2e              # bundled preview with a fresh local D1
npm run build:pkg             # compile and stage dist/client and dist/worker
npm pack --dry-run            # rebuild and inspect the package file list
```

## License

MangaRoom uses the [MIT + NO CLAUDE License](LICENSE) (`LicenseRef-MITNC-1.0`), not the standard MIT license. See [third-party notices](THIRD-PARTY-NOTICES.txt) for bundled dependencies.
