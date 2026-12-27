import type {
  ReadingDirection,
  ReadingMode,
  ResolvedReadingMode,
  SplitHalf,
  SpreadSlot,
  SyncReadingMode,
} from "./types.ts";

export interface SpreadPlanPage {
  isSpread: boolean;
}

export const DOUBLE_PAGE_MIN_WIDTH = 1000;
export const DOUBLE_PAGE_MIN_HEIGHT = 600;

/**
 * Returns true only on large landscape viewports (tablets in landscape, desktop monitors)
 * where 2 side-by-side manga pages remain comfortably readable.
 * All phones (portrait & landscape) and portrait tablets return false.
 */
export function supportsDoublePageViewport(width: number, height: number): boolean {
  return width >= DOUBLE_PAGE_MIN_WIDTH && height >= DOUBLE_PAGE_MIN_HEIGHT && width > height;
}

/**
 * Resolves the effective reading mode for a given viewport.
 * Never returns "double" when the viewport does not meet large-landscape minimums.
 */
export function resolveReadingMode(
  preferred: ReadingMode,
  width: number,
  height: number,
): ResolvedReadingMode {
  if (preferred === "vertical") {
    return "vertical";
  }
  if (!supportsDoublePageViewport(width, height)) {
    return "single";
  }
  if (preferred === "single") {
    return "single";
  }
  return "double";
}

/**
 * Maps local ReadingMode to a backwards-compatible D1 sync payload value.
 */
export function toSyncReadingMode(mode: ReadingMode): SyncReadingMode {
  if (mode === "vertical") return "single";
  return mode;
}

/**
 * Plans display slots for a manga volume in the chosen reading direction.
 * - Vertical mode: every page gets its own unsplit slot.
 * - Single mode: every page gets its own slot; when `splitWideSpreads` is true,
 *   wide `isSpread` pages split into two sequential half-slots
 *   (`right -> left` in RTL, `left -> right` in LTR).
 * - Double mode: pages pair sequentially unless `spreadOffset` isolates page 0
 *   or an `isSpread` landscape page forces a solo centered slot.
 */
export function planSpreads(
  pages: ReadonlyArray<SpreadPlanPage>,
  mode: ResolvedReadingMode,
  spreadOffset: boolean,
  splitWideSpreads = false,
  direction: ReadingDirection = "rtl",
): SpreadSlot[] {
  if (pages.length === 0) return [];

  const slots: SpreadSlot[] = [];

  if (mode === "vertical") {
    for (let i = 0; i < pages.length; i++) {
      slots.push({
        slotIndex: slots.length,
        pages: [i],
        isWide: pages[i].isSpread,
      });
    }
    return slots;
  }

  if (mode === "single") {
    const firstHalf: SplitHalf = direction === "ltr" ? "left" : "right";
    const secondHalf: SplitHalf = direction === "ltr" ? "right" : "left";
    for (let i = 0; i < pages.length; i++) {
      if (splitWideSpreads && pages[i].isSpread) {
        slots.push({
          slotIndex: slots.length,
          pages: [i],
          isWide: false,
          splitHalf: firstHalf,
        });
        slots.push({
          slotIndex: slots.length,
          pages: [i],
          isWide: false,
          splitHalf: secondHalf,
        });
      } else {
        slots.push({
          slotIndex: slots.length,
          pages: [i],
          isWide: pages[i].isSpread,
        });
      }
    }
    return slots;
  }

  let i = 0;
  if (spreadOffset && !pages[0].isSpread) {
    slots.push({
      slotIndex: slots.length,
      pages: [0],
      isWide: false,
    });
    i = 1;
  }

  while (i < pages.length) {
    const current = pages[i];
    if (current.isSpread) {
      slots.push({
        slotIndex: slots.length,
        pages: [i],
        isWide: true,
      });
      i += 1;
      continue;
    }

    const next = pages[i + 1];
    if (next && !next.isSpread) {
      slots.push({
        slotIndex: slots.length,
        pages: [i, i + 1],
        isWide: false,
      });
      i += 2;
      continue;
    }

    slots.push({
      slotIndex: slots.length,
      pages: [i],
      isWide: false,
    });
    i += 1;
  }

  return slots;
}

/**
 * Returns page indices ordered left-to-right for visual layout.
 * - RTL: for [first, second], `second` renders on the left and `first` on the right.
 * - LTR: for [first, second], `first` renders on the left and `second` on the right.
 */
export function getVisualPages(slot: SpreadSlot, direction: ReadingDirection = "rtl"): number[] {
  if (slot.pages.length === 2) {
    return direction === "ltr" ? [slot.pages[0], slot.pages[1]] : [slot.pages[1], slot.pages[0]];
  }
  return [slot.pages[0]];
}

/**
 * Backwards-compatible alias returning RTL left-to-right visual order.
 */
export function getVisualRtlPages(slot: SpreadSlot): number[] {
  return getVisualPages(slot, "rtl");
}

export function findSlotIndexForPage(
  slots: ReadonlyArray<SpreadSlot>,
  pageIndex: number,
  preferredHalf?: SplitHalf | null,
): number {
  if (slots.length === 0) return 0;
  const clamped = Math.max(0, pageIndex);
  if (preferredHalf) {
    const exact = slots.findIndex(
      (slot) => slot.pages.includes(clamped) && slot.splitHalf === preferredHalf,
    );
    if (exact !== -1) return exact;
  }
  const found = slots.findIndex((slot) => slot.pages.includes(clamped));
  if (found !== -1) return found;
  return slots.length - 1;
}

export function formatSlotLabel(slot: SpreadSlot | undefined, totalPages: number): string {
  if (!slot || totalPages <= 0) return "0 / 0";
  if (slot.pages.length === 2) {
    return `${slot.pages[0] + 1}–${slot.pages[1] + 1} / ${totalPages}`;
  }
  if (slot.splitHalf === "right") {
    return `${slot.pages[0] + 1}R / ${totalPages}`;
  }
  if (slot.splitHalf === "left") {
    return `${slot.pages[0] + 1}L / ${totalPages}`;
  }
  return `${slot.pages[0] + 1} / ${totalPages}`;
}
