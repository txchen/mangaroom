import { onUnmounted, ref } from "vue";
import { listOfflineUnits, readOfflineCovers, type OfflineUnitRecord } from "./storage.ts";

function revoke(urls: Record<string, string>) {
  for (const url of Object.values(urls)) URL.revokeObjectURL(url);
}

export function useOfflineCovers(series?: () => string) {
  const offlineUnits = ref<OfflineUnitRecord[]>([]);
  const offlineCoverUrls = ref<Record<string, string>>({});
  let generation = 0;
  let disposed = false;
  async function refreshOfflineState() {
    if (disposed) return;
    const id = ++generation;
    const slug = series?.();
    const records = (await listOfflineUnits()).filter((u) => !slug || u.seriesSlug === slug);
    if (id !== generation) return;
    offlineUnits.value = records;
    const urls = await readOfflineCovers(records);
    if (id !== generation) return revoke(urls);
    revoke(offlineCoverUrls.value);
    offlineCoverUrls.value = urls;
  }
  onUnmounted(() => {
    generation++;
    disposed = true;
    revoke(offlineCoverUrls.value);
  });
  return { offlineUnits, offlineCoverUrls, refreshOfflineState };
}
