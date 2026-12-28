import type { ContinueReadingItem, SeriesSummary, UnitSummary } from "./types.ts";

export function latestUnfinished(units: UnitSummary[]) {
  let latest: UnitSummary | undefined;
  for (const unit of units) {
    if (
      unit.progress &&
      !isCompleted(unit) &&
      unit.progress.updatedAt > (latest?.progress?.updatedAt ?? "")
    ) {
      latest = unit;
    }
  }
  return latest;
}

export function continueReading(series: SeriesSummary[]) {
  const items: ContinueReadingItem[] = [];
  for (const s of series) {
    const unit = latestUnfinished(s.units);
    if (unit) {
      items.push({
        seriesSlug: s.slug,
        seriesTitle: s.title,
        seriesCoverPath: s.coverPath,
        unitKind: unit.unitKind,
        unit,
      });
    }
  }
  return items.sort((a, b) => b.unit.progress!.updatedAt.localeCompare(a.unit.progress!.updatedAt));
}

export function isCompleted(unit: UnitSummary): boolean {
  return Boolean(
    unit.progress && unit.pageCount > 0 && unit.progress.pageIndex + 1 >= unit.pageCount,
  );
}

export function progressPercent(unit: UnitSummary): number {
  if (!unit.progress || unit.pageCount <= 0) return 0;
  return Math.min(100, Math.round(((unit.progress.pageIndex + 1) / unit.pageCount) * 100));
}
