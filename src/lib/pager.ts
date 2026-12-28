import type { ReadingDirection } from "../../shared/types.ts";

export type Turn = "prev" | "next";

export function pagerWindow(
  index: number,
  count: number,
  card: Turn | null,
  direction: ReadingDirection,
  width: number,
  showCards: boolean,
) {
  const center = card === "prev" ? -1 : card === "next" ? count : index;
  return [0, -1, 1].map((step) => {
    const position = center + step;
    const edge: Turn | null = position < 0 ? "prev" : position >= count ? "next" : null;
    return {
      step,
      position,
      edge,
      card: showCards && (position === -1 || position === count) ? edge : null,
      x: step === 0 ? 0 : step * (direction === "rtl" ? -1 : 1) * (width + 16),
    };
  });
}

export function swipeOffset(dx: number, blocked: boolean) {
  return blocked ? 56 * Math.tanh(dx / 230) : dx;
}

export function turnDuration(swipe: boolean, rapid: boolean, reducedMotion: boolean) {
  return reducedMotion ? 0 : swipe ? 220 : rapid ? 0 : 170;
}
