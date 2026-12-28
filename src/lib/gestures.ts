import type { ReadingDirection, TapZonePreset } from "../../shared/types.ts";
import { swipeOffset, type Turn } from "./pager.ts";
import { resolveTapZone } from "./tap-zones.ts";

export { resolveTapZone, type TapZoneAction } from "./tap-zones.ts";

export interface TransformState {
  scale: number;
  tx: number;
  ty: number;
  isDragging?: boolean;
}

export interface GestureCallbacks {
  onTurn: (direction: Turn) => void;
  onRelease: (direction: Turn | null, offset: number) => void;
  onToggleHud: () => void;
  onTransformChange: (state: TransformState) => void;
  canNext?: () => boolean;
  canPrev?: () => boolean;
  getTapZonePreset?: () => TapZonePreset;
  getReadingDirection?: () => ReadingDirection;
  canWheelPage?: () => boolean;
  isEnabled?: () => boolean;
}

const EDGE_DEAD_ZONE_PX = 24;
const SWIPE_THRESHOLD_PX = 48;
const SWIPE_FLICK_MIN_PX = 24;
const SWIPE_FLICK_VELOCITY = 0.42; // px per ms
const DOUBLE_TAP_WINDOW_MS = 160;
const DOUBLE_TAP_DISTANCE_PX = 34;
const MIN_SCALE = 1;
const MAX_SCALE = 4;

interface Point {
  x: number;
  y: number;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Custom Pointer Events gesture engine for the manga stage (`touch-action: none`).
 * Handles directional tap zones, finger-following horizontal swipe with iOS edge dead-zones,
 * double-tap zoom, 2-finger pinch-to-zoom, and 1-finger drag-to-pan when zoomed.
 */
export function attachStageGestures(
  element: HTMLElement,
  callbacks: GestureCallbacks,
): { resetZoom: () => void; setZoom: (nextScale: number) => void; destroy: () => void } {
  const pointers = new Map<number, Point>();
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let isDragging = false;

  let downPoint: Point | null = null;
  let downTime = 0;
  let peakDx = 0;
  let recentDx = 0;
  let recentTime = 0;
  let reversedAt = -Infinity;
  let downPointerType = "mouse";
  let downNearEdge = false;
  let moved = false;
  let wasPinching = false;
  let swipeAxis: "none" | "horizontal" | "vertical" = "none";

  let panStart: Point | null = null;
  let panOriginTx = 0;
  let panOriginTy = 0;

  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartMid: Point = { x: 0, y: 0 };
  let pinchOriginTx = 0;
  let pinchOriginTy = 0;
  let pinchFocus: Point = { x: 0, y: 0 };

  let lastTapTime = 0;
  let lastTapPoint: Point | null = null;
  let singleTapTimer: number | null = null;

  const activeCanvas = () => element.querySelector(".pager-slot:not([inert]) .spread-canvas");

  const clampPan = (nextScale: number, nextTx: number, nextTy: number) => {
    if (nextScale <= 1.01) {
      return { tx: 0, ty: 0 };
    }
    const rect = element.getBoundingClientRect();
    const canvas = activeCanvas();
    const maxTx = ((nextScale - 1) * Math.max(rect.width, canvas?.clientWidth ?? 0)) / 2;
    const maxTy = ((nextScale - 1) * Math.max(rect.height, canvas?.clientHeight ?? 0)) / 2;
    return {
      tx: Math.max(-maxTx, Math.min(maxTx, nextTx)),
      ty: Math.max(-maxTy, Math.min(maxTy, nextTy)),
    };
  };

  const emitTransform = () => {
    callbacks.onTransformChange({ scale, tx, ty, isDragging });
  };

  const setZoom = (nextScale: number, focus?: Point) => {
    const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
    isDragging = false;
    if (clampedScale <= 1.01) {
      scale = 1;
      tx = 0;
      ty = 0;
      emitTransform();
      return;
    }

    if (focus) {
      const rect = element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ratio = clampedScale / scale;
      const rawTx = (cx - focus.x) * (ratio - 1) + tx * ratio;
      const rawTy = (cy - focus.y) * (ratio - 1) + ty * ratio;
      const clamped = clampPan(clampedScale, rawTx, rawTy);
      scale = clampedScale;
      tx = clamped.tx;
      ty = clamped.ty;
    } else {
      const clamped = clampPan(clampedScale, tx, ty);
      scale = clampedScale;
      tx = clamped.tx;
      ty = clamped.ty;
    }
    emitTransform();
  };

  const resetZoom = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    isDragging = false;
    emitTransform();
  };

