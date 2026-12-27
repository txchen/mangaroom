import type { ProgressUpdateInput, ReadingProgress } from "../../shared/types.ts";
import { putVolumeProgress } from "./api.ts";
import { listPendingProgress, saveLocalProgress } from "./storage.ts";

export interface SyncResult {
  synced: boolean;
  progress: ReadingProgress;
}

export async function saveProgressWithSync(
  volumeId: string,
  userEmail: string,
  input: ProgressUpdateInput,
): Promise<SyncResult> {
  const optimistic = await saveLocalProgress(
    {
      ...input,
      userEmail,
      volumeId,
      updatedAt: input.updatedAt ?? new Date().toISOString(),
    },
    input,
  );

  if (typeof navigator === "undefined" || navigator.onLine) {
    try {
      const res = await putVolumeProgress(volumeId, { ...input, version: optimistic.version });
      const progress = await saveLocalProgress(res.progress ?? optimistic);
      return { synced: true, progress };
    } catch {
      // Already queued with the local update.
    }
  }
  return { synced: false, progress: optimistic };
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
