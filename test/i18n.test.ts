import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { detectLocale, loadLocale, useI18n } from "../src/lib/i18n.ts";
import { en, type MessageKey } from "../src/locales/en.ts";
import { zhCN } from "../src/locales/zh-CN.ts";

describe("UI languages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shares every nonempty message and placeholder", () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(en[key].trim()).not.toBe("");
      expect(zhCN[key].trim()).not.toBe("");
      const fields = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort();
      expect(fields(zhCN[key])).toEqual(fields(en[key]));
    }
  });

  it.each([
    ["zh-CN", "zh-CN"],
    ["zh-TW", "zh-CN"],
    ["en-US", "en"],
  ])("detects %s", (language, expected) => {
    expect(detectLocale([language, "zh"])).toBe(expected);
  });

  it("persists overrides and interpolates values without interpreting book data", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: store.get.bind(store),
        setItem: store.set.bind(store),
      },
    });
    vi.stubGlobal("navigator", { languages: [], language: "zh-TW" });
    expect(loadLocale()).toBe("zh-CN");
    const { t, setLocale, toggleLocale, formatUnitCount, formatPageProgress } = useI18n();
    setLocale("en");
    expect(store.get("mangaroom:locale:v1")).toBe("en");
    expect(loadLocale()).toBe("en");
    expect(t("dismissZones")).toBe("Tap anywhere to close");
    expect(t("seriesCount", { count: 0 })).toBe("0 series");
    expect(formatUnitCount("chapter", 1)).toBe("1 Chapter");
    expect(t("nextTitle", { title: "$& {count}" })).toBe("Next: $& {count}");
    toggleLocale();
    expect(loadLocale()).toBe("zh-CN");
    expect(t("dismissZones")).toBe("轻点任意位置关闭");
    expect(t("seriesCount", { count: 3 })).toBe("3 部作品");
    expect(formatUnitCount("volume", 3)).toBe("3 卷");
    expect(formatPageProgress(2, 10)).toBe("第 2 / 10 页");
  });
});
