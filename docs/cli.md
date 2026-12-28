# Self-hosting and CLI reference

Run commands from a private instance directory. The `mangaroom` package contains a prebuilt reader, a Worker, SQL and the publishing CLI. Do not clone the engine into your library or put production settings in the engine checkout.

## Prerequisites

- **Node.js 22 or newer** and npm. Prefer a current LTS release. The package includes Cloudflare's `cf` CLI; use `npx cf`.
- **`cfbox`** with `sync --overlay`, `apply`, `check` and `remove`. Install its executable on PATH, put it in `.work/bin/`, or set `CFBOX_BIN` to an absolute executable path. From a cfbox source checkout, build it with `go build -o cfbox ./cmd/cfbox` (Go 1.24 or newer).
- A Cloudflare account with Workers, D1, Access and a hostname on a Cloudflare-managed zone. Use the same account for both Workers and the database.
- Optional: `7z` for `.7z`, `.cbr` and `.rar`, or `unrar` for RAR-based archives. `bsdtar` is a fallback where supported. ZIP, CBZ and image-based EPUB need no external extractor.

Use trusted input files and publish only material you have permission to host. Keep credentials in your credential store or environment, not in instance JSON.

## Create an instance

```sh
mkdir my-library && cd my-library
npm install mangaroom
npx mangaroom init
```

```text
my-library/
  package.json             private npm project; depends on mangaroom
  package-lock.json        reproducible dependency versions
  cloudflare.config.ts     production app and bindings
  cfbox.json               private assets Worker and ledger location
  instance.json            local Suwayomi paths and URL
  library/                 editable metadata, one JSON file per series
    harbor.json
  assets-manifest/         complete cfbox ledger, created by content deployment
    c%2Fharbor.json
  .work/                   generated files; keep out of version control
    publish/c/harbor/      manifest, covers and packs
    seed-harbor.sql        catalog SQL for a publish
  .cloudflare/             generated Cloudflare build output
  node_modules/            installed engine and dependencies
```

`init` preserves an existing `package.json`. Mark it `"private": true` and keep the `mangaroom` dependency. Keep `library/` and **all** of `assets-manifest/` together in private backups. Store original books separately. The ledger is a list of hashes, not an archive. Keep full staging directories if you plan to replace or remove individual units.

## Cloudflare setup

### 1. Authenticate and create D1

```sh
npx cf auth login
npx cf auth whoami
npx cf d1 create --name mangaroom
```

Record the returned database ID. Skip creation if you already have a MangaRoom database. Make sure `cfbox` can use the same Cloudflare account. For automation it can use `CLOUDFLARE_API_TOKEN` with Workers Scripts edit access. Cloudflare management credentials are different from Access credentials used to read private books.

### 2. Protect the reader

In Cloudflare Zero Trust, create a **self-hosted Access application** for the entire reader hostname. Add an Allow policy for the intended readers. Copy the application's audience (AUD) and the team issuer URL, e.g. `https://example.cloudflareaccess.com`. Use the issuer origin, not a login URL or certificate path.

To let browsers read the PWA install metadata before sign-in, create a more specific Access application with a Bypass policy for `/manifest.webmanifest` only. Do not bypass `/api/*` or `/c/*`. With this setup an anonymous GET of `/` normally redirects to Access; `/manifest.webmanifest` returns `200`.

The Worker verifies the RS256 JWT from `Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie against the issuer's public keys, audience and required claims (`exp`, `iat`, `sub` and identity). It does not trust a raw email header. With an issuer configured, verification fails closed. The loopback-only development identity is not a production fallback.

### 3. Configure the two Workers

Edit `cloudflare.config.ts`. The following values are placeholders. Replace the database ID and audience with the values from your account.

```ts
import { defineMangaRoomConfig } from "mangaroom/config";