  const dispatchTapZone = (pt: Point) => {
    if (callbacks.isEnabled?.() === false) return;
    if (scale > 1.02) return callbacks.onToggleHud();
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normX = (pt.x - rect.left) / rect.width;
    const normY = (pt.y - rect.top) / rect.height;
    const preset = callbacks.getTapZonePreset ? callbacks.getTapZonePreset() : "right-left";
    const direction = callbacks.getReadingDirection ? callbacks.getReadingDirection() : "rtl";
    const action = resolveTapZone(normX, normY, preset, direction);
    if (action === "menu") callbacks.onToggleHud();
    else callbacks.onTurn(action);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (callbacks.isEnabled && !callbacks.isEnabled()) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    // Ignore interactions starting on HUD buttons/inputs/dialogs.
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, dialog, [data-hud]")) return;

    element.setPointerCapture?.(e.pointerId);
    const pt = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, pt);

    if (pointers.size === 1) {
      const rect = element.getBoundingClientRect();
      downPoint = pt;
      downTime = recentTime = performance.now();
      peakDx = recentDx = 0;
      reversedAt = -Infinity;
      downPointerType = e.pointerType;
      downNearEdge = pt.x - rect.left < EDGE_DEAD_ZONE_PX || rect.right - pt.x < EDGE_DEAD_ZONE_PX;
      moved = false;
      wasPinching = false;
      swipeAxis = "none";

      if (scale > 1.02) {
        panStart = pt;
        panOriginTx = tx;
        panOriginTy = ty;
      }
    } else if (pointers.size === 2) {
      if (singleTapTimer !== null) {
        window.clearTimeout(singleTapTimer);
        singleTapTimer = null;
        lastTapPoint = null;
      }
      if (swipeAxis === "horizontal" && scale <= 1.02) {
        tx = 0;
        ty = 0;
      }
      swipeAxis = "none";
      isDragging = true;
      wasPinching = true;
      const [p1, p2] = [...pointers.values()];
      pinchStartDist = Math.max(10, distance(p1, p2));
      pinchStartScale = scale;
      pinchStartMid = midpoint(p1, p2);
      pinchOriginTx = tx;
      pinchOriginTy = ty;
      const rect = (activeCanvas() ?? element).getBoundingClientRect();
      pinchFocus = {
        x: pinchStartMid.x - rect.left - rect.width / 2,
        y: pinchStartMid.y - rect.top - rect.height / 2,
      };
    }
  };

  const isForward = (dx: number) =>
    dx > 0 === ((callbacks.getReadingDirection?.() ?? "rtl") === "rtl");
  const canSwipe = (dx: number) =>
    (isForward(dx) ? callbacks.canNext : callbacks.canPrev)?.() ?? true;

  function trackSwipe(dx: number) {
    const now = performance.now();
    if (Math.abs(dx) >= Math.abs(peakDx)) peakDx = dx;
    if (now - recentTime <= 100 && (recentDx - dx) * Math.sign(peakDx) >= 16) reversedAt = now;
    if (now - recentTime > 100 || Math.abs(dx) > Math.abs(recentDx)) {
      recentTime = now;
      recentDx = dx;
    }
  }

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    const pt = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, pt);

    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const currentDist = Math.max(10, distance(p1, p2));
      const currentMid = midpoint(p1, p2);
      const nextScale = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, pinchStartScale * (currentDist / pinchStartDist)),
      );
      const growth = nextScale / pinchStartScale - 1;
      const nextTx = pinchOriginTx + currentMid.x - pinchStartMid.x - pinchFocus.x * growth;
      const nextTy = pinchOriginTy + currentMid.y - pinchStartMid.y - pinchFocus.y * growth;
      const clamped = clampPan(nextScale, nextTx, nextTy);
      scale = nextScale;
      tx = clamped.tx;
      ty = clamped.ty;
      isDragging = true;
      emitTransform();
      return;
    }

    if (pointers.size === 1 && downPoint) {
      const dx = pt.x - downPoint.x;
      const dy = pt.y - downPoint.y;

      if (distance(downPoint, pt) > 8) {
        moved = true;
      }

      if (scale > 1.02 && panStart) {
        const clamped = clampPan(
          scale,
          panOriginTx + (pt.x - panStart.x),
          panOriginTy + (pt.y - panStart.y),
        );
        tx = clamped.tx;
        ty = clamped.ty;
        isDragging = true;
        emitTransform();
        return;
      }

      // Live finger-following horizontal drag feedback when unzoomed and outside edge dead-zones.
      if (scale <= 1.02 && !downNearEdge) {
        if (swipeAxis === "none" && Math.hypot(dx, dy) > 8) {
          swipeAxis = Math.abs(dx) >= Math.abs(dy) * 1.15 ? "horizontal" : "vertical";
        }
        if (swipeAxis === "horizontal") {
          if (singleTapTimer !== null && lastTapPoint) {
            window.clearTimeout(singleTapTimer);
            singleTapTimer = null;
            dispatchTapZone(lastTapPoint);
            lastTapPoint = null;
          }
          trackSwipe(dx);
          tx = swipeOffset(dx, !canSwipe(dx));
          ty = 0;
          isDragging = true;
          emitTransform();
        }
      }
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    const endPoint = { x: e.clientX, y: e.clientY };
    pointers.delete(e.pointerId);

    if (pointers.size === 1 && scale > 1.02) {
      const [remaining] = pointers.values();
      downPoint = panStart = remaining;
      panOriginTx = tx;
      panOriginTy = ty;
    }
    if (pointers.size > 0) return;

    const start = downPoint;
    const activeSwipeAxis = swipeAxis;
    downPoint = null;
    panStart = null;
    swipeAxis = "none";

    if (wasPinching) {
      isDragging = false;
      if (scale < 1.05) {
        resetZoom();
      } else {
        emitTransform();
      }
      wasPinching = false;
      return;
    }

    if (!start) return;

    const dx = endPoint.x - start.x;
    const dy = endPoint.y - start.y;
    const elapsed = Math.max(1, performance.now() - downTime);
    const velocity = Math.abs(dx) / elapsed;

    // Horizontal swipe navigation when unzoomed and started outside edge dead-zones.
    if (scale <= 1.02 && !downNearEdge && activeSwipeAxis === "horizontal") {
      trackSwipe(dx);
      const retreat = Math.abs(peakDx) - dx * Math.sign(peakDx);
      const cancelled = retreat >= 32 || (retreat >= 16 && performance.now() - reversedAt <= 100);
      const meetsSwipe =
        !cancelled &&
        (Math.abs(dx) >= SWIPE_THRESHOLD_PX ||
          (Math.abs(dx) >= SWIPE_FLICK_MIN_PX && velocity >= SWIPE_FLICK_VELOCITY)) &&
        Math.abs(dx) > Math.abs(dy) * 1.2;

      const turn = meetsSwipe && canSwipe(dx) ? (isForward(dx) ? "next" : "prev") : null;
      const offset = tx;
      resetZoom();
      callbacks.onRelease(turn, offset);
      return;
    }

    if (scale > 1.02 && isDragging) {
      isDragging = false;
      emitTransform();
    }

    if (moved) return;

    // Tap / double-tap detection.
    // On mouse, dispatch tap zones immediately so rapid clicks flip pages or toggle HUD cleanly.
    if (downPointerType === "touch") {
      const now = performance.now();
      if (
        lastTapPoint &&
        now - lastTapTime <= DOUBLE_TAP_WINDOW_MS &&
        distance(lastTapPoint, endPoint) <= DOUBLE_TAP_DISTANCE_PX
      ) {
        if (singleTapTimer !== null) {
          window.clearTimeout(singleTapTimer);
          singleTapTimer = null;
        }
        lastTapTime = 0;
        lastTapPoint = null;
        if (scale > 1.05) {
          resetZoom();
        } else {
          setZoom(2.2, endPoint);
        }
        return;
      }

      if (singleTapTimer !== null && lastTapPoint) {
        window.clearTimeout(singleTapTimer);
        dispatchTapZone(lastTapPoint);
      }
      lastTapTime = now;
      lastTapPoint = endPoint;
      singleTapTimer = window.setTimeout(() => {
        singleTapTimer = null;
        lastTapPoint = null;
        dispatchTapZone(endPoint);
      }, DOUBLE_TAP_WINDOW_MS);
    } else dispatchTapZone(endPoint);
  };

  const onPointerCancel = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      const hadDrag = isDragging && scale <= 1.02;
      downPoint = null;
      panStart = null;
      wasPinching = false;
      swipeAxis = "none";
      isDragging = false;
      if (hadDrag) {
        const offset = tx;
        resetZoom();
        callbacks.onRelease(null, offset);
      } else emitTransform();
    }
  };

  let wheelTime = -Infinity;
  let wheelDistance = 0;
  let wheelLocked = false;
  const onWheel = (e: WheelEvent) => {
    if (
      e.ctrlKey ||
      scale > 1.02 ||
      pointers.size ||
      callbacks.isEnabled?.() === false ||
      !callbacks.canWheelPage?.() ||
      Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5
    )
      return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelTime > 240) {
      wheelDistance = 0;
      wheelLocked = false;
    }
    wheelTime = now;
    if (wheelLocked) return;
    wheelDistance +=
      e.deltaX * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? element.clientWidth : 1);
    if (Math.abs(wheelDistance) < SWIPE_THRESHOLD_PX) return;
    wheelLocked = true;
    callbacks.onTurn(isForward(-wheelDistance) ? "next" : "prev");
  };
  element.addEventListener("wheel", onWheel, { passive: false });

  // Keep two-finger gestures out of the native fit-mode scroller.
  const onTouchMove = (e: TouchEvent) => {
    if (pointers.size === 2 && e.cancelable) e.preventDefault();
  };
  element.addEventListener("touchmove", onTouchMove, { passive: false });
  element.addEventListener("pointerdown", onPointerDown);
  element.addEventListener("pointermove", onPointerMove);
  element.addEventListener("pointerup", onPointerUp);
  element.addEventListener("pointercancel", onPointerCancel);

  return {
    resetZoom,
    setZoom: (s) => setZoom(s),
    destroy() {
      if (singleTapTimer !== null) window.clearTimeout(singleTapTimer);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerCancel);
    },
  };
}
