import type { ProgressUpdateInput, ReadingProgress } from "../../shared/types.ts";
import { AuthExpiredError, putVolumeProgress } from "./api.ts";
import {
  clearPendingProgress,
  listPendingProgress,
  queuePendingProgress,
  saveLocalProgress,
} from "./storage.ts";

export interface SyncResult {
  synced: boolean;
  progress: ReadingProgress;
}

export async function saveProgressWithSync(
  volumeId: string,
  userEmail: string,
  input: ProgressUpdateInput,
): Promise<SyncResult> {
  const optimistic: ReadingProgress = {
    userEmail,
    volumeId,
    pageIndex: input.pageIndex,
    totalPages: input.totalPages,
    readingMode: input.readingMode,
    spreadOffset: input.spreadOffset,
    cropMargins: input.cropMargins,
    version: input.version,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };

  await saveLocalProgress(optimistic);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    await queuePendingProgress(volumeId, input);
    return { synced: false, progress: optimistic };
  }

  try {
    const res = await putVolumeProgress(volumeId, input);
    await clearPendingProgress(volumeId);
    const authoritative = res.progress ?? optimistic;
    await saveLocalProgress(authoritative);
    return { synced: true, progress: authoritative };
  } catch (err) {
    if (err instanceof AuthExpiredError) {
      await queuePendingProgress(volumeId, input);
      return { synced: false, progress: optimistic };
    }
    await queuePendingProgress(volumeId, input);
    return { synced: false, progress: optimistic };
  }
}

export async function flushPendingProgressQueue(): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return 0;
  }

  const pending = await listPendingProgress();
  let syncedCount = 0;

  for (const item of pending) {
    try {
      const res = await putVolumeProgress(item.volumeId, item.payload);
      await clearPendingProgress(item.volumeId);
      if (res.progress) {
        await saveLocalProgress(res.progress);
      }
      syncedCount += 1;
    } catch {
      // Retain in queue for next reconnect attempt.
    }
  }

  return syncedCount;
}
