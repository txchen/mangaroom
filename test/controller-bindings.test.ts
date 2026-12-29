import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  actionFor,
  addBinding,
  defaultBindings,
  formatBindingLabel,
  keyboardToken,
  removeBinding,
  type BindingToken,
  type ControllerAction,
} from "../src/lib/controller-bindings.ts";
import { loadControllerBindings, saveControllerBindings } from "../src/lib/device-prefs.ts";
import { startGamepads } from "../src/lib/gamepad.ts";
import { zhCN } from "../src/locales/zh-CN.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("normalizes physical and code-less HID keys and labels controller inputs", () => {
  expect(keyboardToken({ code: "KeyK", key: "j" })).toBe("key:KeyK");
  expect(keyboardToken({ code: "", key: "k" })).toBe("key:KeyK");
  expect(keyboardToken({ code: "", key: " " })).toBe("key:Space");
  expect(keyboardToken({ code: "", key: "PageDown" })).toBe("key:PageDown");
  expect(keyboardToken({ code: "ShiftLeft", key: "Shift" })).toBeNull();
  expect(keyboardToken({ code: "", key: "Control" })).toBeNull();
  expect(formatBindingLabel("key:KeyK")).toBe("K");
  expect(formatBindingLabel("key:ArrowUp")).toBe("↑");
  expect(formatBindingLabel("pad:btn:5")).toBe("RB (Btn 5)");
  expect(formatBindingLabel("pad:btn:13")).toBe("D-Pad ↓");
  expect(formatBindingLabel("pad:btn:14", zhCN)).toBe("按键 14");
  expect(formatBindingLabel("pad:axis:0:pos")).toBe("Stick X+");
});

it("moves bindings, caps full rows, and restores a clean device-local setup", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const setup = loadControllerBindings();
  addBinding(setup, "nextPage", "key:KeyK");
  addBinding(setup, "nextPage", "key:KeyK");
  expect(setup.nextPage).toEqual(["key:KeyK", "key:PageDown", "pad:btn:0", "pad:btn:5"]);
  addBinding(setup, "prevUnit", "pad:btn:0");
  expect(actionFor(setup, "pad:btn:0")).toBe("prevUnit");
  expect(setup.nextPage).not.toContain("pad:btn:0");
  removeBinding(setup, "pad:btn:3");
  saveControllerBindings(setup);
  expect(loadControllerBindings()).toEqual(setup);
  expect(loadControllerBindings().toggleSpreadOffset).toEqual([]);
  saveControllerBindings(defaultBindings());
  expect(loadControllerBindings()).toEqual(defaultBindings());
  const [key] = storage.keys();
  storage.set(
    key,
    JSON.stringify({
      nextPage: [
        "pad:btn:-1",
        "pad:axis:0:left",
        null,
        "key:Shift",
        "key:",
        "key:KeyJ",
        "key:KeyJ",
        "pad:axis:1:neg",
      ],
      prevPage: ["key:KeyJ", "pad:btn:14", "pad:btn:15", "pad:btn:16", "pad:btn:17", "pad:btn:18"],
    }),
  );
  expect(loadControllerBindings()).toMatchObject({
    nextPage: ["key:KeyJ", "pad:axis:1:neg"],
    prevPage: ["pad:btn:14", "pad:btn:15", "pad:btn:16", "pad:btn:17"],
    toggleHud: defaultBindings().toggleHud,
  });
  storage.set(key, "{");
  expect(loadControllerBindings()).toEqual(defaultBindings());
});

function controller() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const pad = {
    id: "Mini (Vendor: 1234 Product: 5678)",
    index: 0,
    connected: false,
    buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
    axes: [0],
  };
  const getGamepads = vi.fn(() => [pad.connected ? pad : null]);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { getGamepads });
  let frame: (() => void) | undefined;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = undefined;
  });
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const bindings = defaultBindings();
  addBinding(bindings, "toggleHud", "pad:axis:0:neg");
  const dispatch = vi.fn<(action: ControllerAction) => void>();
  const devices = vi.fn();
  const start = () =>
    startGamepads({
      devices,
      resolve: (token: BindingToken) => actionFor(bindings, token),
      dispatch,
    });
  function tick(ms = 16) {
    now += ms;
    const next = frame;
    frame = undefined;
    next?.();
  }
  return {
    pad,
    dispatch,
    getGamepads,
    devices,
    start,
    tick,
    connect: (connected: boolean) => {
      pad.connected = connected;
      win.dispatchEvent(new Event(connected ? "gamepadconnected" : "gamepaddisconnected"));
    },
    visibility: (state: string) => {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

it("sleeps when disconnected and repeats only held page turns after 380/180 ms", () => {
  const { start, connect, pad, tick, getGamepads, devices, dispatch } = controller();
  const engine = start();
  tick();
  expect(getGamepads).toHaveBeenCalledTimes(1);
  connect(true);
  expect(devices).toHaveBeenCalledWith(["Mini"]);
  pad.buttons[0].value = 0.51;
  pad.buttons[2].pressed = pad.buttons[7].pressed = true;
  tick();
  tick(379);
  expect(dispatch.mock.calls.flat()).toEqual(["nextPage", "toggleHud", "nextUnit"]);
  tick(1);
  tick(179);
  expect(dispatch).toHaveBeenCalledTimes(4);
  tick(1);
  expect(dispatch.mock.calls.slice(3).flat()).toEqual(["nextPage", "nextPage"]);
  connect(false);
  expect(devices).toHaveBeenLastCalledWith([]);
  getGamepads.mockClear();
  tick(500);
  expect(getGamepads).not.toHaveBeenCalled();
  engine.stop();
});

it("snapshots held controls at startup and resume and applies stick hysteresis", () => {
  const { start, pad, tick, getGamepads, visibility, dispatch } = controller();
  pad.connected = true;
  pad.buttons[0].pressed = true;
  const engine = start();
  tick(500);
  expect(dispatch).not.toHaveBeenCalled();
  for (const value of [-0.59, -0.6, -0.35, -0.9, -0.34, -0.8]) {
    pad.axes[0] = value;
    tick();
  }
  expect(dispatch.mock.calls.flat()).toEqual(["toggleHud", "toggleHud"]);
  visibility("hidden");
  pad.buttons[1].pressed = true;
  getGamepads.mockClear();
  tick(500);
  expect(getGamepads).not.toHaveBeenCalled();
  visibility("visible");
  tick(500);
  expect(dispatch).toHaveBeenCalledTimes(2);
  pad.buttons[1].pressed = false;
  tick();
  pad.buttons[1].pressed = true;
  tick();
  expect(dispatch).toHaveBeenLastCalledWith("prevPage");
  engine.stop();
});

it("records one fresh crossing or button and suppresses held capture inputs", () => {
  const { start, pad, tick, dispatch } = controller();
  pad.connected = true;
  const engine = start();
  const record = vi.fn();
  pad.buttons[0].pressed = true;
  pad.axes[0] = -0.8;
  engine.capture(record);
  tick(600);
  pad.axes[0] = 0.64;
  tick();
  expect(record).not.toHaveBeenCalled();
  pad.axes[0] = 0.65;
  tick();
  engine.capture(record);
  pad.buttons[1].pressed = true;
  tick();
  tick(600);
  expect(record.mock.calls.flat()).toEqual(["pad:axis:0:pos", "pad:btn:1"]);
  expect(dispatch).not.toHaveBeenCalled();
  engine.stop();
});