export default defineMangaRoomConfig({
  domain: "manga.example.com",
  workerName: "mangaroom",
  d1: { name: "mangaroom", id: "YOUR-D1-DATABASE-ID" },
  assetsWorker: "mangaroom_assets",
  access: {
    issuer: "https://example.cloudflareaccess.com",
    aud: "YOUR-ACCESS-APPLICATION-AUDIENCE",
  },
});
```

`domain` is a hostname without a scheme. `workerName` defaults to `mangaroom`. The helper binds `DB`, `ASSETS`, `MANGA_ASSETS`, `ACCESS_ISSUER` and `ACCESS_AUD`. The app serves the PWA. Only the separate `assetsWorker` stores books. Disable public routes and preview URLs on that Worker; readers reach it through the service binding.

`cfbox.json` must name the same assets Worker:

```json
{
  "worker": "mangaroom_assets",
  "ledger": "assets-manifest",
  "compatibilityDate": "2025-04-01",
  "htmlHandling": "none",
  "notFoundHandling": "none",
  "noWorkersDev": true
}
```

For a **new, empty, dedicated** assets Worker only, bootstrap the service binding target before deploying the app:

```sh
mkdir -p assets-manifest
cfbox apply
```

**An empty ledger clears an existing deployment.** For an existing Worker, restore its complete ledger instead. Each `cfbox` deployment replaces the full asset manifest, including other series. Never publish concurrently from different copies of the ledger. `cfbox check` asks which hashes Cloudflare needs; it does not test routing or prove which version is serving requests.

### 4. Optional Access service token

For unattended reads, create a service token and add a Service Auth policy for that specific token to the reader application. Set `serviceTokenEmail: "automation@example.com"` at the top level of `defineMangaRoomConfig` and redeploy. This binds `SERVICE_TOKEN_EMAIL`. A verified JWT with no email must have a signed `common_name` and this explicit mapping. All such accepted tokens share the mapped reader identity; choose a dedicated account.

Provide `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in the CLI environment. `sync-meta` and `export` send them as `CF-Access-Client-Id` and `CF-Access-Client-Secret` only to the configured HTTPS origin. Downloads do not follow redirects. A `302`, `401` or `403` means you should check the Access policy and credentials or use a local copy. Publishing from a complete stage does not require a reader service token.

### 5. Deploy and add a book

```sh
npx mangaroom doctor
npx mangaroom deploy --migrate
npx mangaroom publish ./books/harbor --slug harbor --title Harbor --dry-run
npx mangaroom publish ./books/harbor --slug harbor --title Harbor --remote
```

Sign in at your configured hostname. Check the shelf, open a unit and save it offline. App deployment is independent of book publication.

**Upgrading from 0.1.x:** Update the npm dependency, run `npx mangaroom doctor`, then `npx mangaroom deploy --migrate` to apply `0003_favorites.sql` and `0004_progress_resets.sql` before the new Worker starts.

## Command conventions

```text
npx mangaroom [--instance <dir>] <command> [arguments] [options]
```

`--instance` wins over `MANGAROOM_INSTANCE_DIR`, then the current directory. Relative paths resolve inside the selected instance. `--help` or `-h` prints usage. Use lowercase ASCII series slugs matching `^[a-z0-9][a-z0-9-]*$`. Use the same slug for every update. A unit slug such as `ch-01-5` identifies one item, not the whole series.

Publishing, metadata sync and removal are local unless you pass `--remote`. `deploy` is remote unless you pass `--dry-run`. A local publish is a real stage change, **not** a preview: use `--dry-run` before an incremental remote operation so you do not move the staged baseline ahead of the live ledger.

### `init [dir] [--force]`

```sh
npx mangaroom init
npx mangaroom init ./another-library
```

Create `library/`, configuration templates, `.gitignore` and a private package file if absent. Existing files are kept by default. `--force` overwrites the generated files, including the package and configuration. Back them up first. Install dependencies in a newly generated child directory before use.

### `doctor`

```sh
npx mangaroom doctor
```

Check Node, `cf`, Cloudflare authentication, `cfbox`, the packaged Worker, app bindings, assets Worker name, `instance.json` and `library/`. Missing optional extractors are informational. A required failure sets a nonzero exit code. This command does not migrate or deploy.

