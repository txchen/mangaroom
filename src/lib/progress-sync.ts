import { ref } from "vue";
import type {
  LibraryResponse,
  ProgressUpdateInput,
  ProgressState,
  SeriesSummary,
  UnitSummary,
} from "../../shared/types.ts";
import { continueReading } from "../../shared/unit-progress.ts";
import {
  acceptReader,
  fetchLibrary,
  fetchReader,
  fetchSeriesDetail,
  NetworkError,
  putVolumeProgress,
  readerEmail,
  updateSeriesProgress,
  verifiedReader,
} from "./api.ts";
import {
  enqueueProgress,
  getCachedLibrary,
  getCachedSeries,
  getPendingProgress,
  listPendingProgress,
  progressSnapshot,
  reconcileProgress,
  saveCachedLibrary,
  saveCachedSeries,
  type PendingProgressRecord,
} from "./storage.ts";

type Position = Omit<ProgressUpdateInput, "version" | "updatedAt" | "baseRevision">;

export const pendingCount = ref(0);
let started = false;
function identify(email: string) {
  acceptReader(email);
  if (!started) {
    started = true;
    void flushPendingProgressQueue().catch(() => {});
  }
}

export async function ensureReader() {
  if (verifiedReader()) return;
  try {
    identify(await fetchReader());
  } catch (err) {
    if (!(err instanceof NetworkError) || !readerEmail()) throw err;
  }
}

export async function reconnect() {
  const alreadyStarted = started;
  identify(await fetchReader());
  if (alreadyStarted) await flushPendingProgressQueue();
}

function applyStates(series: SeriesSummary[], states: ProgressState[]) {
  const byId = new Map(states.map((state) => [state.volumeId, state]));
  for (const s of series)
    for (const unit of s.units) {
      const state = byId.get(unit.id);
      if (state) {
        unit.progress = state.progress;
        unit.revision = state.revision;
      }
    }
}

async function loadSnapshot<T extends LibraryResponse | SeriesSummary>(
  fetchData: () => Promise<T>,
  cached: () => Promise<T | null | undefined>,
  save: (data: T) => Promise<void>,
) {
  const before = await progressSnapshot();
  let data: T;
  let remote = true;
  try {
    data = await fetchData();
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    const fallback = await cached();
    if (!fallback) throw err;
    data = fallback;
    remote = false;
  }
  const snapshot: LibraryResponse | SeriesSummary = data;
  const series = "series" in snapshot ? snapshot.series : [snapshot];
  if (remote) {
    const states = series.flatMap((s) =>
      s.units.map((u) => ({ volumeId: u.id, revision: u.revision, progress: u.progress })),
    );
    await reconcileProgress(states, before).catch(() => {});
    applyStates(series, states);
  } else {
    const local = await progressSnapshot();
    applyStates(
      series,
      Array.from(local, ([volumeId, { revision, progress }]) => ({ volumeId, revision, progress })),
    );
  }
  if ("series" in data) data.continueReading = continueReading(series);
  if (remote) void save(data).catch(() => {});
  return data;
}

export function loadLibrary() {
  return loadSnapshot(
    async () => {
      const result = await fetchLibrary();
      identify(result.user.email);
      return result;
    },
    getCachedLibrary,
    saveCachedLibrary,
  );
}

export function loadSeries(slug: string) {
  return loadSnapshot(
    async () => {
      const result = await fetchSeriesDetail(slug);
      identify(result.user.email);
      return result.series;
    },
    () => getCachedSeries(slug),
    saveCachedSeries,
  );
}

export async function editProgress(
  series: SeriesSummary,
  action: "mark-read" | "clear",
  unit?: UnitSummary,
) {
  const { changes } = await updateSeriesProgress(series.slug, action, unit?.id);
  await reconcileProgress(changes);
  applyStates([series], changes);
}

function samePosition(a: Position, b: Position) {
  return (
    a.pageIndex === b.pageIndex &&
    a.spreadOffset === b.spreadOffset &&
    a.readingMode === b.readingMode &&
    a.cropMargins === b.cropMargins
  );
}

const sending = new Set<string>();
async function flushPending({ volumeId: [email, id], stamp }: PendingProgressRecord) {
  if (!navigator.onLine || verifiedReader() !== email || sending.has(stamp)) return false;
  sending.add(stamp);
  try {
    const current = await getPendingProgress(email, id);
    if (current?.stamp !== stamp || verifiedReader() !== email) return false;
    const result = await putVolumeProgress(id, current.payload);
    await reconcileProgress(
      [result ?? { volumeId: id, revision: current.payload.baseRevision, progress: null }],
      current,
    );
    return !!result?.applied;
  } catch {
    return false;
  } finally {
    sending.delete(stamp);
  }
}

export function createProgressSync(initial: ProgressState) {
  const email = readerEmail();
  const { volumeId, revision: baseRevision } = initial;
  let version = initial.progress?.version ?? 0;
  let latest: (ProgressUpdateInput & { updatedAt: string }) | undefined;
  let saved: Promise<string | undefined> | undefined;
  let localTimer: number | undefined;
  let idleTimer: number | undefined;
  let periodicTimer: number | undefined;

  function persist() {
    window.clearTimeout(localTimer);
    localTimer = undefined;
    if (!latest || !email) return;
    const input = latest;
    saved = enqueueProgress(email, volumeId, input).catch(() => {
      if (latest === input) saved = undefined;
      return undefined;
    });
  }

  function flush() {
    window.clearTimeout(idleTimer);
    window.clearTimeout(periodicTimer);
    periodicTimer = undefined;
    if (localTimer !== undefined || !saved) persist();
    const payload = latest;
    if (!payload || !email) return;
    void saved?.then((stamp) => {
      if (stamp) void flushPending({ volumeId: [email, volumeId], payload, stamp });
    });
  }

  function schedule(position: Position) {
    if (latest && samePosition(latest, position)) return;
    latest = { ...position, baseRevision, version: ++version, updatedAt: new Date().toISOString() };
    if (position.pageIndex === position.totalPages - 1) {
      persist();
      flush();
      return;
    }
    window.clearTimeout(localTimer);
    window.clearTimeout(idleTimer);
    localTimer = window.setTimeout(persist, 180);
    idleTimer = window.setTimeout(flush, 20_000);
    periodicTimer ??= window.setTimeout(flush, 60_000);
  }

  return {
    schedule,
    flush,
    get changed() {
      return !!latest;
    },
  };
}

export async function flushPendingProgressQueue() {
  if (!navigator.onLine || !verifiedReader()) return 0;
  let count = 0;
  for (const record of await listPendingProgress()) {
    if (await flushPending(record)) count++;
  }
  pendingCount.value = (await listPendingProgress()).length;
  return count;
}
