import type { ReadingDirection, TapZonePreset } from "../../shared/types.ts";

export type TapZoneAction = "next" | "prev" | "menu";

// Logical rectangles in percentages, measured from the reading start edge.
// Shared with the overlay. The first matching rectangle owns a shared boundary.
type Zone = [action: TapZoneAction, start: number, top: number, width: number, height: number];
export const tapZones: Record<TapZonePreset, Zone[]> = {
  "right-hand": [
    ["next", 62, 0, 38, 100],
    ["next", 0, 72, 62, 28],
    ["menu", 30, 0, 32, 72],
    ["prev", 0, 0, 30, 72],
  ],
  "left-hand": [
    ["next", 0, 0, 38, 100],
    ["next", 38, 72, 62, 28],
    ["menu", 38, 0, 32, 72],
    ["prev", 70, 0, 30, 72],
  ],
  "right-left": [
    ["menu", 33, 0, 34, 100],
    ["prev", 0, 0, 33, 100],
    ["next", 67, 0, 33, 100],
  ],
  "l-shape": [
    ["menu", 28, 25, 44, 47],
    ["prev", 0, 25, 28, 47],
    ["next", 72, 25, 28, 47],
    ["prev", 0, 0, 100, 25],
    ["next", 0, 72, 100, 28],
  ],
  kindle: [
    ["menu", 28, 25, 44, 50],
    ["prev", 0, 0, 28, 75],
    ["next", 72, 25, 28, 50],
    ["next", 28, 0, 72, 25],
    ["next", 0, 75, 100, 25],
  ],
  disabled: [["menu", 0, 0, 100, 100]],
};

export function zoneDirection(preset: TapZonePreset, direction: ReadingDirection) {
  return preset === "right-hand" || preset === "left-hand" ? "ltr" : direction;
}

export function resolveTapZone(
  normX: number,
  normY: number,
  preset: TapZonePreset,
  direction: ReadingDirection,
): TapZoneAction {
  const x = 100 * Math.max(0, Math.min(1, normX));
  const start = zoneDirection(preset, direction) === "ltr" ? x : 100 - x;
  const y = 100 * Math.max(0, Math.min(1, normY));
  for (const [action, left, top, width, height] of tapZones[preset]) {
    if (start >= left && start <= left + width && y >= top && y <= top + height) return action;
  }
  return "menu";
}
