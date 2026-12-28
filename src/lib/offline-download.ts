import { ref } from "vue";
import type { UnitSummary } from "../../shared/types.ts";
import { downloadUnitsOffline, IncompatibleDownload } from "./storage.ts";

export const activeDownload = ref<{ key: string; fraction: number } | null>(null);

export async function downloadOffline(series: string, unit?: UnitSummary) {
  if (activeDownload.value) return;
  const key = unit?.id ?? "series:" + series;
  activeDownload.value = { key, fraction: 0 };
  try {
    await downloadUnitsOffline(series, unit ? [unit.slug] : "all", (fraction) => {
      activeDownload.value = { key, fraction };
    });
  } catch (err) {
    return err instanceof IncompatibleDownload ? "incompatibleDownload" : "downloadError";
  } finally {
    activeDownload.value = null;
  }
  return null;
}
