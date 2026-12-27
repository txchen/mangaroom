import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadTheme, resolveTheme, setTheme } from "../src/lib/theme.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("follows system changes only when no override is selected", () => {
  expect(resolveTheme("system", false)).toBe("light");
  expect(resolveTheme("system", true)).toBe("dark");
  expect(resolveTheme("light", true)).toBe("light");
  expect(resolveTheme("dark", false)).toBe("dark");
});

it("persists each selection and ignores invalid storage", () => {
  const store = new Map([["mangaroom:ui-theme:v1", "other"]]);
  vi.stubGlobal("window", {
    localStorage: { getItem: store.get.bind(store), setItem: store.set.bind(store) },
  });
  expect(loadTheme()).toBe("system");
  for (const theme of ["light", "dark", "system"] as const) {
    setTheme(theme);
    expect(store.get("mangaroom:ui-theme:v1")).toBe(theme);
    expect(loadTheme()).toBe(theme);
  }
});
