import { en } from "../locales/en.ts";

export const actions = [
  "nextPage",
  "prevPage",
  "nextUnit",
  "prevUnit",
  "toggleSpreadOffset",
  "toggleHud",
] as const;

export type ControllerAction = (typeof actions)[number];
export type BindingToken =
  | `key:${string}`
  | `pad:btn:${number}`
  | `pad:axis:${number}:${"pos" | "neg"}`;
export type ControllerBindings = Record<ControllerAction, BindingToken[]>;
export const bindingLimit = 4;

export function defaultBindings(): ControllerBindings {
  return {
    nextPage: ["key:PageDown", "pad:btn:0", "pad:btn:5", "pad:btn:13"],
    prevPage: ["key:PageUp", "pad:btn:1", "pad:btn:4", "pad:btn:12"],
    nextUnit: ["pad:btn:7"],
    prevUnit: ["pad:btn:6"],
    toggleSpreadOffset: ["pad:btn:3"],
    toggleHud: ["pad:btn:2", "pad:btn:9"],
  };
}

const modifier = /^(?:Shift|Control|Alt|Meta|OS)(?:Left|Right)?$|^AltGraph$/;

export function keyboardToken({
  code,
  key,
}: Pick<KeyboardEvent, "code" | "key">): BindingToken | null {
  if (modifier.test(code) || modifier.test(key)) return null;
  let value = code;
  if (!value || value === "Unidentified") {
    if (key === " " || key === "Spacebar") value = "Space";
    else if (/^[a-z]$/i.test(key)) value = "Key" + key.toUpperCase();
    else if (/^\d$/.test(key)) value = "Digit" + key;
    else value = key;
  }
  if (
    !value ||
    value === "Unidentified" ||
    value === "Dead" ||
    value.length > 48 ||
    /\s/.test(value)
  )
    return null;
  return `key:${value}`;
}

function isToken(value: unknown): value is BindingToken {
  if (typeof value !== "string") return false;
  if (value.startsWith("key:")) {
    const code = value.slice(4);
    return /^[A-Za-z][A-Za-z0-9]*$|^.$/u.test(code) && keyboardToken({ code, key: "" }) === value;
  }
  return /^pad:(?:btn:(?:0|[1-9]\d{0,2})|axis:(?:0|[1-9]\d{0,2}):(?:pos|neg))$/.test(value);
}

export function sanitizeBindings(raw: unknown): ControllerBindings {
  const bindings = defaultBindings();
  if (!raw || typeof raw !== "object") return bindings;
  const seen = new Set<BindingToken>();
  for (const action of actions) {
    const tokens = (raw as Record<string, unknown>)[action];
    const valid: BindingToken[] = [];
    for (const token of Array.isArray(tokens) ? tokens : bindings[action]) {
      if (!isToken(token) || seen.has(token)) continue;
      seen.add(token);
      valid.push(token);
      if (valid.length === bindingLimit) break;
    }
    bindings[action] = valid;
  }
  return bindings;
}

export function actionFor(bindings: ControllerBindings, token: BindingToken) {
  return actions.find((action) => bindings[action].includes(token));
}

export function removeBinding(bindings: ControllerBindings, token: BindingToken) {
  const owner = actionFor(bindings, token);
  if (owner) bindings[owner] = bindings[owner].filter((item) => item !== token);
}

export function addBinding(
  bindings: ControllerBindings,
  action: ControllerAction,
  token: BindingToken,
) {
  if (bindings[action].includes(token)) return;
  removeBinding(bindings, token);
  bindings[action].unshift(token);
  if (bindings[action].length > bindingLimit) bindings[action].pop();
}

export function repeats(action: ControllerAction) {
  return action === "nextPage" || action === "prevPage";
}

const arrows = new Map([
  ["ArrowUp", "↑"],
  ["ArrowDown", "↓"],
  ["ArrowLeft", "←"],
  ["ArrowRight", "→"],
]);
const buttons = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start"];

type LabelStrings = Record<"spaceKey" | "padButton" | "padStick" | "padAxis" | "padDpad", string>;

export function formatBindingLabel(token: BindingToken, labels: LabelStrings = en): string {
  if (token.startsWith("key:")) {
    const code = token.slice(4);
    if (code === "Space") return labels.spaceKey;
    return arrows.get(code) ?? code.replace(/^(?:Key(?=[A-Z]$)|Digit(?=\d$))/, "");
  }
  const [, type, index, direction] = token.split(":");
  const i = Number(index);
  if (type === "axis") {
    const axis = i < 2 ? `${labels.padStick} ${i === 0 ? "X" : "Y"}` : `${labels.padAxis} ${i}`;
    return axis + (direction === "pos" ? "+" : "−");
  }
  if (i === 12 || i === 13) return `${labels.padDpad} ${i === 12 ? "↑" : "↓"}`;
  const label = `${labels.padButton} ${i}`;
  return buttons[i] ? `${buttons[i]} (${label})` : label;
}
