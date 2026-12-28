<script setup lang="ts">
import { activeDownload, downloadOffline } from "../lib/offline-download.ts";
import { useI18n } from "../lib/i18n.ts";
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import type { LibraryResponse, SeriesSummary, UnitSummary } from "../../shared/types.ts";
import { formatBytes } from "../lib/api.ts";
import { flushPendingProgressQueue, loadLibrary, pendingCount } from "../lib/progress-sync.ts";
import {
  detectStorageBackend,
  listCachedPacks,
  listOfflineUnits,
  listPendingProgress,
  removeSeriesOffline,
  removeUnitOffline,
  type CachedPackRecord,
  type OfflineUnitRecord,
  type StorageBackend,
} from "../lib/storage.ts";

const { t, formatPages, formatPacks, formatSeriesCount } = useI18n();

const offlineUnits = ref<OfflineUnitRecord[]>([]);
const cachedPacks = ref<CachedPackRecord[]>([]);
const library = ref<LibraryResponse | null>(null);
const backend = ref<StorageBackend>("opfs");
const syncing = ref(false);
const notice = ref<"downloadError" | "incompatibleDownload" | number | null>(null);

const orphans = computed(() => {
  const ids = new Set(library.value?.series.flatMap((s) => s.units.map((u) => u.id)));
  return offlineUnits.value.filter((u) => !ids.has(u.unitId));
});

const offlineById = computed(() => new Map(offlineUnits.value.map((u) => [u.unitId, u])));

const packBytesByKey = computed(() => new Map(cachedPacks.value.map((p) => [p.packKey, p.bytes])));

const deduplicatedOfflineBytes = computed(() => {
  const uniquePackKeys = new Set<string>();
  for (const unit of offlineUnits.value) {
    for (const packFile of unit.packFiles) {
      uniquePackKeys.add(`${unit.seriesSlug}/${packFile}`);
    }
  }
  let total = 0;
  for (const key of uniquePackKeys) {
    total += packBytesByKey.value.get(key) ?? 0;
  }
  return total;
});

const totalPackCacheBytes = computed(() => cachedPacks.value.reduce((sum, p) => sum + p.bytes, 0));

function seriesDeduplicatedBytes(seriesSlug: string): number {
  const uniquePacks = new Set<string>();
  for (const unit of offlineUnits.value) {
    if (unit.seriesSlug === seriesSlug) {
      for (const packFile of unit.packFiles) {
        uniquePacks.add(`${seriesSlug}/${packFile}`);
      }
    }
  }
  let sum = 0;
  for (const key of uniquePacks) {
    sum += packBytesByKey.value.get(key) ?? 0;
  }
  return sum;
}

function seriesOfflineCount(series: SeriesSummary): number {
  return series.units.filter((u) => offlineById.value.has(u.id)).length;
}

async function refresh() {
  const [units, packs, detected] = await Promise.all([
    listOfflineUnits(),
    listCachedPacks(),
    detectStorageBackend(),
  ]);
  offlineUnits.value = units.sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
  cachedPacks.value = packs;
  backend.value = detected;
  pendingCount.value = (await listPendingProgress()).length;
}

async function download(series: SeriesSummary, unit?: UnitSummary) {
  notice.value = null;
  notice.value = (await downloadOffline(series.slug, unit)) ?? null;
  await refresh();
}

async function handleRemoveSeries(seriesSlug: string) {
  if (activeDownload.value) return;
  await removeSeriesOffline(seriesSlug);
  await refresh();
}

async function handleRemoveUnit(unitId: string) {
  if (activeDownload.value) return;
  await removeUnitOffline(unitId);
  await refresh();
}

async function handleSyncNow() {
  syncing.value = true;
  try {
    const count = await flushPendingProgressQueue();
    await refresh();
    notice.value = count;
  } finally {
    syncing.value = false;
  }
}

onMounted(async () => {
  library.value = await loadLibrary().catch(() => null);
  await refresh();
});
</script>

