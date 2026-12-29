import { ref } from "vue";
import { formatBindingLabel, type BindingToken } from "./controller-bindings.ts";
import type { SeriesSummary, UnitKind } from "../../shared/types.ts";
import { en, type MessageKey } from "../locales/en.ts";
import { zhCN } from "../locales/zh-CN.ts";

export type Locale = "en" | "zh-CN";

const storageKey = "mangaroom:locale:v1";
const messages = { en, "zh-CN": zhCN };

export function detectLocale(languages: readonly string[]): Locale {
  return languages[0]?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function loadLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // Site storage may be disabled.
  }
  if (typeof navigator === "undefined") return "en";
  return detectLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

const locale = ref<Locale>(loadLocale());
if (typeof document !== "undefined") document.documentElement.lang = locale.value;

function setLocale(next: Locale) {
  locale.value = next;
  if (typeof document !== "undefined") document.documentElement.lang = next;
  try {
    window.localStorage.setItem(storageKey, next);
  } catch {
    // Keep the selection for this session.
  }
}

function toggleLocale() {
  setLocale(locale.value === "en" ? "zh-CN" : "en");
}

type Fields<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Fields<Rest>
  : never;

function t<K extends MessageKey>(
  key: K,
  ...args: Fields<(typeof en)[K]> extends never
    ? []
    : [Record<Fields<(typeof en)[K]>, string | number>]
): string {
  const message = messages[locale.value][key];
  const params: Record<string, string | number> | undefined = args[0];
  return params
    ? message.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))
    : message;
}

function formatUnitCount(kind: UnitKind, count: number, compact = false) {
  if (kind === "chapter") {
    return compact
      ? t(count === 1 ? "shortChapter" : "shortChapters", { count })
      : t(count === 1 ? "chapter" : "chapters", { count });
  }
  return compact
    ? t(count === 1 ? "shortVolume" : "shortVolumes", { count })
    : t(count === 1 ? "volume" : "volumes", { count });
}

function formatSeriesCount(series: SeriesSummary, compact = false) {
  if (series.unitKind !== "mixed")
    return formatUnitCount(series.unitKind, series.units.length, compact);
  const volumes = series.units.filter((unit) => unit.unitKind === "volume").length;
  return t("mixedCount", {
    volumes: formatUnitCount("volume", volumes, compact),
    chapters: formatUnitCount("chapter", series.units.length - volumes, compact),
  });
}

function formatPageProgress(page: number, total: number) {
  return t("pageProgress", { page, total });
}

function formatPages(count: number) {
  return t(count === 1 ? "onePage" : "pageCount", { count });
}

function formatPacks(count: number) {
  return t(count === 1 ? "pack" : "packs", { count });
}

export function useI18n() {
  return {
    locale,
    setLocale,
    toggleLocale,
    t,
    formatBindingLabel: (token: BindingToken) => formatBindingLabel(token, messages[locale.value]),
    formatUnitCount,
    formatSeriesCount,
    formatPageProgress,
    formatPages,
    formatPacks,
  };
}
