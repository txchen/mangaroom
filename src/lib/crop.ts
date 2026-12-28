import { shallowReactive } from "vue";
import type { CropBox, CropMode, PageEntry, SplitHalf } from "../../shared/types.ts";

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export interface CropSettings {
  cropMode: CropMode;
  manualInsets: Insets;
  lastMode?: Exclude<CropMode, "off">;
}

export function clampInsets(input?: Partial<Insets>): Insets {
  const trim = (n = 0) =>
    Number.isFinite(n) ? Math.max(0, Math.min(25, Math.round(n * 2) / 2)) : 0;
  return {
    top: trim(input?.top),
    right: trim(input?.right),
    bottom: trim(input?.bottom),
    left: trim(input?.left),
  };
}

const full = { x: 0, y: 0, w: 1, h: 1 };
type SmartMode = "auto" | "aggressive";

function box(left: number, top: number, right: number, bottom: number): CropBox {
  return { x: left, y: top, w: 1 - left - right, h: 1 - top - bottom };
}

export function detectMargins(
  { data, width, height }: Pick<ImageData, "data" | "width" | "height">,
  mode: SmartMode,
  protectBleed = false,
): CropBox {
  const tight = mode === "aggressive";
  const cap = tight ? 0.22 : 0.16;
  const tolerance = protectBleed ? 12 : tight ? 42 : 24;
  const padding = tight ? 0.002 : 0.007;

  function scan(origin: number, across: number, inward: number, length: number, depth: number) {
    // A median just inside the edge ignores binding dust and isolated dark pixels.
    const median = (channel: number) => {
      const samples = [];
      for (let i = 1; i < 32; i++) {
        const pixel =
          origin + Math.floor((i * length) / 32) * across + Math.min(2, depth - 1) * inward;
        samples.push(data[4 * pixel + channel]);
      }
      return samples.sort((a, b) => a - b)[15];
    };
    const r = median(0),
      g = median(1),
      b = median(2);
    const hi = Math.max(r, g, b),
      lo = Math.min(r, g, b);
    if (!tight && lo < 175) return 0;
    if (hi - lo > 48 || (hi > 54 && hi < (tight ? 155 : 184))) return 0;
    const allowed = protectBleed ? 0 : Math.max(1, Math.floor(length * (tight ? 0.068 : 0.022)));
    for (let line = 0; line < depth / 2; line++) {
      let ink = 0;
      for (let i = 0; i < length; i++) {
        const p = 4 * (origin + line * inward + i * across);
        if (
          Math.abs(data[p] - r) > tolerance ||
          Math.abs(data[p + 1] - g) > tolerance ||
          Math.abs(data[p + 2] - b) > tolerance
        ) {
          if (++ink > allowed) break;
        }
      }
      if (ink <= allowed) continue;
      if (!protectBleed && line < (tight ? 2 : 1)) continue;
      if (line < 2 || (protectBleed && line / depth > cap)) return 0;
      return Math.max(0, Math.min(cap, line / depth - padding));
    }
    return 0;
  }

  let left = scan(0, width, 1, height, width);
  let right = scan(width - 1, width, -1, height, width);
  let top = scan(0, 1, width, width, height);
  let bottom = scan(width * (height - 1), 1, -width, width, height);
  if (protectBleed) {
    if (!left || !right || Math.abs(left - right) > 0.025) left = right = 0;
    if (!top || !bottom || Math.abs(top - bottom) > 0.025) top = bottom = 0;
  }
  return box(left, top, right, bottom);
}

export function enclosingCrop(a: CropBox, b: CropBox): CropBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function pairedCrop(left: CropBox, right: CropBox) {
  const { y, h } = enclosingCrop(left, right);
  return [
    { x: left.x, y, w: 1 - left.x, h },
    { x: 0, y, w: right.x + right.w, h },
  ];
}

// A manifest page is shared by both split halves and survives unit/layout changes.
const crops = shallowReactive(new WeakMap<PageEntry, Partial<Record<SmartMode, CropBox>>>());
let canvas: HTMLCanvasElement | undefined;
export function measureCrop(
  image: HTMLImageElement,
  page: PageEntry,
  mode: CropMode,
  cover: boolean,
) {
  if (mode === "manual" || mode === "off" || !image.naturalWidth) return;
  const cached = crops.get(page);
  if (cached?.[mode]) return;
  let result = page.cropBox;
  try {
    canvas ??= document.createElement("canvas");
    const ratio = Math.min(1, 192 / Math.max(page.width, page.height));
    canvas.width = Math.max(1, Math.round(page.width * ratio));
    canvas.height = Math.max(1, Math.round(page.height * ratio));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingQuality = "medium";
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      result = detectMargins(
        ctx.getImageData(0, 0, canvas.width, canvas.height),
        mode,
        page.isSpread || cover,
      );
      if (mode === "auto") result = enclosingCrop(result, page.cropBox);
    }
  } catch {
    // Canvas readback can be disabled by browser privacy settings.
  }
  crops.set(page, { ...cached, [mode]: result });
}

export function pageCrop(page: PageEntry, { cropMode, manualInsets }: CropSettings): CropBox {
  if (cropMode === "off") return full;
  if (cropMode !== "manual") return crops.get(page)?.[cropMode] ?? page.cropBox;
  const { left, top, right, bottom } = manualInsets;
  return box(left / 100, top / 100, right / 100, bottom / 100);
}

export function splitCrop(region: CropBox, half?: SplitHalf): CropBox {
  if (!half) return region;
  const x = half === "left" ? region.x : 0.5;
  const end = half === "left" ? 0.5 : region.x + region.w;
  return { ...region, x, w: end - x };
}
