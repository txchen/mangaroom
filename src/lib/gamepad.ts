import { repeats, type BindingToken, type ControllerAction } from "./controller-bindings.ts";

type Capture = (token: BindingToken) => void;
interface GamepadHandlers {
  devices(names: string[]): void;
  resolve(token: BindingToken): ControllerAction | undefined;
  dispatch(action: ControllerAction): void;
}

function connectedPads() {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") {
      return Array.from(navigator.getGamepads()).filter((pad): pad is Gamepad => !!pad?.connected);
    }
  } catch {
    // Some browsers expose the API but block it by permissions policy.
  }
  return [];
}

function shortName(id: string) {
  const name = id.replace(/\s*\([^)]*(?:vendor|product|standard gamepad)[^)]*\)$/i, "").trim();
  return name.length > 36 ? name.slice(0, 35) + "…" : name || "Gamepad";
}

export function startGamepads(handlers: GamepadHandlers) {
  const pads = new Map<number, { id: string; held: Map<BindingToken, number> }>();
  let frame: number | undefined;
  let capture: Capture | null = null;

  function update(snapshot = false) {
    if (document.visibilityState === "hidden") return pause();

    const connected = connectedPads();
    let changed = false;
    for (const index of pads.keys()) {
      if (!connected.some((pad) => pad.index === index)) {
        pads.delete(index);
        changed = true;
      }
    }
    const now = performance.now();
    for (const pad of connected) {
      if (pads.get(pad.index)?.id !== pad.id) {
        pads.set(pad.index, { id: pad.id, held: new Map() });
        changed = true;
      }
      const { held } = pads.get(pad.index)!;
      function sample(token: BindingToken, active: boolean, released: boolean) {
        if (released) {
          held.delete(token);
          return;
        }
        const deadline = held.get(token);
        if (snapshot) {
          if (active || deadline !== undefined) held.set(token, Infinity);
          return;
        }
        if (deadline === undefined ? !active : now < deadline) return;
        held.set(token, Infinity);
        if (capture) {
          const record = capture;
          capture = null;
          record(token);
          return;
        }
        const action = handlers.resolve(token);
        if (!action || (deadline !== undefined && !repeats(action))) return;
        handlers.dispatch(action);
        if (repeats(action)) held.set(token, now + (deadline === undefined ? 380 : 180));
      }
      pad.buttons.forEach((button, index) => {
        const pressed = button.pressed || button.value > 0.5;
        sample(`pad:btn:${index}`, pressed, !pressed);
      });
      pad.axes.forEach((value, index) => {
        const threshold = capture && !snapshot ? 0.65 : 0.6;
        sample(`pad:axis:${index}:pos`, value >= threshold, value < 0.35);
        sample(`pad:axis:${index}:neg`, value <= -threshold, value > -0.35);
      });
    }
    if (changed) handlers.devices(connected.map((pad) => shortName(pad.id)));
    if (!connected.length) pause();
    else if (frame === undefined)
      frame = requestAnimationFrame(() => {
        frame = undefined;
        update();
      });
  }

  function pause() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  const poll = () => update();
  const snapshot = () => update(true);
  window.addEventListener("gamepadconnected", poll);
  window.addEventListener("gamepaddisconnected", poll);
  document.addEventListener("visibilitychange", snapshot);
  snapshot();

  return {
    capture(next: Capture | null) {
      if (!capture && !next) return;
      capture = next;
      snapshot();
    },
    stop() {
      pause();
      window.removeEventListener("gamepadconnected", poll);
      window.removeEventListener("gamepaddisconnected", poll);
      document.removeEventListener("visibilitychange", snapshot);
    },
  };
}
