<script setup lang="ts">
import { activeDownload, downloadOffline } from "../lib/offline-download.ts";
import { useI18n } from "../lib/i18n.ts";
import { computed, onUnmounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import type { SeriesSummary, UnitSummary } from "../../shared/types.ts";
import { isCompleted, latestUnfinished, progressPercent } from "../../shared/unit-progress.ts";
import ProgressMenu from "../components/ProgressMenu.vue";
import UnitActions from "../components/UnitActions.vue";
import { formatBytes, setFavorite } from "../lib/api.ts";
import { editProgress, loadSeries } from "../lib/progress-sync.ts";
import { useOfflineCovers } from "../lib/offline-covers.ts";
import { saveCachedFavorite, removeSeriesOffline, removeUnitOffline } from "../lib/storage.ts";

const { t, formatSeriesCount, formatPageProgress, formatPages } = useI18n();

const props = defineProps<{
  series: string;
}>();

const seriesData = ref<SeriesSummary | null>(null);
const loading = ref(true);
const error = ref<"seriesError" | "incompatibleDownload" | "downloadError" | "updateError" | null>(
  null,
);
const saving = ref(false);
const compact = matchMedia("(max-width: 720px)");
const mobile = ref(compact.matches);
const updateLayout = () => {
  mobile.value = compact.matches;
};
compact.addEventListener("change", updateLayout);
onUnmounted(() => compact.removeEventListener("change", updateLayout));
const { offlineUnits, offlineCoverUrls, refreshOfflineState } = useOfflineCovers(
  () => props.series,
);
const offlineIds = computed(() => new Set(offlineUnits.value.map((u) => u.unitId)));

const filters = ["all", "unread", "savedFilter"] as const;
const filter = ref<(typeof filters)[number]>("all");
const descending = ref(false);
const visibleUnits = computed(() => {
  const units = (seriesData.value?.units ?? []).filter((unit) => {
    if (filter.value === "unread") return !isCompleted(unit);
    if (filter.value === "savedFilter") return offlineIds.value.has(unit.id);
    return true;
  });
  return descending.value ? units.reverse() : units;
});

const volumes = computed(() => visibleUnits.value.filter((u) => u.unitKind === "volume"));
const chapters = computed(() => visibleUnits.value.filter((u) => u.unitKind === "chapter"));
const mixed = computed(() => seriesData.value?.unitKind === "mixed");

const allUnitsOffline = computed(() => {
  if (!seriesData.value || seriesData.value.units.length === 0) return false;
  return seriesData.value.units.every((u) => offlineIds.value.has(u.id));
});

const seriesOfflineCount = computed(() => {
  if (!seriesData.value) return 0;
  return seriesData.value.units.filter((u) => offlineIds.value.has(u.id)).length;
});

const resumeTarget = computed<{ unit: UnitSummary; isResume: boolean } | null>(() => {
  if (!seriesData.value || seriesData.value.units.length === 0) return null;
  const units = seriesData.value.units;
  const latest = latestUnfinished(units);
  return { unit: latest ?? units.find((u) => !isCompleted(u)) ?? units[0], isResume: !!latest };
});

async function saveChange(change: () => Promise<void>) {
  if (saving.value) return;
  saving.value = true;
  error.value = null;
  try {
    await change();
  } catch {
    error.value = "updateError";
  } finally {
    saving.value = false;
  }
}

function toggleFavorite() {
  const series = seriesData.value!;
  return saveChange(async () => {
    const { favorite } = await setFavorite(series.slug, !series.isFavorite);
    series.isFavorite = favorite;
    void saveCachedFavorite(series.slug, favorite).catch(() => {});
  });
}

function changeProgress(action: "mark-read" | "clear", unit?: UnitSummary) {
  const series = seriesData.value!;
  if (!unit && action === "clear" && !window.confirm(t("confirmClear", { title: series.title })))
    return;
  return saveChange(() => editProgress(series, action, unit));
}

async function download(unit?: UnitSummary) {
  const slug = props.series;
  error.value = null;
  const failure = await downloadOffline(slug, unit);
  if (failure && props.series === slug) error.value = failure;
  await refreshOfflineState();
}

async function remove(unitId?: string) {
  if (activeDownload.value) return;
  if (unitId) await removeUnitOffline(unitId);
  else await removeSeriesOffline(props.series);
  await refreshOfflineState();
}

function seriesCoverSrc(): string {
  return offlineCoverUrls.value[props.series] ?? seriesData.value?.coverPath ?? "";
}

function unitCoverSrc(unit: UnitSummary): string {
  return offlineCoverUrls.value[unit.id] ?? offlineCoverUrls.value[props.series] ?? unit.coverPath;
}

watch(
  () => props.series,
  async (slug, _, cleanup) => {
    let active = true;
    cleanup(() => {
      active = false;
    });
    seriesData.value = null;
    loading.value = true;
    error.value = null;
    void refreshOfflineState().catch(() => {});
    try {
      const data = await loadSeries(slug);
      if (active) seriesData.value = data;
    } catch {
      if (active) error.value = "seriesError";
    } finally {
      if (active) loading.value = false;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="series-view">
    <nav class="breadcrumb" :aria-label="t('breadcrumb')">
      <RouterLink to="/" class="back-link">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M15 18l-6-6 6-6"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>{{ t("library") }}</span>
      </RouterLink>
    </nav>

    <div v-if="loading && !seriesData" class="empty-state">{{ t("loadingSeries") }}</div>
    <div v-else-if="error && !seriesData" class="empty-state error" role="alert">
      {{ t(error) }}
    </div>

    <template v-else-if="seriesData">
      <div v-if="error" class="inline-notice" role="alert">{{ t(error) }}</div>

      <header class="series-hero" :data-unit-kind="seriesData.unitKind">
        <img :src="seriesCoverSrc()" class="hero-backdrop" alt="" decoding="async" />
        <img
          fetchpriority="high"
          :src="seriesCoverSrc()"
          :alt="seriesData.title"
          class="hero-cover"
          loading="eager"
          decoding="async"
        />

        <div class="hero-body">
          <div class="hero-heading">
            <h1>{{ seriesData.title }}</h1>
            <p v-if="seriesData.originalTitle" class="hero-original">
              {{ seriesData.originalTitle }}
            </p>
            <p v-if="seriesData.author" class="hero-author">{{ seriesData.author }}</p>
          </div>

          <div v-if="seriesData.status || seriesData.tags?.length" class="hero-labels">
            <span v-if="seriesData.status" class="hero-status">{{ t(seriesData.status) }}</span>
            <span v-for="tag in seriesData.tags?.slice(0, 4)" :key="tag">{{ tag }}</span>
          </div>

          <p v-if="seriesData.description" class="hero-desc">{{ seriesData.description }}</p>

          <div class="hero-stats tabular">
            <span>
              {{ formatSeriesCount(seriesData) }}
            </span>
            <span>·</span>
            <span>{{ formatPages(seriesData.pageCount) }}</span>
            <span>·</span>
            <span>{{ formatBytes(seriesData.totalBytes) }}</span>
          </div>

          <div class="hero-actions">
            <RouterLink
              v-if="resumeTarget"
              :to="`/read/${seriesData.slug}/${resumeTarget.unit.slug}${isCompleted(resumeTarget.unit) ? '?start=1' : ''}`"
              class="btn-primary cta-link"
              data-testid="series-primary-cta"
            >
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <path d="M4 2L14 8L4 14Z" fill="currentColor" />
              </svg>
              {{
                t(
                  resumeTarget.isResume
                    ? mobile
                      ? "resume"
                      : "continueReading"
                    : mobile
                      ? "start"
                      : "startReading",
                )
              }}
            </RouterLink>

            <div class="series-controls">
              <button
                type="button"
                class="favorite-btn"
                :disabled="saving"
                :aria-pressed="!!seriesData.isFavorite"
                @click="toggleFavorite"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linejoin="round"
                  :fill="seriesData.isFavorite ? 'currentColor' : 'none'"
                  aria-hidden="true"
                >
                  <path
                    d="m12 2.7 2.9 6 6.6.9-4.8 4.7 1.2 6.6-5.9-3.1-5.9 3.1 1.2-6.6-4.8-4.7 6.6-.9Z"
                  />
                </svg>
                {{ t("favorite") }}
              </button>
              <ProgressMenu
                v-if="seriesData.units.length"
                :units="seriesData.units"
                :disabled="saving"
                @select="changeProgress"
              />
            </div>
            <button
              v-if="!allUnitsOffline"
              type="button"
              class="offline-series-btn"
              :disabled="activeDownload !== null"
              data-testid="download-series-btn"
              @click="download()"
            >
              <template v-if="activeDownload?.key === `series:${seriesData.slug}`">
                {{ t("downloading", { percent: Math.round(activeDownload.fraction * 100) }) }}
              </template>
              <template v-else>
                {{
                  seriesOfflineCount > 0
                    ? t("downloadRemaining", {
                        count: seriesData.units.length - seriesOfflineCount,
                      })
                    : t("downloadSeries")
                }}
              </template>
            </button>

            <button
              v-else
              type="button"
              class="btn-danger offline-series-btn"
              data-testid="remove-series-offline-btn"
              :disabled="activeDownload !== null"
              @click="remove()"
            >
              {{ t("removeSaved") }}
            </button>
          </div>
        </div>
      </header>

      <section class="units-section" aria-labelledby="units-heading">
        <div class="units-header">
          <h2 id="units-heading">
            {{
              t(
                mixed
                  ? "contents"
                  : seriesData.unitKind === "volume"
                    ? "volumeList"
                    : "chapterList",
              )
            }}
          </h2>
          <span v-if="seriesOfflineCount > 0" class="offline-counter tabular">
            {{ t("savedRatio", { count: seriesOfflineCount, total: seriesData.units.length }) }}
          </span>
        </div>
        <div class="library-toolbar" role="group" :aria-label="t('filters')">
          <div class="filters">
            <button
              v-for="option in filters"
              :key="option"
              type="button"
              :aria-pressed="filter === option"
              @click="filter = option"
            >
              {{ t(option) }}
            </button>
          </div>
          <button
            type="button"
            class="sort-toggle"
            data-testid="unit-sort"
            @click="descending = !descending"
          >
            {{ t(descending ? "desc" : "asc") }}
          </button>
        </div>
        <p v-if="!visibleUnits.length" role="status" class="empty-state">
          {{
            t(filter === "savedFilter" ? "noneSaved" : filter === "unread" ? "caughtUp" : "noUnits")
          }}
        </p>

        <h3 v-if="mixed && volumes.length">{{ t("mixedVolumes") }}</h3>
        <div v-if="volumes.length" class="volume-grid">
          <article
            v-for="(unit, i) in volumes"
            :key="unit.id"
            class="volume-card"
            :class="{ 'is-completed': isCompleted(unit) }"
            :data-unit-id="unit.id"
            :data-volume-id="unit.id"
          >
            <RouterLink :to="`/read/${unit.seriesSlug}/${unit.slug}`" class="volume-link">
              <div class="cover-wrap">
                <img
                  :src="unitCoverSrc(unit)"
                  :alt="`${seriesData.title} ${unit.title}`"
                  class="cover-img"
                  :loading="i < 5 ? 'eager' : 'lazy'"
                  decoding="async"
                />
                <span
                  v-if="offlineIds.has(unit.id)"
                  class="offline-badge"
                  data-testid="offline-badge"
                  role="img"
                  :aria-label="t('saved')"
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
                <div v-if="unit.progress && !isCompleted(unit)" class="cover-progress-wrap">
                  <progress
                    class="mr-progress cover-progress"
                    :value="progressPercent(unit)"
                    max="100"
                    :aria-label="t('progress', { title: unit.title })"
                  ></progress>
                </div>
              </div>
              <div class="volume-title">{{ unit.title }}</div>
            </RouterLink>

            <div class="volume-footer">
              <RouterLink :to="`/read/${unit.seriesSlug}/${unit.slug}`" class="volume-meta-link">
                <div class="volume-sub tabular">
                  <span v-if="isCompleted(unit)" class="status-read">{{
                    t("finishedReading")
                  }}</span>
                  <span v-else-if="unit.progress">
                    {{ formatPageProgress(unit.progress.pageIndex + 1, unit.pageCount) }}
                  </span>
                  <span v-else
                    >{{ formatPages(unit.pageCount) }} · {{ formatBytes(unit.totalBytes) }}</span
                  >
                </div>
              </RouterLink>

              <UnitActions
                :unit="unit"
                :saved="offlineIds.has(unit.id)"
                :busy="activeDownload !== null"
                :fraction="activeDownload?.key === unit.id ? activeDownload.fraction : undefined"
                :saving="saving"
                @download="download"
                @remove="remove"
                @select="changeProgress"
              />
            </div>
          </article>
        </div>
        <h3 v-if="mixed && chapters.length">{{ t("mixedChapters") }}</h3>
        <ul v-if="chapters.length" class="chapter-list">
          <li
            v-for="unit in chapters"
            :key="unit.id"
            class="chapter-row"
            :class="{ 'is-completed': isCompleted(unit) }"
            :data-unit-id="unit.id"
            :data-volume-id="unit.id"
          >
            <RouterLink :to="`/read/${unit.seriesSlug}/${unit.slug}`" class="chapter-link">
              <div class="chapter-main">
                <span class="chapter-title">{{ unit.title }}</span>
                <span class="chapter-meta tabular">
                  <span>{{ formatPages(unit.pageCount) }}</span>
                  <template v-if="isCompleted(unit)">
                    <span>·</span>
                    <span class="status-read">{{ t("finishedReading") }}</span>
                  </template>
                  <template v-else-if="unit.progress">
                    <span>·</span>
                    <span class="status-reading">
                      {{ formatPageProgress(unit.progress.pageIndex + 1, unit.pageCount) }}
                    </span>
                  </template>
                </span>
              </div>

              <progress
                v-if="unit.progress && !isCompleted(unit)"
                class="mr-progress chapter-progress"
                :value="progressPercent(unit)"
                max="100"
                :aria-label="t('progress', { title: unit.title })"
              ></progress>
            </RouterLink>

            <div class="chapter-actions">
              <UnitActions
                :unit="unit"
                :saved="offlineIds.has(unit.id)"
                :busy="activeDownload !== null"
                :fraction="activeDownload?.key === unit.id ? activeDownload.fraction : undefined"
                :saving="saving"
                @download="download"
                @remove="remove"
                @select="changeProgress"
              />
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.series-view {
  isolation: isolate;
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.breadcrumb {
  display: flex;
  align-items: center;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: var(--text-muted);
  font-size: 0.9rem;
  font-weight: 500;
  padding: 0.25rem 0.45rem 0.25rem 0.15rem;
  border-radius: var(--radius-sm);
}

.back-link:hover {
  color: var(--text);
  background: var(--bg-hover);
}

/* Series Header */
.series-hero {
  display: grid;
  grid-template-columns: clamp(9rem, 17vw, 12.5rem) minmax(0, 1fr);
  gap: clamp(1.25rem, 3.5vw, 3rem);
  align-items: center;
  padding-block: 0.75rem 1.25rem;
  position: relative;
}

.hero-backdrop {
  position: absolute;
  inset: 0 auto auto 0;
  z-index: -1;
  inline-size: min(90%, 40rem);
  block-size: 100%;
  object-fit: cover;
  opacity: var(--wash);
  filter: blur(55px);
  pointer-events: none;
}

@media (max-width: 520px) {
  .series-hero {
    grid-template-columns: 31% minmax(0, 1fr);
    gap: 0.95rem;
    align-items: start;
  }
}

.hero-cover {
  inline-size: 100%;
}

.hero-body {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  min-inline-size: 0;
}

.hero-heading h1 {
  font-size: clamp(1.35rem, 1rem + 1.7vw, 2.45rem);
  line-height: 1.18;
}

.hero-original,
.hero-author {
  margin: 0.2rem 0 0;
  color: var(--text-muted);
  font-size: 0.9rem;
}

.hero-original {
  font-size: 0.85rem;
}

.hero-labels {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  color: var(--text-muted);
  font-size: 0.75rem;
}

.hero-labels span {
  padding: 0.1rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 999px;
}

.hero-labels .hero-status {
  color: var(--text);
  background: var(--bg-hover);
  border-color: transparent;
}

.hero-desc {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  margin: 0;
  color: var(--text-muted);
  font-size: 0.9rem;
  line-height: 1.5;
  max-inline-size: 62ch;
}

.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.2rem 0.4rem;
  font-size: 0.8rem;
  color: var(--text-muted);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  margin-top: 0.25rem;
}

.cta-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: max(2.4rem, var(--target-size));
  padding: 0.48rem 1.15rem;
  border-radius: 999px;
  gap: 0.45rem;
  font-size: 0.9rem;
}

.series-controls {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.favorite-btn {
  min-block-size: max(2.4rem, var(--target-size));
  background: var(--bg-glass);
}

.favorite-btn[aria-pressed="true"] {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: transparent;
}

.offline-series-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}
.offline-series-btn {
  background: var(--bg-glass);
  min-block-size: max(2.4rem, var(--target-size));
}

@media (max-width: 720px) {
  .series-view {
    margin-top: -1rem;
    gap: 0.75rem;
    padding-bottom: calc(4rem + env(safe-area-inset-bottom, 0px));
  }
  .cta-link {
    position: fixed;
    bottom: calc(1.1rem + env(safe-area-inset-bottom, 0px));
    right: max(1rem, env(safe-area-inset-right, 0px));
    z-index: 10;
    min-block-size: 3rem;
    padding-inline: 1.35rem;
    box-shadow: var(--float-shadow);
  }
  .series-hero {
    padding-block: 0 0.4rem;
  }
  .hero-body {
    gap: 0.5rem;
  }
  .hero-desc {
    font-size: 0.835rem;
  }
  .offline-series-btn {
    font-size: 0.83rem;
    padding-inline: 0.5rem;
  }
}

.library-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sort-toggle {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 0.85rem;
  padding-inline-end: 0.25rem;
}
@media (max-width: 375px) {
  .library-toolbar button {
    padding-inline: 0.45rem;
    font-size: 0.8rem;
  }
}

/* Section header */
.units-section {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.units-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
}

@media (max-width: 720px) {
  .units-section {
    gap: 0.8rem;
  }
  .units-header h2 {
    font-size: 1.2rem;
  }
}

.offline-counter {
  font-size: 0.82rem;
  color: var(--text-muted);
}

.volume-card {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-inline-size: 0;
}

.volume-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0;
}

.volume-meta-link {
  min-inline-size: 0;
  flex: 1;
}

.volume-title {
  margin-top: 0.65rem;
  font-size: 0.93rem;
  font-weight: 600;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.volume-sub {
  font-size: 0.76rem;
  color: var(--text-muted);
}

.chapter-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
}

.chapter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  margin-inline: -0.5rem;
  border-bottom: 1px solid var(--border-subtle);
  transition: background-color 120ms ease-out;
}

.chapter-row:last-child {
  border-bottom: 0;
}

.chapter-row:hover {
  background: var(--bg-subtle);
}

/* Defer layout/paint for off-screen rows in 100-300 chapter lists (above-the-fold untouched) */
.chapter-row:nth-child(n + 16) {
  content-visibility: auto;
  contain-intrinsic-size: auto none auto 56px;
}

.is-completed .volume-title,
.chapter-row.is-completed .chapter-title {
  color: var(--text-muted);
}

.chapter-link {
  flex: 1;
  min-inline-size: 0;
  padding: 0.65rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.chapter-main {
  display: flex;
  flex-direction: column;
  gap: 0.14rem;
  min-inline-size: 0;
}

.chapter-title {
  font-size: 0.92rem;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chapter-meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.77rem;
  color: var(--text-muted);
}

.status-read {
  color: var(--text-muted);
}

.status-reading {
  color: var(--text);
}

.chapter-progress {
  max-inline-size: 12rem;
  block-size: 3px;
}

.chapter-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}
</style>