### `deploy [--migrate] [--dry-run]`

```sh
npx mangaroom deploy --dry-run
npx mangaroom deploy --migrate
```

Build Cloudflare deployment output from the installed app and instance configuration. `--migrate` applies all shipped SQL migrations in filename order to remote D1 before `cf deploy --prebuilt`. It is safe to reapply to a fully initialized database. `_mangaroom_migrations` records each file once. Without `--migrate`, the CLI deploys only the app. `--dry-run` skips both D1 writes and deployment. Neither mode publishes books.

### `publish [source] [options]`

A source is a single archive, a directory of pages, or a directory of units. Use an archive or subdirectory per unit. The scanner reads `ComicInfo.xml`, EPUB spine order and natural filename numbers. A root `cover.*` can supply a series thumbnail. For predictable names use `Vol. 01.cbz`, `Ch. 03.cbz` or `Ch. 03.5.cbz`. ComicInfo `Number` identifies a chapter; `Volume` alone identifies a volume. Override ambiguous sources with `--unit-kind`.

```sh
npx mangaroom publish ./books/harbor --slug harbor --title Harbor --author 'A. Writer'
npx mangaroom publish './books/Vol. 12.cbz' --slug harbor --append --remote
npx mangaroom publish ./corrections --slug harbor --replace-unit vol-12 --remote
```

A fresh publish rebuilds the staged series. It writes `library/<slug>.json`, assets under `.work/publish/c/<slug>/` and `.work/seed-<slug>.sql`. Remote mode also syncs the prefix and upserts the D1 catalog. Keep the original source if you need to rebuild.

- Keep the source and `<out>/<slug>/` separate: neither may equal or contain the other, even through symlinks. A rebuild replaces that directory. Keep the seed file outside both trees.
- A fresh `--remote` publish (including `--remote --dry-run`) refuses to omit slugs in the local library entry or previous staged manifest. Restore missing input, or use `publish --slug harbor --remove-units ch-01,ch-02 --remote` against the current baseline first. This explicitly deletes those units and their progress. If every unit is being replaced, append the new units together with the removals instead.
- The check uses local records, not a D1 inventory. Restore the current library and stage before rebuilding an existing series from another machine.

| Option | Behavior |
| --- | --- |
| `--input <path>` | Alternative to positional `source`. Omit the source for removal only. |
| `--slug <slug>` | Stable series key. Supply it for non-Latin titles and all incremental updates. |
| `--title`, `--original-title`, `--author`, `--description` | Override the corresponding series text. Quote spaces. |
| `--status ongoing\|completed`, `--tags a,b` | Set publication status and comma-separated labels. |
| `--default-direction rtl\|ltr`, `--default-layout auto\|single\|double\|vertical\|webtoon` | Initial reader settings unless the device has an override. |
| `--unit-kind volume\|chapter` | Force one kind for this input batch. Omit to detect labeled volumes and chapters individually. `mixed` is computed, not an input kind. |
| `--preset digital\|scan\|webtoon` | Select conversion policy. Defaults to the saved preset or `digital`. |
| `--passthrough` | Preserve supported encoded images where no slicing or splitting is needed. Saved in the library entry; set it to `false` there to resume conversion. |
| `--split-double-pages` | Physically split landscape scans into right then left pages. Unlike the on-screen setting this changes stored bytes and page counts. |
| `--max-edge <px>` | Long-edge limit for digital and scan conversion, default 2000. |
| `--pack-mb <MiB>` | Positive roll-over target, at most 24. Pages stay whole. |
| `--concurrency <n>` | Parallel image jobs per unit. Default is CPU count capped at six. Lower it for large scans. |
| `--lookup bangumi`, `--query <title>`, `--bangumi-id <id>` | Search Bangumi or supply a known subject ID while publishing. Review candidates with `--dry-run`. |
| `--append` | Skip existing slugs and source fingerprints. A duplicate-only batch is rejected. Existing packs stay immutable. Remote append uses a prefix overlay. |
| `--replace-unit <slug>` | Replace a matching source unit, preserving its ID and order. Do not combine with append or removal. |
| `--remove-units <slug1,slug2>` | Remove named units and their progress when applied to D1. Can accompany an appended batch. Refuses unknown units or an empty result. |
| `--base-manifest <file>` | Use an explicit incremental baseline instead of the staged manifest. Keep retained files beside it for remote replacement or pruning. |
| `--out <dir>`, `--seed <file>` | Override the staged content root and generated SQL file. The root receives a `<slug>/` subdirectory. |
| `--dry-run` | Validate paths and unit selection, then print additions and removals without converting images or deploying. Optional metadata lookups can still use the network. |
| `--remote` | Deploy assets with `cfbox` and write remote D1. A mismatched staged pack list stops incremental publication. |
| `--local` | Seed local D1 from an engine checkout. `--publish` is also accepted for local seeding. Do not combine `--local` and `--remote`. |

