import { expect, it, vi } from "vite-plus/test";
import {
  clampInsets,
  detectMargins,
  enclosingCrop,
  pairedCrop,
  splitCrop,
} from "../src/lib/crop.ts";
import {
  defaultTapZonePreset,
  loadDevicePrefs,
  loadSeriesCrop,
  saveSeriesCrop,
} from "../src/lib/device-prefs.ts";

function scan(border: number[], margin = 10) {
  const width = 120,
    height = 180;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = Math.min(x, y, width - x - 1, height - y - 1) < margin;
      const dust = x === 0 || (x * 53 + y * 79) % 997 === 0;
      const color = edge && !dust ? border : [85, 85, 85];
      data.set(color, 4 * (x + y * width));
    }
  }
  return { width, height, data };
}

it("measures white and cream margins despite scanner dust and a dark edge", () => {
  for (const bg of [
    [255, 255, 255],
    [230, 221, 196],
  ]) {
    const result = detectMargins(scan(bg), "auto");
    expect(result.x).toBeCloseTo(10 / 120 - 0.007);
    expect(result.y).toBeCloseTo(10 / 180 - 0.007);
    expect(result.w).toBeCloseTo(1 - 2 * result.x);
    expect(result.h).toBeCloseTo(1 - 2 * result.y);
  }
});

it("keeps small ink in standard, skips isolated numbers in tight and limits sparse-page trim", () => {
  const image = scan([225, 220, 215], 32);
  image.data.fill(0, 4 * (4 * 120 + 57), 4 * (4 * 120 + 63));
  const normal = detectMargins(image, "auto");
  const tight = detectMargins(image, "aggressive");
  expect(normal.y).toBeLessThan(0.03);
  expect(tight.y).toBeGreaterThan(0.16);
  expect(normal.x).toBe(0.16);
  expect(tight.x).toBe(0.22);
});

it("keeps standard trim inside manifest limits and opens both binding edges", () => {
  const bounds = { x: 0.05, y: 0.1, w: 0.9, h: 0.85 };
  const detected = { x: 0.12, y: 0.05, w: 0.8, h: 0.85 };
  expect(enclosingCrop(bounds, detected)).toMatchObject({ x: 0.05, y: 0.05 });
  const [left, right] = pairedCrop(bounds, detected);
  expect(left.x + left.w).toBe(1);
  expect(right.x).toBe(0);
  expect(right.w).toBeCloseTo(0.92);
  expect(left.y).toBe(right.y);
  expect(left.h).toBe(right.h);
  expect(left.h).toBeCloseTo(0.9);
});

it("reserves dark margin detection for aggressive mode", () => {
  const image = scan([225, 220, 215], 0);
  const full = { x: 0, y: 0, w: 1, h: 1 };
  expect(detectMargins(image, "auto", true)).toEqual(full);
  image.data.fill(0, 0, 120 * 12 * 4);
  expect(detectMargins(image, "auto", true)).toEqual(full);
  image.data.fill(0, -120 * 12 * 4);
  expect(detectMargins(image, "auto")).toEqual(full);
  const result = detectMargins(image, "aggressive", true);
  expect(result.y).toBeCloseTo(12 / 180 - 0.002);
  expect(result.w).toBe(1);
});

it("clamps and isolates manual edges, splitting at the original center seam", () => {
  const store = new Map();
  vi.stubGlobal("localStorage", { getItem: store.get.bind(store), setItem: store.set.bind(store) });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    expect(loadDevicePrefs().tapZonePreset).toBeUndefined();
    expect(defaultTapZonePreset(999)).toBe("right-hand");
    expect(defaultTapZonePreset(1000)).toBe("right-left");
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(defaultTapZonePreset(390)).toBe("right-left");
    store.set(
      "mangaroom:device-prefs:v1",
      JSON.stringify({ tapZonePreset: "left-hand", cropMargins: false }),
    );
    expect(loadDevicePrefs()).toMatchObject({ tapZonePreset: "left-hand", cropMode: "off" });
    const manualInsets = clampInsets({ top: NaN, bottom: -4, left: 50, right: 7.7 });
    expect(manualInsets).toEqual({ top: 0, bottom: 0, left: 25, right: 7.5 });
    saveSeriesCrop("a", { cropMode: "manual", manualInsets });
    expect(loadSeriesCrop("a", "auto").manualInsets).toEqual(manualInsets);
    expect(loadSeriesCrop("b", "auto").cropMode).toBe("auto");
    const region = { x: 0.25, y: 0, w: 0.675, h: 1 };
    expect(splitCrop(region, "left").w).toBe(0.25);
    expect(splitCrop(region, "right").w).toBeCloseTo(0.425);
  } finally {
    vi.unstubAllGlobals();
  }
});
