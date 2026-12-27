<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink, RouterView, useRoute } from "vue-router";
import { onAuthExpired } from "./lib/api.ts";
import { flushPendingProgressQueue } from "./lib/progress-sync.ts";

import { useTheme } from "./lib/theme.ts";
import { useI18n } from "./lib/i18n.ts";

const { locale, toggleLocale, t } = useI18n();
const { theme, nextTheme, cycleTheme } = useTheme();
const themeLabel = computed(() =>
  t("theme", { current: t(theme.value), next: t(nextTheme.value) }),
);
const route = useRoute();
const isReaderRoute = computed(() => route.name === "reader");
const isOnline = ref(typeof navigator !== "undefined" ? navigator.onLine : true);
const authExpired = ref(false);

const handleOnline = () => {
  isOnline.value = true;
  void flushPendingProgressQueue();
};
const handleOffline = () => {
  isOnline.value = false;
};

let unsubAuth: (() => void) | null = null;

onMounted(() => {
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  unsubAuth = onAuthExpired(() => {
    authExpired.value = true;
  });
});

onUnmounted(() => {
  window.removeEventListener("online", handleOnline);
  window.removeEventListener("offline", handleOffline);
  unsubAuth?.();
});
</script>

<template>
  <div class="app-shell">
    <header v-if="!isReaderRoute" class="top-nav">
      <div class="top-nav-inner">
        <RouterLink to="/" class="brand">
          <svg
            width="25"
            height="25"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="1.65"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M12 6.25Q8 3 2 4.5v14q6-1.5 10 1.75 4-3.25 10-1.75v-14Q16 3 12 6.25v14" />
          </svg>
          <span class="brand-name">MangaRoom</span>
        </RouterLink>
        <nav class="nav-links" :aria-label="t('primary')">
          <RouterLink to="/" active-class="is-active">{{ t("library") }}</RouterLink>
          <RouterLink to="/cache" active-class="is-active">{{ t("offline") }}</RouterLink>
        </nav>
        <button
          class="language"
          data-testid="language-toggle"
          :title="t('switchLanguage')"
          :aria-label="t('switchLanguage')"
          @click="toggleLocale"
        >
          <span :lang="locale === 'en' ? 'zh-CN' : 'en'">{{ t("languageButton") }}</span>
        </button>
        <button
          class="theme"
          data-testid="theme-toggle"
          :title="themeLabel"
          :aria-label="themeLabel"
          @click="cycleTheme"
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linejoin="round"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <g v-if="theme === 'system'">
              <rect x="2.5" y="4" width="19" height="13" rx="2" />
              <path d="M12 17v3m-4 0h8" />
            </g>
            <g v-else-if="theme === 'light'">
              <circle cx="12" cy="12" r="4" />
              <path
                d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
              />
            </g>
            <path v-else d="M20.8 14.5A9 9 0 0 1 9.5 3.2a9 9 0 1 0 11.3 11.3Z" />
          </svg>
        </button>
      </div>
    </header>

    <div v-if="!isOnline && !isReaderRoute" class="auth-banner" role="status">
      {{ t("disconnected") }}
    </div>
    <div v-if="authExpired" class="auth-banner" role="alert">
      <span>{{ t("expired") }}</span>
      <a href="/?reauth=1" class="btn-primary auth-action">{{ t("signIn") }}</a>
    </div>

    <main :class="isReaderRoute ? 'reader-main' : 'page-main'">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.app-shell {
  min-block-size: 100vh;
  min-block-size: 100dvh;
  display: flex;
  flex-direction: column;
}

.top-nav {
  position: sticky;
  top: 0;
  z-index: 30;
  background: var(--bg-glass);
  backdrop-filter: blur(18px) saturate(1.2);
  border-bottom: 1px solid var(--border-subtle);
  padding-top: env(safe-area-inset-top, 0px);
}

.top-nav-inner,
.page-main {
  inline-size: 100%;
  max-inline-size: 78rem;
  margin-inline: auto;
  padding-inline: max(var(--gutter), env(safe-area-inset-left, 0px))
    max(var(--gutter), env(safe-area-inset-right, 0px));
}
.top-nav-inner,
.brand,
.nav-links,
.nav-links a {
  display: flex;
  align-items: center;
  white-space: nowrap;
}
.top-nav-inner {
  min-block-size: var(--header-height);
  gap: 0.6rem;
}
.brand {
  margin-right: auto;
  gap: 0.55rem;
  font-weight: 700;
  font-size: 1.14rem;
  letter-spacing: -0.04em;
}
.nav-links {
  gap: 1.5rem;
  margin-right: 1rem;
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--text-muted);
}
.nav-links a {
  justify-content: center;
}
.nav-links a:hover,
.nav-links .is-active {
  color: var(--text);
}
.nav-links .is-active {
  font-weight: 650;
}
.top-nav button {
  background: transparent;
  border: 0;
  padding: 0;
}
.language span {
  min-inline-size: 2.7rem;
  padding: 0.24rem 0.45rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 600;
}
.theme {
  inline-size: max(2.25rem, var(--target-size));
  aspect-ratio: 1;
}
.language:hover span,
.theme:hover {
  background: var(--bg-hover);
}

.auth-banner {
  background: var(--bg-subtle);
  padding: 0.65rem 1rem;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  flex-wrap: wrap;
  font-size: 0.875rem;
}
.auth-action {
  padding: 0.35rem 0.8rem;
  border-radius: 999px;
}

.page-main {
  flex: 1;
  padding-block: clamp(1.5rem, 3.6vw, 3rem) max(3rem, env(safe-area-inset-bottom, 0px));
}

.reader-main {
  flex: 1;
  display: flex;
}

@media (max-width: 540px) {
  .top-nav-inner {
    gap: 0.28rem;
    padding-right: max(0.4rem, env(safe-area-inset-right, 0px));
  }
  .brand {
    font-size: 1rem;
    gap: 0.35rem;
  }
  .brand svg {
    width: 22px;
  }
  .nav-links {
    font-size: 0.82rem;
    gap: 0.6rem;
    margin-right: 0.4rem;
  }
}
@media (max-width: 359px) {
  .brand-name {
    position: absolute;
    clip-path: inset(50%);
  }
}
</style>
