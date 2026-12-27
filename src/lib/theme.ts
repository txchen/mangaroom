import { computed, onUnmounted, ref, watchEffect } from "vue";

export type Theme = "system" | "light" | "dark";
const storageKey = "mangaroom:ui-theme:v1";
const cycle = { system: "light", light: "dark", dark: "system" } as const;

export function resolveTheme(theme: Theme, prefersDark: boolean) {
  return theme === "system" ? (prefersDark ? "dark" : "light") : theme;
}

export function loadTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Follow the system when storage is unavailable.
  }
  return "system";
}

const theme = ref<Theme>(loadTheme());
export const readerColors = { black: "#000000", dark: "#181a1f", white: "#f4f4f1" };
const readerColor = ref<string | null>(null);

export function setTheme(next: Theme) {
  theme.value = next;
  try {
    window.localStorage.setItem(storageKey, next);
  } catch {
    // The in-memory override still applies.
  }
}

export function setReaderColor(color: string | null) {
  readerColor.value = color;
}

// Mounted once by the app shell. System changes must not repaint the reader canvas.
export function useTheme() {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const prefersDark = ref(media.matches);
  const update = () => {
    prefersDark.value = media.matches;
  };
  media.addEventListener("change", update);
  onUnmounted(() => media.removeEventListener("change", update));

  watchEffect(() => {
    const active = resolveTheme(theme.value, prefersDark.value);
    const root = document.documentElement;
    root.dataset.theme = active;
    root.style.backgroundColor = readerColor.value ?? "";
    document.body.style.backgroundColor = readerColor.value ?? "";
    document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')!.content = active;
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content =
      readerColor.value ?? getComputedStyle(root).getPropertyValue("--bg").trim();
  });

  const nextTheme = computed(() => cycle[theme.value]);
  return { theme, nextTheme, cycleTheme: () => setTheme(nextTheme.value) };
}
