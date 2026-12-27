<script setup lang="ts">
import { useI18n } from "../lib/i18n.ts";
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink } from "vue-router";
import type {
  ContinueReadingItem,
  LibraryResponse,
  ReadingProgress,
  SeriesSummary,
  UnitSummary,
} from "../../shared/types.ts";
import { isCompleted, progressPercent } from "../lib/unit-progress.ts";
import { fetchLibrary } from "../lib/api.ts";
import {
  getCachedLibrary,
  listLocalProgress,
  listOfflineUnits,
  readOfflineAssetBlob,
  saveCachedLibrary,
  type OfflineUnitRecord,
} from "../lib/storage.ts";

const { t, formatSeriesCount, formatPageProgress } = useI18n();

const library = ref<LibraryResponse | null>(null);
const loading = ref(true);
const failed = ref(false);
const offlineUnits = ref<OfflineUnitRecord[]>([]);
const offlineCoverUrls = ref<Record<string, string>>({});

const query = ref("");
const sort = ref<"title" | "recent" | "unread">("title");
const shelf = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase();
  return (library.value?.series ?? [])
    .filter(
      (s) =>
        !needle || [s.title, s.author].some((field) => field.toLocaleLowerCase().includes(needle)),
    )
    .map((series) => {
      let unread = 0;
      let recent = "";
      for (const unit of series.units) {
        if (!isCompleted(unit)) unread++;
        if (unit.progress && unit.progress.updatedAt > recent) recent = unit.progress.updatedAt;
      }
      return { series, unread, recent };
    })
    .sort((a, b) => {
      const byTitle = a.series.title.localeCompare(b.series.title);
      if (sort.value === "unread") return b.unread - a.unread || byTitle;
      if (sort.value === "recent")
        return (
          b.recent.localeCompare(a.recent) ||
          b.series.updatedAt.localeCompare(a.series.updatedAt) ||
          byTitle
        );
      return byTitle;
    });
});

function mergeLocalProgress(data: LibraryResponse, locals: ReadingProgress[]): LibraryResponse {
  const byUnit = new Map(locals.map((p) => [p.volumeId, p]));

  const series = data.series.map((s) => ({
    ...s,
    units: s.units.map((u) => {
      const local = byUnit.get(u.id);
      const best =
        local && (!u.progress || local.version > u.progress.version) ? local : u.progress;
      return { ...u, progress: best };
    }),
  }));

  const continueItems: ContinueReadingItem[] = [];
  for (const s of series) {
    for (const u of s.units) {
      if (u.progress && !isCompleted(u)) {
        continueItems.push({
          seriesSlug: s.slug,
          seriesTitle: s.title,
          seriesCoverPath: s.coverPath,
          unitKind: u.unitKind,
          unit: u,
        });
      }
    }
  }
  continueItems.sort((a, b) =>
    (b.unit.progress?.updatedAt ?? "").localeCompare(a.unit.progress?.updatedAt ?? ""),
  );

  return { ...data, series, continueReading: continueItems };
}

const offlineCountBySeries = computed(() => {
  const map = new Map<string, number>();
  for (const u of offlineUnits.value) {
    map.set(u.seriesSlug, (map.get(u.seriesSlug) ?? 0) + 1);
  }
  return map;
});

async function refreshOfflineState() {
  const records = await listOfflineUnits();
  offlineUnits.value = records;

  for (const url of Object.values(offlineCoverUrls.value)) {
    URL.revokeObjectURL(url);
  }

  const nextCovers: Record<string, string> = {};
  const seenSeries = new Set<string>();
  for (const rec of records) {
    if (!seenSeries.has(rec.seriesSlug)) {
      seenSeries.add(rec.seriesSlug);
      const seriesBlob = await readOfflineAssetBlob(rec.seriesSlug, "cover.webp");
      if (seriesBlob) {
        nextCovers[`series:${rec.seriesSlug}`] = URL.createObjectURL(seriesBlob);
      }
    }
    if (rec.coverRelPath && rec.coverRelPath !== "cover.webp") {
      const unitBlob = await readOfflineAssetBlob(rec.seriesSlug, rec.coverRelPath);
      if (unitBlob) {
        nextCovers[`unit:${rec.unitId}`] = URL.createObjectURL(unitBlob);
      }
    }
  }
  offlineCoverUrls.value = nextCovers;
}

