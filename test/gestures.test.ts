import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { resolveTapZone } from "../src/lib/tap-zones.ts";
import { attachStageGestures } from "../src/lib/gestures.ts";
import type { TapZonePreset } from "../shared/types.ts";

function gestures(direction: "ltr" | "rtl" = "rtl") {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const stage = Object.assign(new EventTarget(), {
    closest: () => null,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, width: 400, height: 800 }),
  });
  const turn = vi.fn(),
    release = vi.fn(),
    hud = vi.fn(),
    transform = vi.fn();
  const engine = attachStageGestures(stage as unknown as HTMLElement, {
    onTurn: turn,
    onRelease: release,
    onToggleHud: hud,
    onTransformChange: transform,
    canWheelPage: () => true,
    getReadingDirection: () => direction,
  });
  const pointer = (action: string, x: number, pointerId = 1) =>
    stage.dispatchEvent(
      Object.assign(new Event("pointer" + action), {
        pointerType: "touch",
        pointerId,
        clientX: x,
        clientY: 400,
      }),
    );
  const wheel = (deltaX: number, deltaY = 0) =>
    stage.dispatchEvent(Object.assign(new Event("wheel"), { deltaX, deltaY }));
  return { engine, turn, release, hud, transform, pointer, wheel };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hands a pinch to the remaining finger and never turns on separated zoomed taps", () => {
  const { pointer, transform, turn, hud } = gestures();
  pointer("down", 150);
  pointer("down", 250, 2);
  pointer("move", 350, 2);
  pointer("up", 150);
  const start = transform.mock.lastCall![0];
  pointer("move", 310, 2);
  expect(transform.mock.lastCall![0]).toMatchObject({ scale: 2, tx: start.tx - 40 });
  pointer("up", 310, 2);
  for (const x of [50, 350]) {
    pointer("down", x);
    pointer("up", x);
  }
  vi.advanceTimersByTime(160);
  expect(hud).toHaveBeenCalledTimes(2);
  expect(turn).not.toHaveBeenCalled();
});

it("snaps back after a reversal but tolerates small release jitter", () => {
  const { pointer, release } = gestures();
  for (const [x, expected] of [
    [200, null],
    [280, null],
    [295, "next"],
  ] as const) {
    pointer("down", 100);
    pointer("move", 300);
    vi.advanceTimersByTime(60);
    pointer("move", x);
    pointer("up", x);
    expect(release).toHaveBeenLastCalledWith(expected, x - 100);
  }
});

it.each(["rtl", "ltr"] as const)(
  "locks horizontal wheel momentum until quiet (%s)",
  (direction) => {
    const { wheel, turn, engine } = gestures(direction);
    wheel(80, 70);
    wheel(0, 400);
    expect(turn).not.toHaveBeenCalled();
    const dx = direction === "rtl" ? -30 : 30;
    for (let i = 0; i < 12; i++) {
      wheel(dx);
      vi.advanceTimersByTime(80);
    }
    expect(turn.mock.calls).toEqual([["next"]]);
    vi.advanceTimersByTime(300);
    wheel(-dx * 2);
    expect(turn).toHaveBeenLastCalledWith("prev");
    engine.setZoom(2);
    vi.advanceTimersByTime(300);
    wheel(100);
    expect(turn).toHaveBeenCalledTimes(2);
  },
);

it("keeps the handed zones physical, including the menu and bottom band boundaries", () => {
  for (const dir of ["rtl", "ltr"] as const) {
    expect(resolveTapZone(0.299, 0.5, "right-hand", dir)).toBe("prev");
    expect(resolveTapZone(0.3, 0.5, "right-hand", dir)).toBe("menu");
    expect(resolveTapZone(0.62, 0.5, "right-hand", dir)).toBe("next");
    expect(resolveTapZone(0.9, 0.5, "left-hand", dir)).toBe("prev");
    expect(resolveTapZone(0.1, 0.5, "left-hand", dir)).toBe("next");
    expect(resolveTapZone(0.5, 0.72, "left-hand", dir)).toBe("next");
  }
});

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
