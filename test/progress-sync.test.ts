import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createProgressSync, flushPendingProgressQueue } from "../src/lib/progress-sync.ts";
import { putVolumeProgress } from "../src/lib/api.ts";
import { enqueueProgress, type PendingProgressRecord } from "../src/lib/storage.ts";

let queued: PendingProgressRecord | undefined;
vi.mock("../src/lib/api.ts", () => ({
  readerEmail: () => "reader",
  verifiedReader: () => "reader",
  putVolumeProgress: vi.fn(),
}));
vi.mock("../src/lib/storage.ts", () => ({
  enqueueProgress: vi.fn(),
  listPendingProgress: async () => (queued ? [queued] : []),
  getPendingProgress: async () => queued,
  reconcileProgress: async () => {
    queued = undefined;
  },
}));

const position = {
  pageIndex: 0,
  totalPages: 100,
  readingMode: "single",
  spreadOffset: false,
  cropMargins: true,
} as const;
const initial = { volumeId: "book", revision: 4, progress: null };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("navigator", { onLine: true });
  queued = undefined;
  vi.mocked(enqueueProgress).mockImplementation(async (email, id, payload) => {
    const stamp = crypto.randomUUID();
    queued = { volumeId: [email, id], payload, stamp };
    return stamp;
  });
  vi.mocked(putVolumeProgress).mockResolvedValue({ ...initial, applied: true, stale: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("debounces local turns, checkpoints after 20s idle, and sends reverted positions", async () => {
  const sync = createProgressSync(initial);
  for (const pageIndex of [1, 2, 3]) sync.schedule({ ...position, pageIndex });
  await vi.advanceTimersByTimeAsync(180);
  expect(enqueueProgress).toHaveBeenCalledTimes(1);
  expect(queued?.payload).toMatchObject({ pageIndex: 3, baseRevision: 4 });
  await vi.advanceTimersByTimeAsync(19_819);
  expect(putVolumeProgress).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(putVolumeProgress).toHaveBeenCalledTimes(1);
  for (const pageIndex of [3, 4, 3]) {
    sync.schedule({ ...position, pageIndex });
    await vi.advanceTimersByTimeAsync(200);
  }
  sync.flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(putVolumeProgress).toHaveBeenCalledTimes(2);
  expect(putVolumeProgress).toHaveBeenLastCalledWith(
    "book",
    expect.objectContaining({ pageIndex: 3, version: 5 }),
  );
});

it("caps continuous reading at one checkpoint per minute and flushes the final page immediately", async () => {
  const sync = createProgressSync(initial);
  for (let pageIndex = 1; pageIndex <= 6; pageIndex++) {
    sync.schedule({ ...position, pageIndex });
    expect(putVolumeProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
  }
  expect(putVolumeProgress).toHaveBeenCalledWith("book", expect.objectContaining({ pageIndex: 6 }));
  sync.schedule({ ...position, pageIndex: 99 });
  sync.flush();
  await vi.advanceTimersByTimeAsync(0);
  expect(putVolumeProgress).toHaveBeenCalledTimes(2);
  expect(putVolumeProgress).toHaveBeenLastCalledWith(
    "book",
    expect.objectContaining({ pageIndex: 99 }),
  );
});

it("retains a transient failure, retires a missing volume and ignores the old idle timer", async () => {
  const sync = createProgressSync(initial);
  sync.schedule({ ...position, spreadOffset: true });
  await vi.advanceTimersByTimeAsync(180);
  vi.mocked(putVolumeProgress)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(null);
  await flushPendingProgressQueue();
  expect(queued?.payload.spreadOffset).toBe(true);
  await flushPendingProgressQueue();
  expect(queued).toBeUndefined();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(putVolumeProgress).toHaveBeenCalledTimes(2);
});
