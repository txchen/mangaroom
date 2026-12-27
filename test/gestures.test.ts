import { describe, expect, it } from "vite-plus/test";
import { resolveTapZone } from "../src/lib/tap-zones.ts";
import type { TapZonePreset } from "../shared/types.ts";

describe.each(["rtl", "ltr"] as const)("tap zones (%s)", (direction) => {
  function sample(preset: TapZonePreset, y: number) {
    // Sample from the reading start edge toward the end edge.
    const columns = direction === "rtl" ? [0.9, 0.5, 0.1] : [0.1, 0.5, 0.9];
    return columns.map((x) => resolveTapZone(x, y, preset, direction));
  }

  it("side zones run the full height", () => {
    for (const y of [0, 0.5, 1]) expect(sample("right-left", y)).toEqual(["prev", "menu", "next"]);
  });
  it("L-shape gives the top and bottom bands precedence", () => {
    expect(sample("l-shape", 0.24)).toEqual(["prev", "prev", "prev"]);
    expect(sample("l-shape", 0.25)).toEqual(["prev", "menu", "next"]);
    expect(sample("l-shape", 0.73)).toEqual(["next", "next", "next"]);
  });
  it("Kindle reserves only the starting edge and central menu", () => {
    expect(sample("kindle", 0.1)).toEqual(["prev", "next", "next"]);
    expect(sample("kindle", 0.5)).toEqual(["prev", "menu", "next"]);
    expect(sample("kindle", 0.8)).toEqual(["next", "next", "next"]);
  });
  it("disabled keeps menu access without turning pages", () => {
    for (const y of [0, 0.5, 1]) expect(sample("disabled", y)).toEqual(["menu", "menu", "menu"]);
  });
});
