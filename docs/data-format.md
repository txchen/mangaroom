# MangaRoom data format v1

A **series** is one title. A **unit** is one readable volume or chapter. A **page** is one complete encoded image. A **pack** is a file containing page bytes. The series manifest maps logical pages to byte ranges. A unit is a reading boundary, not necessarily a file boundary.

The source checkout defines manifest and API types in `shared/types.ts`; that file is not shipped. The npm package exports configuration types through `mangaroom/config` (`config/index.d.ts`). The writer is `cli/lib/ingest-lib.mjs`. The browser reads the same manifest online and offline. You do not need D1 or the application to extract pages from a saved series directory.

## Why packs

The [Workers Static Assets limits](https://developers.cloudflare.com/workers/static-assets/platform/limits/) include 20,000 files per Worker version on the Free plan and 25 MiB per file. Check current limits before sizing a library. One MiB is 1,048,576 bytes.

- **Loose images:** 4 series × 25 volumes × 200 pages = 20,000 files before covers or metadata. A page per request also makes offline downloads expensive in requests.
- **One CBZ per volume:** a 40 MiB archive exceeds the file limit. A ZIP reader normally needs the central directory near the end before it can locate entries. This prevents a simple start-to-finish stream from serving pages by known offsets.
- **Packs:** the writer caps a pack at 24 MiB (25,165,824 bytes). The manifest lives outside the pack. There is no archive directory to fetch or decompress. One long volume can use several packs. Many short chapters can use one.

For example, reserve 1,000 of 20,000 slots for manifests and covers. At an average of 20 MiB per pack, `19,000 × 20 × 1,048,576 = 398,458,880,000` bytes, about **398 GB** (371 GiB). This is a capacity estimate, not a 400 GB storage entitlement. A library with one thumbnail per volume has fewer pack slots. Count all prefixes on the assets Worker, not just the one being published. Static Assets has no egress fee; the authenticated proxy still consumes Worker requests.

## Static asset layout

```text
/c/<seriesSlug>/
  manifest.json                   UTF-8 JSON, one per series
  cover.webp                      series thumbnail
  unit-vol-12-cover.webp          optional unit-<slug>-cover.webp
  pack-8267c479be.bin             one or more immutable packs
  pack-23a7f162ce.bin
```

All paths in a manifest are relative to its series directory. Resolve the exact `cover`, `pack` and `file` values. Do not construct them from a unit number. A unit without its own cover uses the series cover. A publisher can keep existing relative paths, including `covers/vol-12.webp`.

The app Worker verifies Access for `/c/*` and forwards GET and HEAD to the private assets Worker through `MANGA_ASSETS`. It forwards Range and conditional request headers. Successful full responses use a one-year immutable cache lifetime for hashed packs, one hour for covers and five minutes for the manifest. The reader revalidates the manifest. The app-shell service worker leaves `/c/*` and Range requests alone.

## Binary layout and packing rules

A pack is the uncompressed concatenation of **already encoded** images. It has no header, alignment padding, separators, index, ZIP wrapper or footer. The file name uses the first ten lowercase hexadecimal characters of SHA-256 over the complete file: `pack-<prefix>.bin`. This is a content identifier, not an authentication tag. The `cfbox` ledger maintains separate upload hashes.

```text
pack-23a7f162ce.bin (160000 bytes)
byte 0                  96000                    160000 (exclusive)
     | Ch. 1, AVIF       | Ch. 1.5, PNG           |
     +-------------------+------------------------+
     offset=0            offset=96000
     length=96000        length=64000
```

Read `pack[offset : offset + length]`. The first byte is included; the end is excluded. HTTP Range instead uses an inclusive end. Each page must fit entirely inside one pack. A page over 24 MiB fails ingest; resize it or turn off passthrough. A smaller `--pack-mb` is a roll-over target, not permission to split a single image.

1. Start a fresh pack for every volume. Flush before the next volume or chapter. A typical volume fits in one pack; an oversized volume rolls over between pages.
2. Put consecutive chapters in the same pack until the next page would exceed the target. A chapter may span packs. Never concatenate chapter bytes with a volume. Identical complete files can reuse the same content hash.
3. `--append` writes a fresh batch. It never fills free space in an existing pack. Existing slugs and matching source fingerprints are skipped. Use `--replace-unit` to correct an existing unit.
4. `--replace-unit` keeps the unit ID and sort key. `--remove-units` drops the selected units. Both rebuild logical indexes, not sibling images. Keep a pack if **any** remaining page references it. Unused bytes inside a shared pack remain until the pack loses its last reference or the series is rebuilt. Deleting a chapter is not secure erasure of those bytes.
5. The publisher drops orphan packs and removed unit covers. Remote pruning syncs the complete retained prefix; `cfbox` reuses unchanged hashes. The series cover is a separate file. A metadata change never regenerates it.

## `SeriesManifest`

All numeric page indexes, offsets and starts are zero-based. Byte sizes and counts are integers. `?` marks an optional field. Metadata fields appear at the top level, not under a `metadata` key.

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | literal `1` | Manifest format, independent of npm and progress versions. |
| `seriesSlug` | string | Stable lowercase ASCII path key. Matches `series.slug`. |
| `title` | string | Display title. |
| `author` | string | Display credit; empty if unknown. |
| `description` | string | Plain-text synopsis; maps to library `summary`. |
| `unitKind` | `SeriesUnitKind` | `volume` if all volumes, `chapter` if all chapters, otherwise `mixed`. |
| `cover` | string | Relative series thumbnail path. |
| `pageCount` | integer | `pages.length`, also the sum of all unit page counts. |
| `totalBytes` | integer | Sum of unique pack sizes plus series and unit covers. Excludes the JSON itself. |
| `packs` | `PackEntry[]` | Unique referenced files in first-use order. |
| `units` | `SeriesUnitEntry[]` | Nonempty list in ascending reading order. |
| `pages` | `PageEntry[]` | Logical pages in unit order. Physical pack offsets need not increase. |

### `SeriesMetadata`

All six fields may be absent or `null`. They also appear in series API summaries.

| Field | Type | Meaning |
| --- | --- | --- |
| `originalTitle?` | string | Title in the original language. |
| `status?` | string | `ongoing` or `completed`; not the reader's completion state. |
| `tags?` | string array | Ordered labels, not a comma-delimited string. |
| `defaultDirection?` | string | `rtl` or `ltr`. A device override wins. |
| `defaultLayout?` | string | `auto`, `single`, `double`, `vertical` or `webtoon`. Webtoon uses a continuous vertical layout. |
| `bangumiId?` | integer | Bangumi book subject ID. |

### `SeriesUnitEntry`

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | `<seriesSlug>/<slug>`. Stable key for progress and offline records. |
| `slug` | string | Unique within a series, e.g. `vol-12` or `ch-01-5`. |
| `kind` | `UnitKind` | `volume` or `chapter`, never `mixed`. Writers include it. If absent, a reader can inherit a pure series kind. A mixed series must specify every kind. |
| `title` | string | Full unit label, including any subtitle. |
| `number` | number | Printed number. May be zero or fractional, e.g. `101.5`. |
| `sortOrder` | number | Finite reading-order key. Independent of `number`. Use distinct keys for an explicit order. |
| `startPage` | integer | First index into `pages`. |
| `pageCount` | integer | Number of consecutive pages in this unit. |
| `cover?` | string | Relative unit thumbnail path, normally for volumes. |
| `coverBytes?` | integer | Thumbnail size in bytes. |
| `sourceHash?` | string | First 16 hex digits of a SHA-256 source fingerprint for append detection. Archives use file bytes. Directories use naturally sorted relative names, lengths and bytes. |

A fresh pure series uses numeric order. A fresh mixed scan puts volumes first, then chapters, each in numeric order, and assigns consecutive keys. When a new batch changes kind, extends a mixed series or would sort into existing units, its first key is `floor(maxSortOrder) + 1`. The remaining keys increase by one. Thus Ch. 1 can follow Vol. 12. Equal keys keep input order. The Worker breaks ties with `start_page`.

For local page `i`, use `pages[unit.startPage + i]`, where `0 <= i < unit.pageCount`. The reader follows this order across kinds. The detail screen groups results by kind for browsing only. Changing a sort key moves the entire page slice and updates its indexes. It does not move bytes or change a reader's unit-local page.

### `PackEntry`, `PageEntry` and `CropBox`

| Record | Field | Type | Meaning |
| --- | --- | --- | --- |
| `PackEntry` | `file` | string | Relative file name; matches `PageEntry.pack`. |
| | `bytes` | integer | Exact file size, at most 25,165,824. |
| `PageEntry` | `index` | integer | Position in the series `pages` array. |
| | `pack` | string | Name of the containing pack. |
| | `offset` | integer | First byte in that file. |
| | `length` | integer | Positive image byte count. `offset + length <= bytes`. |
| | `mime?` | string | `image/webp` (default), `image/avif`, `image/jpeg` or `image/png`. Each slice is independently decodable. |
| | `width` | integer | Display width in pixels after orientation and processing. |
| | `height` | integer | Display height in pixels. |
| | `isSpread` | boolean | True when width exceeds 1.15 times height. The spread planner can show it alone or split it on screen. |
| | `cropBox` | `CropBox` | Suggested artwork rectangle. Does not modify the stored image. |
| `CropBox` | `x` | number | Left edge divided by image width. |
| | `y` | number | Top edge divided by image height. |
| | `w` | number | Visible fraction of width. |
| | `h` | number | Visible fraction of height. |

Coordinates start at the top left. Values lie in `[0,1]`; `x + w` and `y + h` cannot exceed 1. `{ "x": 0, "y": 0, "w": 1, "h": 1 }` means no trim. Ingest stabilizes margins within a unit and keeps spreads and full-bleed pages intact.

### Worked example: one volume followed by two chapters

The names and sizes below are illustrative. The first pack holds the volume. The second holds two different image formats. The last chapter displays as 1.5 but sorts at 14. Its page is series index 2 and unit-local index 0. The two thumbnails account for the remaining 22,000 bytes.

```json
{
  "version": 1,
  "seriesSlug": "harbor",
  "title": "Harbor",
  "author": "A. Writer",
  "description": "A lighthouse keeper finds a map.",
  "originalTitle": "The Harbor",
  "status": "ongoing",
  "tags": ["Mystery"],
  "defaultDirection": "rtl",
  "defaultLayout": "auto",
  "bangumiId": null,
  "unitKind": "mixed",
  "cover": "cover.webp",
  "pageCount": 3,
  "totalBytes": 374000,
  "packs": [
    { "file": "pack-8267c479be.bin", "bytes": 192000 },
    { "file": "pack-23a7f162ce.bin", "bytes": 160000 }
  ],
  "units": [
    {
      "id": "harbor/vol-12", "slug": "vol-12", "kind": "volume", "title": "Vol. 12",
      "number": 12, "sortOrder": 12, "startPage": 0, "pageCount": 1,
      "cover": "unit-vol-12-cover.webp", "coverBytes": 10000, "sourceHash": "4a1d0c7ab137cf50"
    },
    {
      "id": "harbor/ch-01", "slug": "ch-01", "kind": "chapter", "title": "Ch. 1",
      "number": 1, "sortOrder": 13, "startPage": 1, "pageCount": 1
    },
    {
      "id": "harbor/ch-01-5", "slug": "ch-01-5", "kind": "chapter", "title": "Ch. 1.5",
      "number": 1.5, "sortOrder": 14, "startPage": 2, "pageCount": 1
    }
  ],
  "pages": [
    {
      "index": 0, "pack": "pack-8267c479be.bin", "offset": 0, "length": 192000,
      "mime": "image/webp", "width": 1200, "height": 1800, "isSpread": false,
      "cropBox": { "x": 0, "y": 0, "w": 1, "h": 1 }
    },
    {
      "index": 1, "pack": "pack-23a7f162ce.bin", "offset": 0, "length": 96000,
      "mime": "image/avif", "width": 1000, "height": 1500, "isSpread": false,
      "cropBox": { "x": 0.04, "y": 0.02, "w": 0.92, "h": 0.96 }
    },
    {
      "index": 2, "pack": "pack-23a7f162ce.bin", "offset": 96000, "length": 64000,
      "mime": "image/png", "width": 1800, "height": 1200, "isSpread": true,
      "cropBox": { "x": 0, "y": 0, "w": 1, "h": 1 }
    }
  ]
}
```

## Loading and offline protocol

`SeriesPageLoader` checks page URLs, the RAM pack cache and the shared persistent pack store before downloading. A cached blob must match the declared byte length. Requests for the same pack share an in-flight stream.

### Cold start at `offset <= 2 MiB`

```text
Reader                         App Worker                Assets Worker
  | GET /c/harbor/pack-...bin      |                           |
  |------------------------------>| verify JWT, forward GET   |
  |                               |-------------------------->|
  |<---------- 200 OK ------------|<---- body stream ---------|
  | response.body.getReader()     |                           |
  | read chunks into bytes[0..received)                       |
  | received >= offset + length:  |                           |
  |   create image Blob, decode, paint                        |
  |<------------- remaining bytes keep arriving --------------|
  | verify size, cache full pack  |                           |
```

A `ReadableStream` exposes the first complete image before the rest of a 24 MiB pack arrives. Sub-200 ms first paint is possible on a fast connection, not guaranteed. It depends on latency, the first slice size and decoding. Without a stream reader, the client waits for the full blob. An incomplete download never becomes a valid pack.

### Cold resume at `offset > 2 MiB`

For a visible page at offset 3,000,000 with length 50,000 in a 5,000,000-byte pack:

```text
Reader                         Worker / assets
  |-- Range: bytes=3000000-3049999 -->|
  |-- GET same pack, no Range ------->|  in parallel
  |<-- 206 Partial Content -----------|
  |    Content-Range: bytes 3000000-3049999/5000000
  |    decode this page immediately  |
  |<-- 200 OK, complete stream -------|  fill the cache
```

The first valid slice wins. The loader checks the partial length and, when supplied, `Content-Range`. If the Range fails or is ignored, the page remains queued on the full stream. The Worker can slice an uncompressed upstream `200` into a `206`; an unsatisfiable interval returns `416`. A jump more than 2 MiB ahead of received bytes can also trigger a Range. Prefetch alone does not. Redirects and authentication failures are not image data.

### One store for streaming and downloads

- The reader keeps a two-pack least-recently-used (LRU) cache in RAM. The page object URL cache has a weighted budget of 48: pages of at least 4,000,000 pixels cost 6 each; other pages cost 1. Active pages are exempt from eviction. It can prefetch the next pack within six pages of a pack boundary.
- The persistent store prefers the Origin Private File System (OPFS) and falls back to the Cache API. Both online reads and downloads use the same key, `<seriesSlug>/<packFile>`. A local hit uses `Blob.slice(offset, offset + length, mime)` without a pack request.
- IndexedDB `cached_packs` tracks size, backend and last use. `offline_manifests` stores the series snapshot; `offline_units` lists each saved unit's `packFiles`. Reference counting is derived from those lists. Removing one chapter does not delete another chapter's shared pack.
- Downloads, removals and eviction checks use a per-series Web Lock. When a new manifest changes a saved unit’s page slices, remove the saved series before downloading the new edition. Automatic eviction trims only unpinned packs, oldest first, to a 64 MiB budget. Browser storage quotas still apply. Offline records are snapshots; refresh downloads after republishing changed units.
- The service worker caches the app shell. It rejects unusable responses and uses manual redirects so an Access sign-in page cannot replace cached code. `/?reauth` bypasses the shell for sign-in.

## D1 and state ownership

The idempotent migrations `0001_init.sql`, `0003_favorites.sql` and `0004_progress_resets.sql` create the application tables and indexes. The deploy runner also maintains its migration ledger. D1 stores no image data.

```text
series.slug  1 ---- *  user_favorites.series_slug   PK (user_email, series_slug)
series.slug  1 ---- *  volumes.series_slug
volumes.id   1 ---- *  reading_progress.volume_id   PK (user_email, volume_id)
volumes.id   1 ---- *  progress_resets.volume_id    PK (user_email, volume_id)
```

| Table | Key and columns |
| --- | --- |
| `series` | Primary key `slug`. `title`, `author`, `description`, `original_title`, `status`, `tags_json` (serialized string array), `default_direction`, `default_layout`, `bangumi_id`; `cover_path`, `manifest_path`, `asset_shard` (default `a`), `unit_kind`, `unit_count`, `page_count`, `total_bytes`, `updated_at`. |
| `volumes` | One row per **unit**, including chapters. Primary key `id`; unique `(series_slug, slug)`. `title`, `unit_kind`, `volume_number` (real display number), `sort_order`, `start_page`, `page_count`, `total_bytes` (sum of page lengths), `cover_path`, `manifest_path`, `updated_at`. Indexed by series and sort order. |
| `reading_progress` | Primary key `(user_email, volume_id)`. `page_index`, `total_pages`, `reading_mode`, `spread_offset`, `crop_margins`, `version`, `updated_at`. Flags use 0/1. Indexed by user and most recent update. All four foreign keys in the diagram cascade on deletion. |
| `user_favorites` | Primary key `(user_email, series_slug)`, indexed by user and descending `created_at`. Deleting a series cascades to its favorites. |
| `progress_resets` | Last manual reset revision for each `(user_email, volume_id)`. Deleting the volume cascades to this table. |
| `_mangaroom_migrations` | Created by `deploy --migrate`. Primary key `name` identifies the SQL file. `applied_at` records its first application. Reapplying the schema does not reset catalog, progress or timestamps. |

`GET /api/me` returns the authenticated identity. `GET /api/library` returns the user, series with ordered units and the user's most recent unfinished unit per series, newest first. `GET /api/series/<slug>` returns one series with progress. In unit summaries, `volumeNumber` means `number` and `unitKind` means `kind` for both kinds.

Both series responses include `isFavorite`. `PUT /api/series/<slug>/favorite` accepts `{ favorite: boolean }`. `POST /api/series/<slug>/progress` accepts JSON `{ action: "mark-read" | "clear", volumeId?: string }`. Omit `volumeId` for a series-wide edit. `DELETE /api/volumes/<encoded-id>/progress` clears one unit. Both return `{ changes: [{ volumeId, revision, progress }] }` and increment the affected revisions even when no progress existed. All operations are scoped to the authenticated reader.

### Progress conflicts and sync

`GET` and `PUT /api/volumes/<encoded-id>/progress` address one unit, e.g. `harbor%2Fch-01`. A PUT supplies `pageIndex`, `totalPages`, `readingMode`, `spreadOffset`, `cropMargins`, a positive integer `version` and the `baseRevision` observed on the unit summary or progress GET (initially zero).

- A clear or mark-read increments the reader's unit revision in `progress_resets` in the same D1 batch as the progress change. A clear deletes the progress row but keeps this boundary. A queued write must match the current revision, even if its version or timestamp is newer.
- Within that revision, the SQL upsert accepts only a **higher** version than the stored row. The Worker clamps the page to the supplied nonempty range and stamps server time. The response includes `applied`, `stale`, `revision` and the current `progress` (null after a clear). The client reconciles stale writes with server state rather than replaying them across a reset. Missing units return 404.
- The reader saves changes to IndexedDB after a 180 ms debounce. It attempts cloud sync after 20 seconds idle or at most 60 seconds of continuous changes, and flushes on the last page, unit switch, reader close, document hide or `pagehide`. Offline changes stay queued for the verified reader.

### State ownership

| Owner | State and restore behavior |
| --- | --- |
| D1, per reader and unit | Resume `pageIndex` and `spreadOffset`; `version`, `totalPages` and `updatedAt` coordinate updates. Unit removal deletes its progress, not a sibling's. |
| Device `localStorage` | Layout, webtoon mode, direction, fit, app and reader themes, tap zones, controller bindings, crop, split spreads, corner indicator, transition card, wake lock and language. Device overrides win over series defaults. Progress carries `readingMode` and `cropMargins` snapshots, but the reader never imports them as device preferences. |
| Device IndexedDB | Catalog snapshots, local progress and pending writes are keyed by reader email. Reconnection verifies the reader before retrying their writes. Downloads and device preferences are shared. |
| Device OPFS or Cache API | Pack bytes, downloaded covers and manifest copies. These are not a backup. |

## Engine, private instance and export

Offline use trusts the last reader on an unlocked browser profile. Use separate profiles to isolate downloaded books. Online writes include the expected reader for a mismatch check; only the authenticated identity selects the D1 account.

The engine supplies code and format definitions. The private instance supplies `cloudflare.config.ts`, `cfbox.json`, `instance.json`, the editable library and the complete asset ledger. Do not put production bindings, credentials, ledgers or source books in the engine.

### `library/<slug>.json`

This is the editable publishing record, not the browser manifest. `publish` writes the following shape:

```json
{
  "slug": "harbor",
  "title": "Harbor",
  "originalTitle": "The Harbor",
  "author": "A. Writer",
  "summary": "A lighthouse keeper finds a map.",
  "status": "ongoing",
  "tags": ["Mystery"],
  "defaultDirection": "rtl",
  "defaultLayout": "auto",
  "bangumiId": null,
  "unitKind": "mixed",
  "preset": "digital",
  "passthrough": true,
  "coverUnit": "vol-12",
  "units": [
    { "slug": "vol-12", "kind": "volume", "title": "Vol. 12", "number": 12, "sortOrder": 12, "pageCount": 1 },
    { "slug": "ch-01", "kind": "chapter", "title": "Ch. 1", "number": 1, "sortOrder": 13, "pageCount": 1 },
    { "slug": "ch-01-5", "kind": "chapter", "title": "Ch. 1.5", "number": 1.5, "sortOrder": 14, "pageCount": 1 }
  ]
}
```

| Field | Type and use |
| --- | --- |
| `slug`, `title` | Required strings for sync. Slug must match the file and manifest. Title must not be blank. |
| `author`, `summary` | Strings. `summary` becomes manifest and D1 `description`. |
| `originalTitle`, `status`, `tags`, `defaultDirection`, `defaultLayout`, `bangumiId` | Same types and nullability as `SeriesMetadata` above. Missing keys leave the corresponding manifest fields alone. |
| `unitKind` | Derived series kind, not a conversion switch. |
| `preset`, `passthrough` | Next publish defaults: `digital`, `scan` or `webtoon`, and a boolean. They do not alter stored bytes on sync. |
| `coverUnit` | Unit slug recorded for the series cover. Editing it does not regenerate a thumbnail. |
| `units` | Array of unit summaries. `slug` identifies the unit; `kind`, `title`, `number` and `pageCount` describe it. `sortOrder` is the editable numeric key. Missing keys retain the existing order. Removing a JSON entry does not delete a unit. |

`sync-meta` overlays the supplied series metadata and unit sort keys by slug. It rebuilds `units`, `pages`, `startPage` and `index` in logical order. `--remote` checks the pack names and sizes against the ledger, passes **only** `manifest.json` to `cfbox sync --overlay`, and updates D1 metadata and unit order. No page decoding, encoding or pack upload is necessary.

`assets-manifest/c%2Fharbor.json` records the `/c/harbor/` prefix. Each ledger file contains `version`, `prefix`, `updatedAt` and a `files` object keyed by absolute asset paths. Each value contains `hash` and `size`. `cfbox` combines all prefixes for every deployment. Keep one complete ledger per assets Worker and one writer at a time. Preserve original books or full staged assets separately; hashes cannot restore missing bytes.

`export` validates pack sizes and page bounds, slices each image and writes one ZIP in STORE mode per unit, named `<seriesSlug>-<unitSlug>.cbz`. Pages use zero-padded numbers starting at `0001` and `.webp`, `.avif`, `.jpg` or `.png`. Generated `ComicInfo.xml` contains the series, title, volume or chapter number, writer, summary, genre and page count. This is lossless for the **stored page bytes**. It cannot reverse resizing, splitting or lossy encoding, or restore the original archive's filenames and extra files. See the [CLI reference](cli.md) for local and authenticated export examples.