#### If assets sync but D1 fails

Asset sync and D1 writes are separate operations. After cfbox succeeds, the local stage and library entry reflect the new assets. If D1 fails during `publish` or `sync-meta`, **do not republish or edit the ledger**. Keep the reported stage, seed SQL and recovery directory. An append stage contains only the overlay; the normal output directory retains the earlier packs.

Fix the reported D1 problem, then run **each printed command in order** from the same instance. For example, with the actual database ID and recovery path from the error:

```sh
npx cf d1 query "$DATABASE_ID" --batch @.work/publish-ABC123/batch-1.json
```

These batches replay the seed without uploading assets. They are idempotent, even if some statements already succeeded. For a missing series during metadata sync, restore its catalog row first. Verify the shelf and unit list before resuming publication or deleting the temporary recovery directory.

#### Image presets

| Preset | Use it for | Output |
| --- | --- | --- |
| `digital` | Clean digital pages, including color plates | Fit within 2000 px without enlarging. Detect grayscale. WebP quality 78 for grayscale and 84 for color. |
| `scan` | Tinted paper or faded monochrome scans | Grayscale and contrast normalization before WebP. Avoid for color art. |
| `webtoon` | Long vertical strips | Fit to 1080 px wide without enlarging. If the resized height exceeds 2400 px, cut into strips up to 2000 px high. No margin trim. |

```sh
npx mangaroom publish ./color-avif --slug atlas --preset digital --passthrough --remote
npx mangaroom publish ./paper --slug notebook --preset scan --max-edge 2400 --remote
npx mangaroom publish ./strips --slug city --preset webtoon --unit-kind chapter --remote
```

Use passthrough for an already optimized color AVIF collection. It bypasses normal resizing and grayscale conversion for supported AVIF, JPEG, PNG and WebP pages. Webtoon sources taller than 2400 px still enter the resize/slice path. Covers are always WebP. A single stored page must fit in 24 MiB.

#### Mixed volume and chapter workflow

Start with collected volumes. Append a directory of new chapters using the **same** slug. Here the first batch ends at Vol. 100 and the second contains Ch. 1015 through 1017.

```sh
npx mangaroom publish ./volumes --slug harbor --unit-kind volume --remote
npx mangaroom publish ./new-chapters --slug harbor --append --unit-kind chapter --remote
```

The series now reports `mixed`. Volume packs remain separate. The chapters can share a new pack. Display numbers do not control the boundary: even Ch. 1 would follow Vol. 100. Inspect `library/harbor.json` for the actual unit slugs.

When Vol. 101 collects all three chapters, add it and remove those units together:

```sh
npx mangaroom publish './books/Vol. 101.cbz' --slug harbor --append --unit-kind volume \
  --remove-units ch-1015,ch-1016,ch-1017 --remote
```

To prune without adding anything, omit the source:

```sh
npx mangaroom publish --slug harbor --remove-units ch-1018,ch-1019 --remote
```