<template>
  <div class="cache-view">
    <div class="header-row">
      <div>
        <h1>{{ t("storage") }}</h1>
        <p class="subtitle">
          {{ t("storageHint") }}
        </p>
      </div>
      <button
        v-if="pendingCount > 0"
        type="button"
        class="btn-primary"
        :disabled="syncing"
        @click="handleSyncNow"
      >
        {{ syncing ? t("syncing") : t("sync", { count: pendingCount }) }}
      </button>
    </div>

    <div v-if="notice !== null" class="notice" role="status">
      {{
        typeof notice === "string"
          ? t(notice)
          : pendingCount
            ? t("pendingSync", { count: pendingCount })
            : notice
              ? t("synced", { count: notice })
              : t("upToDate")
      }}
    </div>

    <section class="stats-grid" :aria-label="t('summary')">
      <div class="stat-card">
        <div class="stat-label">{{ t("savedUnits") }}</div>
        <div class="stat-value tabular" data-testid="offline-count">{{ offlineUnits.length }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">{{ t("pinned") }}</div>
        <div class="stat-value tabular" data-testid="offline-bytes">
          {{ formatBytes(deduplicatedOfflineBytes) }}
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-label">{{ t("cache") }}</div>
        <div class="stat-value tabular">
          {{ formatBytes(totalPackCacheBytes) }}
          <span class="stat-sub"
            >({{ formatPacks(cachedPacks.length) }} ·
            {{ backend === "opfs" ? "OPFS" : t("cacheBackend") }})</span
          >
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-label">{{ t("queued") }}</div>
        <div class="stat-value tabular" data-testid="pending-sync-count">{{ pendingCount }}</div>
      </div>
    </section>

    <section class="list-section" aria-labelledby="cached-list-heading">
      <h2 id="cached-list-heading">{{ t("manage") }}</h2>

      <ul v-if="orphans.length" class="unit-list">
        <li
          v-for="unit in orphans"
          :key="unit.unitId"
          class="unit-row"
          :data-cache-unit="unit.unitId"
        >
          <span>{{ unit.seriesTitle }} · {{ unit.unitTitle }}</span>
          <button
            type="button"
            class="btn-danger"
            :disabled="activeDownload !== null"
            @click="handleRemoveUnit(unit.unitId)"
          >
            {{ t("remove") }}
          </button>
        </li>
      </ul>
      <div v-if="!library?.series.length && !orphans.length" class="empty-state">
        {{ t("emptyLibrary") }}
      </div>

      <div v-if="library" class="series-groups">
        <article
          v-for="series in library.series"
          :key="series.slug"
          class="series-group"
          :data-cache-series="series.slug"
        >
          <div class="series-group-header">
            <div class="series-group-info">
              <RouterLink :to="`/series/${series.slug}`" class="series-group-title">
                {{ series.title }}
              </RouterLink>
              <div class="series-group-meta tabular">
                <span>
                  {{
                    t("savedUnitsCount", {
                      count: seriesOfflineCount(series),
                      units: formatSeriesCount(series),
                    })
                  }}
                </span>
                <span v-if="seriesDeduplicatedBytes(series.slug) > 0">
                  · {{ formatBytes(seriesDeduplicatedBytes(series.slug)) }}
                </span>
              </div>
            </div>

            <div class="series-group-actions">
              <button
                v-if="seriesOfflineCount(series) < series.units.length"
                type="button"
                class="btn-primary"
                :disabled="activeDownload !== null"
                @click="download(series)"
              >
                <template v-if="activeDownload?.key === `series:${series.slug}`">
                  {{ Math.round(activeDownload.fraction * 100) }}%
                </template>
                <template v-else>{{ t("downloadAll") }}</template>
              </button>
              <button
                v-if="seriesOfflineCount(series) > 0"
                type="button"
                class="btn-danger"
                :disabled="activeDownload !== null"
                @click="handleRemoveSeries(series.slug)"
              >
                {{ t("removeSeries") }}
              </button>
            </div>
          </div>

          <ul class="unit-list">
            <li
              v-for="unit in series.units"
              :key="unit.id"
              class="unit-row"
              :data-cache-unit="unit.id"
            >
              <div class="row-info">
                <RouterLink :to="`/read/${unit.seriesSlug}/${unit.slug}`" class="row-title">
                  {{ unit.title }}
                </RouterLink>
                <div class="row-meta tabular">
                  <span>{{ formatPages(unit.pageCount) }}</span>
                  <span>·</span>
                  <span>{{ formatBytes(unit.totalBytes) }}</span>
                  <span v-if="offlineById.has(unit.id)" class="cached-pill">
                    {{ t("saved") }} ·
                    {{ formatPacks(offlineById.get(unit.id)?.packFiles.length ?? 0) }}
                  </span>
                </div>
              </div>

              <div class="row-actions">
                <RouterLink :to="`/read/${unit.seriesSlug}/${unit.slug}`" class="open-link">
                  {{ t("read") }}
                </RouterLink>
                <button
                  v-if="!offlineById.has(unit.id)"
                  type="button"
                  :disabled="activeDownload !== null"
                  @click="download(series, unit)"
                >
                  <template v-if="activeDownload?.key === unit.id">
                    {{ Math.round(activeDownload.fraction * 100) }}%
                  </template>
                  <template v-else>{{ t("download") }}</template>
                </button>
                <button
                  v-else
                  type="button"
                  class="btn-danger"
                  :disabled="activeDownload !== null"
                  @click="handleRemoveUnit(unit.id)"
                >
                  {{ t("remove") }}
                </button>
              </div>
            </li>
          </ul>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cache-view {
  display: flex;
  flex-direction: column;
  gap: 1.75rem;
}

.header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.subtitle {
  margin: 0.35rem 0 0;
  color: var(--text-muted);
  max-inline-size: 68ch;
  font-size: 0.9rem;
}

.notice {
  padding: 0.7rem 1rem;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: 0.875rem;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding-block: 1.4rem;
  border-block: 1px solid var(--border);
  gap: 1.25rem;
}
@media (max-width: 700px) {
  .stats-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.stat-label {
  font-size: 0.83rem;
  color: var(--text-muted);
}

.stat-value {
  margin-top: 0.35rem;
  font-size: 1.4rem;
  letter-spacing: -0.025em;
  font-weight: 600;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35rem;
}

.stat-sub {
  letter-spacing: normal;
  font-size: 0.78rem;
  font-weight: 400;
  color: var(--text-muted);
}

.list-section {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.series-groups {
  display: flex;
  flex-direction: column;
  gap: 1.15rem;
}

.series-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.85rem;
  flex-wrap: wrap;
  padding-block: 1rem;
  border-bottom: 1px solid var(--border-subtle);
}

.series-group-title {
  font-size: 1.08rem;
  font-weight: 700;
}

.series-group-title:hover {
  text-decoration: underline;
}

.series-group-meta {
  margin-top: 0.15rem;
  font-size: 0.8rem;
  color: var(--text-muted);
}

.series-group-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.unit-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.unit-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.85rem;
  flex-wrap: wrap;
  padding-block: 0.85rem;
  border-bottom: 1px solid var(--border-subtle);
}

.unit-row:last-child {
  border-bottom: 0;
}

.row-info {
  min-inline-size: 0;
  flex: 1;
}

.row-title {
  font-size: 0.92rem;
  font-weight: 500;
}

.row-title:hover {
  text-decoration: underline;
}

.row-meta {
  margin-top: 0.18rem;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.45rem;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.cached-pill {
  padding: 0.08rem 0.45rem;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text);
  font-weight: 500;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.open-link {
  padding: 0.35rem 0.7rem;
  border-radius: 999px;
  font-size: 0.84rem;
}

.open-link:hover {
  background: var(--bg-subtle);
}

.row-actions button,
.series-group-actions button {
  font-size: 0.84rem;
}
@media (max-width: 540px) {
  .row-actions {
    gap: 0;
  }
  .row-actions button {
    padding-inline: 0.65rem;
  }
}
</style>
