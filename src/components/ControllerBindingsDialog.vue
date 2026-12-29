<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import {
  actions,
  addBinding,
  bindingLimit,
  defaultBindings,
  keyboardToken,
  removeBinding,
  type BindingToken,
  type ControllerAction,
  type ControllerBindings,
} from "../lib/controller-bindings.ts";
import {
  closeModalDialog,
  handleDialogBackdropClick,
  openModalDialog,
} from "../lib/dialog-utils.ts";
import { useI18n } from "../lib/i18n.ts";

const { formatBindingLabel, t } = useI18n();
const bindings = defineModel<ControllerBindings>({ required: true });
defineProps<{ devices: string[] }>();
const emit = defineEmits<{
  capture: [record: ((token: BindingToken) => void) | null];
  close: [];
}>();
const dialog = ref<HTMLDialogElement | null>(null);
const recording = ref<ControllerAction | null>(null);

function cancel() {
  recording.value = null;
  emit("capture", null);
}

function record(token: BindingToken) {
  if (recording.value) addBinding(bindings.value, recording.value, token);
  cancel();
}

function bind(action: ControllerAction) {
  recording.value = action;
  emit("capture", record);
}

function keydown(event: KeyboardEvent) {
  if (!recording.value) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (event.key === "Escape") return cancel();
  const token = keyboardToken(event);
  if (token) record(token);
}

function close() {
  cancel();
  void closeModalDialog(dialog.value);
}

onMounted(() => {
  openModalDialog(dialog.value);
  window.addEventListener("keydown", keydown, true);
});
onBeforeUnmount(() => {
  cancel();
  window.removeEventListener("keydown", keydown, true);
});
</script>

<template>
  <dialog
    ref="dialog"
    class="mr-settings-dialog controller-dialog"
    closedby="any"
    aria-labelledby="controller-title"
    @close="emit('close')"
    @cancel.prevent="recording ? cancel() : close()"
    @click="handleDialogBackdropClick(dialog, $event, close)"
  >
    <div class="sheet">
      <h2 id="controller-title">{{ t("controllers") }}</h2>
      <div class="body">
        <p class="status" role="status" :class="{ connected: devices.length }">
          {{ devices.length ? devices.join(" · ") : t("controllerHint") }}
        </p>
        <section
          v-for="action in actions"
          :key="action"
          :aria-label="t(action)"
          :class="{ recording: recording === action }"
        >
          <h3>{{ t(action) }}</h3>
          <button v-if="recording === action" type="button" class="bind" @click="cancel">
            {{ t("cancel") }}
          </button>
          <button v-else type="button" class="bind" @click="bind(action)">{{ t("bind") }}</button>
          <p v-if="recording === action" role="status">
            {{ t("recording") }}
            <span v-if="bindings[action].length === bindingLimit">
              {{
                t("replaces", {
                  label: formatBindingLabel(bindings[action][bindingLimit - 1]),
                })
              }}
            </span>
          </p>
          <div v-else class="chips">
            <button
              v-for="token in bindings[action]"
              :key="token"
              type="button"
              :aria-label="t('removeBinding', { label: formatBindingLabel(token) })"
              @click="removeBinding(bindings, token)"
            >
              {{ formatBindingLabel(token) }} <span aria-hidden="true">×</span>
            </button>
          </div>
        </section>
      </div>
      <footer>
        <button
          type="button"
          @click="
            cancel();
            bindings = defaultBindings();
          "
        >
          {{ t("resetBindings") }}
        </button>
        <button type="button" autofocus @click="close">{{ t("done") }}</button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.controller-dialog {
  position: fixed;
  z-index: 10;
}
@media (min-width: 721px) {
  dialog.controller-dialog {
    inline-size: min(34rem, 94vw);
    max-inline-size: 34rem;
  }
}
.sheet {
  display: flex;
  flex-direction: column;
  max-block-size: 84vh;
  max-block-size: 84dvh;
  padding: 0 1rem max(0.55rem, env(safe-area-inset-bottom, 0px));
}
h2 {
  padding: 1rem 0 0.75rem;
  font-size: 1.1rem;
}
.body {
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-inline: -0.5rem;
}
p {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.status {
  padding: 0.65rem 0.75rem;
  border-radius: 0.75rem;
  color: var(--text-muted);
  background: var(--bg-subtle);
}
.connected::before {
  content: "●";
  margin-right: 0.45rem;
  color: var(--accent);
}
section {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.35rem 0.6rem;
  padding: 0.55rem 0.5rem;
}
section + section,
footer {
  border-top: 1px solid var(--border-subtle);
}
h3 {
  font-size: 0.9rem;
  font-weight: 550;
}
.recording {
  box-shadow: inset 0 0 0 1px var(--accent);
  border-radius: 0.75rem;
  background: var(--bg-subtle);
}
section p,
.chips {
  grid-column: 1;
}
section p span {
  display: block;
  color: var(--text-muted);
}
button {
  background: none;
  border: 0;
  border-radius: 999px;
  color: var(--accent);
  font-size: 0.88rem;
  font-weight: 600;
  min-block-size: 2.5rem;
}
.bind {
  grid-column: 2;
  grid-row: 1 / 3;
  min-block-size: max(2.1rem, var(--target-size));
  padding-inline: 0.7rem;
  background: var(--bg-subtle);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.chips button {
  min-block-size: 2rem;
  padding: 0.2rem 0.55rem;
  gap: 0.4rem;
  border: 1px solid var(--border);
  color: var(--text);
  font-size: 0.78rem;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.chips span {
  color: var(--text-muted);
}
button:hover {
  background: var(--bg-hover);
}
footer {
  display: flex;
  justify-content: space-between;
  padding-top: 0.4rem;
}
footer button:first-child {
  font-weight: 400;
  color: var(--text-muted);
}
</style>
