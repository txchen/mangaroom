import type { UnitSummary } from "../../shared/types.ts";

export function isCompleted(unit: UnitSummary): boolean {
  return Boolean(
    unit.progress && unit.pageCount > 0 && unit.progress.pageIndex + 1 >= unit.pageCount,
  );
}

export function progressPercent(unit: UnitSummary): number {
  if (!unit.progress || unit.pageCount <= 0) return 0;
  return Math.min(100, Math.round(((unit.progress.pageIndex + 1) / unit.pageCount) * 100));
}
