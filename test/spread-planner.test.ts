import { describe, expect, it } from "vite-plus/test";
import {
  findSlotIndexForPage,
  formatSlotLabel,
  getVisualPages,
  getVisualRtlPages,
  toSyncReadingMode,
  planSpreads,
  resolveReadingMode,
  supportsDoublePageViewport,
} from "../shared/spread-planner.ts";
import { hydrateBookProgress } from "../src/lib/device-prefs.ts";

const p = (isSpread = false) => ({ isSpread });

describe("planSpreads", () => {
  it.each(["rtl", "ltr"] as const)("orders pairs and portrait halves in %s", (direction) => {
    const pages = [p(), p(), p(true)];
    const [pair, wide] = planSpreads(pages, "double", false, true, direction);
    expect(pair.pages).toEqual([0, 1]);
    expect(getVisualPages(pair, direction)).toEqual(direction === "rtl" ? [1, 0] : [0, 1]);
    expect(getVisualPages(wide, direction)).toEqual([2]);
    const halves = planSpreads(pages, "single", false, true, direction).slice(2);
    expect(halves.map((slot) => slot.splitHalf)).toEqual(
      direction === "rtl" ? ["right", "left"] : ["left", "right"],
    );
  });

  it("keeps vertical pages unsplit and syncs only supported layout values", () => {
    expect(resolveReadingMode("vertical", 390, 844)).toBe("vertical");
    expect(planSpreads([p(true)], "vertical", true, true)).toEqual([
      { slotIndex: 0, pages: [0], isWide: true },
    ]);
    expect(toSyncReadingMode("vertical")).toBe("single");
    expect(toSyncReadingMode("double")).toBe("double");
  });

  it("returns empty list for empty volume", () => {
    expect(planSpreads([], "double", false)).toEqual([]);
    expect(planSpreads([], "single", true)).toEqual([]);
  });

  it("plans single-page mode one slot per page", () => {
    const pages = [p(), p(), p(true), p()];
    const slots = planSpreads(pages, "single", false);
    expect(slots).toEqual([
      { slotIndex: 0, pages: [0], isWide: false },
      { slotIndex: 1, pages: [1], isWide: false },
      { slotIndex: 2, pages: [2], isWide: true },
      { slotIndex: 3, pages: [3], isWide: false },
    ]);
  });

  it("plans double-page RTL pairing without cover offset", () => {
    const pages = [p(), p(), p(), p(), p()];
    const slots = planSpreads(pages, "double", false);
    expect(slots.map((s) => s.pages)).toEqual([[0, 1], [2, 3], [4]]);
    // Visual left-to-right order reverses pair so earlier page sits on the right.
    expect(getVisualRtlPages(slots[0])).toEqual([1, 0]);
    expect(getVisualRtlPages(slots[2])).toEqual([4]);
  });

  it("plans double-page RTL pairing with cover offset", () => {
    const pages = [p(), p(), p(), p(), p()];
    const slots = planSpreads(pages, "double", true);
    expect(slots.map((s) => s.pages)).toEqual([[0], [1, 2], [3, 4]]);
    expect(getVisualRtlPages(slots[1])).toEqual([2, 1]);
  });

  it("isolates wide isSpread pages solo and flushes preceding unpaired page", () => {
    // Pages: 0(cover), 1, 2, 3(wide), 4, 5, 6(wide)
    const pages = [p(), p(), p(), p(true), p(), p(), p(true)];
    const slots = planSpreads(pages, "double", true);
    expect(slots).toEqual([
      { slotIndex: 0, pages: [0], isWide: false },
      { slotIndex: 1, pages: [1, 2], isWide: false },
      { slotIndex: 2, pages: [3], isWide: true },
      { slotIndex: 3, pages: [4, 5], isWide: false },
      { slotIndex: 4, pages: [6], isWide: true },
    ]);

    // Without cover offset: [0, 1], [2] flushed solo before wide [3], then [4, 5], [6] wide.
    const noOffset = planSpreads(pages, "double", false);
    expect(noOffset.map((s) => ({ pages: s.pages, isWide: s.isWide }))).toEqual([
      { pages: [0, 1], isWide: false },
      { pages: [2], isWide: false },
      { pages: [3], isWide: true },
      { pages: [4, 5], isWide: false },
      { pages: [6], isWide: true },
    ]);
  });

  it("handles wide spread at index 0 and maps page indices back to slots", () => {
    const pages = [p(true), p(), p()];
    const slots = planSpreads(pages, "double", true);
    expect(slots.map((s) => ({ pages: s.pages, isWide: s.isWide }))).toEqual([
      { pages: [0], isWide: true },
      { pages: [1, 2], isWide: false },
    ]);
    expect(findSlotIndexForPage(slots, 0)).toBe(0);
    expect(findSlotIndexForPage(slots, 2)).toBe(1);
    expect(formatSlotLabel(slots[1], 3)).toBe("2–3 / 3");
    expect(formatSlotLabel(slots[0], 3)).toBe("1 / 3");
  });

  it("splits wide spreads into [right, left] RTL half-slots in single mode when splitWideSpreads is true", () => {
    const pages = [p(), p(true), p()];
    const slots = planSpreads(pages, "single", false, true);
    expect(slots).toEqual([
      { slotIndex: 0, pages: [0], isWide: false },
      { slotIndex: 1, pages: [1], isWide: false, splitHalf: "right" },
      { slotIndex: 2, pages: [1], isWide: false, splitHalf: "left" },
      { slotIndex: 3, pages: [2], isWide: false },
    ]);

    expect(formatSlotLabel(slots[1], 3)).toBe("2R / 3");
    expect(formatSlotLabel(slots[2], 3)).toBe("2L / 3");
    // Jumping to page index 1 lands on the first (right) half by default, and respects preferredHalf.
    expect(findSlotIndexForPage(slots, 1)).toBe(1);
    expect(findSlotIndexForPage(slots, 1, "right")).toBe(1);
    expect(findSlotIndexForPage(slots, 1, "left")).toBe(2);
  });

  it("enforces large-landscape gate for 2-page mode across phone, tablet, and desktop viewports", () => {
    // Phones (portrait & large Pro Max landscape) and portrait tablets MUST stay single-page.
    expect(supportsDoublePageViewport(390, 844)).toBe(false);
    expect(supportsDoublePageViewport(932, 430)).toBe(false);
    expect(supportsDoublePageViewport(820, 1180)).toBe(false);
    expect(supportsDoublePageViewport(900, 700)).toBe(false);
    expect(resolveReadingMode("double", 390, 844)).toBe("single");
    expect(resolveReadingMode("double", 932, 430)).toBe("single");
    expect(resolveReadingMode("auto", 932, 430)).toBe("single");
    expect(resolveReadingMode("double", 820, 1180)).toBe("single");

    // Landscape tablets (iPad, iPad mini/Air/Pro) and desktops allow double-page mode.
    expect(supportsDoublePageViewport(1024, 768)).toBe(true);
    expect(supportsDoublePageViewport(1133, 744)).toBe(true);
    expect(supportsDoublePageViewport(1280, 800)).toBe(true);
    expect(resolveReadingMode("auto", 1024, 768)).toBe("double");
    expect(resolveReadingMode("double", 1280, 800)).toBe("double");
    expect(resolveReadingMode("single", 1280, 800)).toBe("single");
  });

  it("hydrates cross-device book progress without leaking remote readingMode onto small screens", () => {
    const remoteDesktopProgress = {
      userEmail: "reader@mangaroom.local",
      volumeId: "kiri-no-machi/vol-01",
      pageIndex: 7,
      totalPages: 25,
      readingMode: "double" as const,
      spreadOffset: true,
      cropMargins: false,
      version: 5,
      updatedAt: "2026-12-26T00:00:00.000Z",
    };

    const hydrated = hydrateBookProgress(remoteDesktopProgress, 25);
    expect(hydrated).toEqual({
      pageIndex: 7,
      spreadOffset: true,
      version: 5,
      userEmail: "reader@mangaroom.local",
    });
    expect("readingMode" in hydrated).toBe(false);
    expect("cropMargins" in hydrated).toBe(false);
    expect(resolveReadingMode("auto", 390, 844)).toBe("single");
  });
});