Use the second example only if those chapters exist. Only unreferenced packs disappear. Shared bytes remain until the last referencing chapter goes away. Removed progress does **not** transfer to the new volume. If newer chapters remain, the appended volume initially follows them. Set its `sortOrder` between the previous volume and the first remaining chapter, then run `sync-meta`. Do not renumber the units or rename their slugs.

### `from-suwayomi [name or index] [publish options]`

Set `instance.json` to point to your downloads and optional local server:

```json
{
  "suwayomiDownloads": "./downloads",
  "suwayomiUrl": "http://127.0.0.1:4567"
}
```

```sh
npx mangaroom from-suwayomi --list
npx mangaroom from-suwayomi 1 --dry-run
npx mangaroom from-suwayomi 'Harbor' --slug harbor --append --remote
```

With no target or `--list`, list downloaded series. Choose a name, unique substring or displayed index. `--downloads <dir>` overrides the configured root. The scanner uses `mangas/<source>/<series>` if `mangas/` exists, otherwise `<source>/<series>`. `--ledger <dir>` overrides the published-status lookup, not the deployment target. The importer tries `/api/graphql` for metadata, falls back to local metadata and defaults to chapter input. It forwards publishing options.

### `meta fetch <slug> [--query title | --id number] [--overwrite] [--dry-run]`

```sh
npx mangaroom meta fetch harbor --query 'The Harbor' --dry-run
npx mangaroom meta fetch harbor --id 12345
npx mangaroom sync-meta harbor --remote
```

Use a real book subject ID from the preview in place of `12345`. Search uses the explicit query, original title, display title or slug. Bangumi's public API supplies titles, author credits, summary, filtered tags and subject ID. Preview prints matches without writing. By default only blank fields are filled. `--overwrite` replaces populated fields with nonempty results. Review `library/harbor.json` and edit the text before syncing. This command does not upload a cover or change the live site.

### `sync-meta <slug> | --all [--manifest-origin dir-or-url] [--remote]`

```sh
npx mangaroom sync-meta harbor
npx mangaroom sync-meta harbor --manifest-origin ./backup/c --remote
npx mangaroom sync-meta --all --remote
```

Choose exactly one slug or `--all`. Edit the [library entry](data-format.md#libraryslugjson) first. For example, set `units[].sortOrder` for `vol-101` to `100.5` to insert it between keys 100 and 101. The array's physical order is not the order override. Keep `number` as the printed number. `sync-meta` updates metadata and reindexes page slices; use `publish` to add, remove or replace units.

The CLI uses the staged manifest or, if missing, the configured HTTPS site. `--manifest-origin` selects a directory or URL instead. It reads no packs. Remote sync compares pack names and sizes with the ledger, uploads a one-file manifest overlay and updates D1, including `volumes.sort_order` and `start_page`. If the staged baseline is stale, supply a known current manifest. Do not edit the ledger to suppress a mismatch.

### `export <slug> --out <dir> [--from dir-or-url]`

```sh
npx mangaroom export harbor --out ./exports
npx mangaroom export harbor --out ./exports --from ./backup/c
npx mangaroom export harbor --out ./exports --from https://manga.example.com
```

The default source is the stage, then the configured site if there is no staged manifest. A manifest-only stage is not enough: use `--from` to select a location with all packs. Local paths can point to the series directory, the `c/` directory or its parent. A URL can point to the site, series prefix or manifest. For private HTTPS reads see [service tokens](#4-optional-access-service-token).

Each unit becomes `<slug>-<unitSlug>.cbz` with numbered images and `ComicInfo.xml`. Export copies stored bytes without transcoding. It does not reconstruct pre-ingest scans or the original archive structure. Existing output files with the same names are overwritten.

### `remove <slug> [--remote | --local]`

```sh
npx mangaroom remove harbor --remote
```

This removes the **whole series**. Without flags it deletes the local library entry, standard staged directory and default seed file. `--remote` first removes the assets prefix and D1 series. Foreign keys cascade to all units, reading progress, progress reset revisions and favorites for every reader. `--local` also deletes the local D1 series in an engine checkout. There is no dry run or undo. Back up first. For only a few chapters, use `publish --remove-units` instead.
