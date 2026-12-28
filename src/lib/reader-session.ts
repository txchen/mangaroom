import { computed, nextTick, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { toSyncReadingMode } from "../../shared/spread-planner.ts";
import type {
  ProgressState,
  ReadingMode,
  SeriesManifest,
  SplitHalf,
  SpreadSlot,
} from "../../shared/types.ts";
import { fetchSeriesManifest, fetchVolumeProgress, NetworkError, verifiedReader } from "./api.ts";
import { hydrateBookProgress } from "./device-prefs.ts";
import { createProgressSync, ensureReader } from "./progress-sync.ts";
import {
  getLocalProgress,
  getOfflineSeriesManifest,
  getOfflineUnit,
  progressSnapshot,
  reconcileProgress,
} from "./storage.ts";

export function useReaderSession(
  props: { series: string; vol: string },
  stage: {
    ready: (manifest: SeriesManifest, offline: boolean) => void;
    resume: (page: number) => void;
    toast: (title: string) => void;
    turning: () => boolean;
    lastSlot: () => SpreadSlot | undefined;
    position: () => { mode: ReadingMode; cropMargins: boolean; pairEnd?: number };
  },
) {
  const route = useRoute();
  const router = useRouter();
  const volumeId = computed(() => `${props.series}/${props.vol}`);
  const manifest = ref<SeriesManifest | null>(null);
  const loading = ref(true);
  const loadError = ref<"openError" | "missingUnit" | null>(null);
  const isOfflineBacked = ref(false);
  const spreadOffset = ref(false);
  const currentPageIndex = ref(0);
  const currentSplitHalf = ref<SplitHalf | null>(null);
  const adjacentOffsets = ref<Record<string, boolean>>({});
  const index = computed(() => manifest.value?.units.findIndex((u) => u.slug === props.vol) ?? -1);
  const currentUnit = computed(() => manifest.value?.units[index.value]);
  const prevUnit = computed(() => manifest.value?.units[index.value - 1] ?? null);
  const nextUnit = computed(() => manifest.value?.units[index.value + 1] ?? null);
  let sync: ReturnType<typeof createProgressSync> | undefined;
  let generation = 0;
  let transition: { slug: string; position: "start" | "end" } | undefined;

  function scheduleProgressSave() {
    if (!currentUnit.value || loading.value || !sync) return;
    const totalPages = currentUnit.value.pageCount;
    const { mode, cropMargins, pairEnd } = stage.position();
    sync.schedule({
      pageIndex: pairEnd === totalPages - 1 ? pairEnd : currentPageIndex.value,
      totalPages,
      readingMode: toSyncReadingMode(mode),
      spreadOffset: spreadOffset.value,
      cropMargins,
    });
  }

  function close() {
    generation++;
    sync?.flush();
    sync = undefined;
  }

  function switchTo(slug: string, position: "start" | "end" | "resume") {
    close();
    transition = position === "resume" ? undefined : { slug, position };
    void router.replace(`/read/${props.series}/${slug}`);
  }

  async function open() {
    close();
    const id = generation;
    const target = volumeId.value;
    const { series, vol } = props;
    loading.value = true;
    loadError.value = null;
    const start = route.query.start === "1";
    const intent = transition?.slug === vol ? transition.position : undefined;
    transition = undefined;
    if (start) void router.replace({ query: {} });
    try {
      await ensureReader();
      const [offlineUnit, before] = await Promise.all([
        getOfflineUnit(target),
        progressSnapshot(target),
      ]);
      if (id !== generation) return;
      const local = before.get(target);
      const remote =
        verifiedReader() && (!intent || !local)
          ? fetchVolumeProgress(target).catch((err: unknown) =>
              err instanceof NetworkError ? null : new Error("Cannot load progress"),
            )
          : null;
      isOfflineBacked.value = !!offlineUnit;
      if (manifest.value?.seriesSlug !== series) {
        adjacentOffsets.value = {};
        const saved = await getOfflineSeriesManifest(series);
        let data = offlineUnit ? saved : null;
        if (!data) {
          try {
            data = await fetchSeriesManifest(`/c/${series}/manifest.json`);
          } catch (err) {
            if (!(err instanceof NetworkError) || !saved) throw err;
            data = saved;
          }
        }
        if (id !== generation) return;
        manifest.value = data;
      }
      const unit = currentUnit.value;
      if (!unit) {
        loadError.value = "missingUnit";
        loading.value = false;
        return;
      }
      stage.ready(manifest.value, !!offlineUnit);
      for (const adjacent of [prevUnit.value, nextUnit.value]) {
        if (!adjacent) continue;
        void getLocalProgress(adjacent.id)?.then((record) => {
          if (id === generation)
            adjacentOffsets.value[adjacent.slug] = record?.progress?.spreadOffset ?? false;
        });
      }
      const hydrate = (state: ProgressState) => {
        const position = hydrateBookProgress(state.progress, unit.pageCount);
        sync = createProgressSync(state);
        spreadOffset.value = position.spreadOffset;
        const last = intent === "end" ? stage.lastSlot() : null;
        currentPageIndex.value = intent || start ? (last?.pages[0] ?? 0) : position.pageIndex;
        currentSplitHalf.value = last?.splitHalf ?? null;
      };
      if (local) {
        hydrate({ volumeId: target, revision: local.revision, progress: local.progress });
        loading.value = false;
      }
      const server = await remote;
      if (server instanceof Error) throw server;
      if (id !== generation || sync?.changed || stage.turning()) return;
      if (server) await reconcileProgress([server], before).catch(() => {});
      if (id !== generation || sync?.changed || stage.turning()) return;
      if (server || !local) {
        hydrate(server ?? { volumeId: target, revision: 0, progress: null });
        if (local) stage.resume(currentPageIndex.value);
      }
      loading.value = false;
      if (intent || start) scheduleProgressSave();
      if (intent) {
        await nextTick();
        if (id === generation) stage.toast(unit.title);
      }
    } catch {
      if (id !== generation) return;
      loadError.value = "openError";
      loading.value = false;
    }
  }
  return {
    volumeId,
    manifest,
    loading,
    loadError,
    isOfflineBacked,
    spreadOffset,
    currentPageIndex,
    currentSplitHalf,
    adjacentOffsets,
    currentUnit,
    prevUnit,
    nextUnit,
    open,
    close,
    switchTo,
    scheduleProgressSave,
    flush: () => sync?.flush(),
  };
}
