import { expect, it } from "vite-plus/test";
import { pagerWindow, swipeOffset, turnDuration } from "../src/lib/pager.ts";

it("tracks fingers exactly, rubber-bands only blocked edges, and re-centers the incoming slot", () => {
  for (const direction of ["ltr", "rtl"] as const) {
    const [current, prev, next] = pagerWindow(2, 5, null, direction, 390, true);
    expect(current.x).toBe(0);
    expect(next.x).toBe(direction === "rtl" ? -406 : 406);
    expect(prev.x).toBe(-next.x);
    expect(swipeOffset(-next.x / 2, false)).toBe(-next.x / 2);
    expect(Math.abs(swipeOffset(next.x, true))).toBeLessThan(56);
    const [center, back] = pagerWindow(next.position, 5, null, direction, 390, true);
    expect(center.position).toBe(3);
    expect(back.position).toBe(current.position);
    expect(back.x).toBe(current.x - next.x);
  }
});

it("inserts exactly one reversible card before a unit crossing", () => {
  const [, prev, next] = pagerWindow(0, 1, null, "rtl", 400, true);
  expect(prev.card).toBe("prev");
  expect(next.card).toBe("next");
  const [center, back, forward] = pagerWindow(0, 1, "next", "rtl", 400, true);
  expect(center.card).toBe("next");
  expect(back.position).toBe(0);
  expect(forward).toMatchObject({ edge: "next", card: null });
  expect(pagerWindow(0, 1, null, "rtl", 400, false)[2]).toMatchObject({ edge: "next", card: null });
});

it("skips animation when skimming or motion is reduced", () => {
  expect(turnDuration(false, false, false)).toBe(170);
  expect(turnDuration(false, true, false)).toBe(0);
  expect(turnDuration(true, true, false)).toBe(220);
  expect(turnDuration(true, false, true)).toBe(0);
});