async function loadLibrary() {
  loading.value = true;
  failed.value = false;
  try {
    const [locals] = await Promise.all([listLocalProgress(), refreshOfflineState()]);
    try {
      const remote = await fetchLibrary();
      await saveCachedLibrary(remote);
      library.value = mergeLocalProgress(remote, locals);
    } catch (err) {
      const cached = await getCachedLibrary();
      if (cached) {
        library.value = mergeLocalProgress(cached, locals);
      } else {
        throw err;
      }
    }
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

function seriesCoverSrc(series: SeriesSummary): string {
  return offlineCoverUrls.value[`series:${series.slug}`] ?? series.coverPath;
}

function continueCoverSrc(item: ContinueReadingItem): string {
  return (
    offlineCoverUrls.value[`unit:${item.unit.id}`] ??
    offlineCoverUrls.value[`series:${item.seriesSlug}`] ??
    item.unit.coverPath
  );
}

function seriesProgressPercent(series: SeriesSummary): number {
  if (series.pageCount <= 0) return 0;
  let readPages = 0;
  for (const unit of series.units) {
    if (unit.progress && unit.pageCount > 0) {
      readPages += Math.min(unit.pageCount, unit.progress.pageIndex + 1);
    }
  }
  return Math.min(100, Math.round((readPages / series.pageCount) * 100));
}

function compactUnitLabel(unit: UnitSummary): string {
  const short = unit.title.split("—")[0]?.trim();
  if (short) return short;
  return t(unit.unitKind === "chapter" ? "chapterNumber" : "volumeNumber", {
    number: unit.volumeNumber,
  });
}

onMounted(() => {
  void loadLibrary();
});

onUnmounted(() => {
  for (const url of Object.values(offlineCoverUrls.value)) {
    URL.revokeObjectURL(url);
  }
});
</script>

<template>
  <div class="bookshelf">
    <div v-if="loading && !library" class="empty-state">{{ t("loadingLibrary") }}</div>
    <div v-else-if="failed && !library" class="empty-state error" role="alert">
      {{ t("libraryError") }}
    </div>

    <template v-else-if="library">
      <section
        v-if="library.continueReading.length > 0"
        class="section"
        aria-labelledby="continue-heading"
      >
        <div class="section-header">
          <h2 id="continue-heading">{{ t("continueReading") }}</h2>
        </div>

        <div class="snap-strip" role="region" aria-labelledby="continue-heading">
          <RouterLink
            v-for="(item, i) in library.continueReading"
            :key="item.unit.id"
            :to="`/read/${item.unit.seriesSlug}/${item.unit.slug}`"
            class="continue-card"
            :data-continue-unit="item.unit.id"
          >
            <img
              :src="continueCoverSrc(item)"
              :alt="`${item.seriesTitle} ${item.unit.title}`"
              class="continue-cover"
              :loading="i < 4 ? 'eager' : 'lazy'"
              decoding="async"
            />
            <div class="continue-meta">
              <div class="continue-series">{{ item.seriesTitle }}</div>
              <div class="continue-title">{{ compactUnitLabel(item.unit) }}</div>
              <div class="continue-stats tabular">
                {{
                  formatPageProgress((item.unit.progress?.pageIndex ?? 0) + 1, item.unit.pageCount)
                }}
              </div>
              <progress
                class="mr-progress"
                :value="progressPercent(item.unit)"
                max="100"
                :aria-label="t('progress', { title: item.seriesTitle })"
              ></progress>
            </div>
          </RouterLink>
        </div>
      </section>

      <section class="section" aria-labelledby="library-heading">
        <div class="section-header">
          <div class="library-heading">
            <h1 id="library-heading">{{ t("library") }}</h1>
            <span class="tabular">{{ t("seriesCount", { count: shelf.length }) }}</span>
            <RouterLink v-if="offlineUnits.length" to="/cache" class="tabular">
              {{ t("offlineCount", { count: offlineUnits.length }) }}
            </RouterLink>
          </div>

          <search v-if="library.series.length" class="library-toolbar">
            <svg
              width="17"
              height="17"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              aria-hidden="true"
            >
              <circle cx="8.5" cy="8.5" r="6" />
              <path d="m13 13 5 5" stroke-linecap="round" />
            </svg>
            <input
              v-model="query"
              type="search"
              :placeholder="t('searchHint')"
              :aria-label="t('search')"
              data-testid="shelf-search"
            />
            <select v-model="sort" :aria-label="t('sort')" data-testid="shelf-sort">
              <option value="title">{{ t("title") }}</option>
              <option value="recent">{{ t("recent") }}</option>
              <option value="unread">{{ t("unread") }}</option>
            </select>
          </search>
        </div>

        <div v-if="library.series.length === 0" class="empty-state">
          {{ t("emptyLibrary") }}
        </div>

        <p v-else-if="!shelf.length" role="status" class="empty-state">{{ t("noMatch") }}</p>
        <div v-else class="series-grid">
          <article
            v-for="({ series, unread }, i) in shelf"
            :key="series.slug"
            class="series-card"
            :data-series-slug="series.slug"
          >
            <RouterLink :to="`/series/${series.slug}`" class="series-link">
              <div class="cover-wrap">
                <img
                  :src="seriesCoverSrc(series)"
                  :alt="series.title"
                  class="cover-img"
                  :loading="i < 6 ? 'eager' : 'lazy'"
                  decoding="async"
                />

                <span v-if="unread" class="unread-pill tabular" data-testid="unread-badge">
                  <span aria-hidden="true">{{ unread }}</span
                  ><span class="sr-only">{{ t("unreadCount", { count: unread }) }}</span>
                </span>

                <span
                  v-if="(offlineCountBySeries.get(series.slug) ?? 0) > 0"
                  class="offline-badge"
                  data-testid="series-offline-badge"
                  role="img"
                  :aria-label="
                    t('offlineCount', { count: offlineCountBySeries.get(series.slug) ?? 0 })
                  "
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                    <path
                      d="M3.2 8.4 6.5 11.6 13 4.8"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </span>

                <div v-if="seriesProgressPercent(series) > 0" class="cover-progress-wrap">
                  <progress
                    class="mr-progress cover-progress"
                    :value="seriesProgressPercent(series)"
                    max="100"
                    :aria-label="t('progress', { title: series.title })"
                  ></progress>
                </div>
              </div>

              <div class="series-card-meta">
                <h2 class="series-card-title">{{ series.title }}</h2>
                <p class="series-card-author">
                  {{ formatSeriesCount(series, true)
                  }}<template v-if="series.author"> · {{ series.author }}</template>
                </p>
              </div>
            </RouterLink>
          </article>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.bookshelf,
.section,
.series-link,
.continue-meta {
  display: flex;
  flex-direction: column;
}
.bookshelf {
  gap: 2rem;
}
.section {
  gap: 1.5rem;
}
.section:first-child:not(:last-child) {
  gap: 0.5rem;
  border-bottom: 1px solid var(--border);
  padding-block-end: 0.6rem;
}
.section-header,
.library-heading {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
}
.section-header {
  justify-content: space-between;
}
.library-heading {
  align-items: baseline;
  color: var(--text-muted);
  font-size: 0.875rem;
}
.library-heading a:hover {
  color: var(--text);
}
h1 {
  color: var(--text);
}
.snap-strip {
  display: flex;
  gap: 2.25rem;
  overflow-x: auto;
  margin-inline: -1rem;
  padding: 1rem 1rem 1.5rem;
  scroll-padding-inline: 1rem;
  scroll-snap-type: x proximity;
  scrollbar-width: thin;
}
.continue-card {
  flex: 0 0 min(16rem, 75vw);
  scroll-snap-align: start;
  display: flex;
  align-items: center;
  gap: 1rem;
  min-inline-size: 0;
}
.continue-cover {
  inline-size: 4.5rem;
  flex-shrink: 0;
}
.continue-meta {
  min-inline-size: 0;
  flex: 1;
  gap: 0.2rem;
}
.continue-series,
.continue-title,
.series-card-author {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.continue-series {
  font-weight: 600;
  letter-spacing: -0.015em;
}
.continue-title,
.continue-stats,
.series-card-author {
  font-size: 0.82rem;
  color: var(--text-muted);
}
.continue-stats {
  margin-top: 0.35rem;
  font-size: 0.75rem;
}
.continue-meta progress {
  margin-top: 0.25rem;
}
.library-toolbar {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  position: relative;
  color: var(--text-muted);
}
.library-toolbar svg {
  position: absolute;
  left: 0.85rem;
  pointer-events: none;
}
.library-toolbar input,
.library-toolbar select {
  appearance: auto;
  min-block-size: max(2.4rem, var(--target-size));
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  font-size: 0.9rem;
  color: var(--text);
}
.library-toolbar input {
  min-inline-size: 0;
  inline-size: 16rem;
  flex: 1;
  padding-inline: 2.35rem 0.9rem;
}
.library-toolbar input::placeholder {
  color: var(--text-muted);
}
.library-toolbar select {
  padding-inline: 0.8rem 0.5rem;
  cursor: pointer;
}
@media (max-width: 760px) {
  .library-toolbar {
    inline-size: 100%;
  }
  .library-toolbar input {
    font-size: 1rem;
  }
  .section {
    gap: 1.25rem;
  }
  .bookshelf {
    gap: 1.5rem;
  }
}
.series-card {
  min-inline-size: 0;
}
.series-link {
  gap: 0.8rem;
}
.series-card-title {
  font-size: 0.98rem;
  letter-spacing: -0.01em;
  font-weight: 600;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.series-card-author {
  margin: 0.22rem 0 0;
}
</style>
