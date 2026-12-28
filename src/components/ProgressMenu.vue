<script setup lang="ts">
import { ref, useId, watch } from "vue";
import type { UnitSummary } from "../../shared/types.ts";
import { isCompleted } from "../../shared/unit-progress.ts";
import { useI18n } from "../lib/i18n.ts";

const props = defineProps<{ units: UnitSummary[]; unit?: UnitSummary; disabled: boolean }>();
const emit = defineEmits<{ select: [action: "mark-read" | "clear", unit?: UnitSummary] }>();
const { t } = useI18n();
const id = useId();
const panel = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);

const native =
  typeof HTMLElement.prototype.togglePopover === "function" &&
  typeof HTMLElement.prototype.showPopover === "function";
function close() {
  if (native) panel.value?.hidePopover();
  else open.value = false;
}
function toggle() {
  if (native) panel.value?.togglePopover({ source: trigger.value });
  else open.value = !open.value;
}
watch(
  open,
  (visible, _, onCleanup) => {
    if (!visible) return;
    const menu = panel.value!;
    function position() {
      const rect = trigger.value!.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > innerHeight) return close();
      const { offsetWidth: width, offsetHeight: height } = menu;
      menu.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) + "px";
      menu.style.top =
        (rect.bottom + height + 12 > innerHeight ? rect.top - height - 4 : rect.bottom + 4) + "px";
    }
    if (!native) {
      const dismiss = (event: PointerEvent) => {
        if (!menu.contains(event.target as Node) && !trigger.value?.contains(event.target as Node))
          close();
      };
      const escape = (event: KeyboardEvent) => {
        if (event.key === "Escape") close();
      };
      window.addEventListener("pointerdown", dismiss);
      window.addEventListener("keydown", escape);
      onCleanup(() => {
        window.removeEventListener("pointerdown", dismiss);
        window.removeEventListener("keydown", escape);
      });
    }
    position();
    menu.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    onCleanup(() => {
      window.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    });
  },
  { flush: "post" },
);

function select(action: "mark-read" | "clear") {
  close();
  emit("select", action, props.unit);
}
</script>

<template>
  <button
    type="button"
    ref="trigger"
    class="more-btn"
    :disabled="disabled"
    :aria-label="unit ? t('moreUnit', { title: unit.title }) : t('more')"
    :popovertarget="id"
    :aria-controls="id"
    :aria-expanded="open"
    @click.stop.prevent="toggle"
  >
    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <circle v-for="x in [4, 10, 16]" :key="x" :cx="x" cy="10" r="1.6" />
    </svg>
  </button>
  <Teleport to="body" :disabled="native">
    <div
      :id="id"
      :hidden="!native && !open"
      ref="panel"
      :popover="native ? 'auto' : undefined"
      class="progress-menu"
      role="group"
      :aria-label="unit ? unit.title : t('more')"
      @beforetoggle="open = $event.newState === 'open'"
      @click.stop.prevent
    >
      <button v-if="units.some((u) => !isCompleted(u))" type="button" @click="select('mark-read')">
        {{ t(unit ? "markRead" : "markAllRead") }}
      </button>
      <button v-if="units.some((u) => u.progress)" type="button" @click="select('clear')">
        {{ t(unit ? "clearProgress" : "clearAllProgress") }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.more-btn {
  flex: none;
  inline-size: max(2.4rem, var(--target-size));
  block-size: max(2.4rem, var(--target-size));
  background: transparent;
  color: var(--text-muted);
  padding: 0;
  border: none;
}
.more-btn:hover,
.more-btn[aria-expanded="true"] {
  background: var(--bg-hover);
  color: var(--text);
}
.progress-menu {
  z-index: 50;
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 0.3rem;
  background: var(--bg-elevated);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: var(--float-shadow);
}
.progress-menu button {
  display: flex;
  justify-content: start;
  width: 100%;
  min-block-size: max(2.4rem, var(--target-size));
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
}
.progress-menu button:hover {
  background: var(--bg-hover);
}
</style>
