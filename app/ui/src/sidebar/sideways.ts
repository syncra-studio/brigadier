import { type RefObject, useCallback, useEffect, useRef } from "react";

import { SWIPE } from "./motion";

/*
 * Native NSEvent-phase horizontal swipe recognizer for the sidebar and Library.
 * Driven strictly by macOS NSEventPhase (.began / .changed / .ended / .cancelled) and momentumPhase
 * forwarded from crates/panel (src/scroll.m) — no timer heuristics. Uses Arc's 0.5 scroll scale and
 * reports release velocity in scaled pt per 60 Hz frame so commit uses Arc's >= 5.0 threshold.
 */

const PHASE_BEGAN = 1;
const PHASE_CHANGED = 4;
const PHASE_ENDED = 8;
const PHASE_CANCELLED = 16;
const PHASE_MAY_BEGIN = 32;

const FRAME_MS = 1000 / 60;
const VEL_WINDOW_MS = 45;
const REST_MS = 60;
// Arc decompile: discrete horizontal mouse wheel space switch (0.25 s cooldown, 0.05 s delta reset gap, >= 1.0 threshold).
const WHEEL_COOLDOWN_MS = 250;
const WHEEL_RESET_MS = 50;

/** Whether an inner element inside `limit` (like overflowing footer space icons) scrolls horizontally toward `deltaX`. */
function scrollsSideways(from: EventTarget | null, limit: HTMLElement, deltaX: number): boolean {
  for (let at = from instanceof Element ? from : null; at && at !== limit; at = at.parentElement) {
    const { overflowX } = getComputedStyle(at);
    if ((overflowX === "auto" || overflowX === "scroll") && (deltaX < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
  }
  return false;
}

type SidewaysHandlers = {
  /** Called on the first horizontal movement of a trackpad gesture; return true to own it. */
  start: (dx: number) => boolean;
  /** Called on each .changed event with accumulated scaled displacement `x` (pt, rightward positive) and the velocity a lift now would have. */
  move: (x: number, vel: number) => void;
  /** Called on .ended with total scaled displacement `x` and release velocity `vel` (scaled pt / 16.67 ms frame). */
  end: (x: number, vel: number) => void;
  /** Called on .cancelled: snap back cleanly without changing space. */
  cancel: () => void;
  /** Called on a discrete non-trackpad horizontal wheel notch (-1 previous, +1 next). */
  step?: (dir: -1 | 1) => void;
};

/**
 * Two-finger horizontal swipe over `area`, driven directly by native macOS NSEvent phases when available.
 * Momentum is ignored and its DOM wheel events are swallowed while the sidebar owns the gesture, while a
 * new `.began` starts the next swipe immediately even mid-momentum or mid-settle.
 */
export function useSideways(area: RefObject<HTMLElement | null>, on: SidewaysHandlers) {
  const latest = useRef(on);
  latest.current = on;
  const abortRef = useRef<() => void>(() => {});

  useEffect(() => {
    const el = area.current;
    if (!el) return;

    type Mode = "idle" | "arming" | "active" | "ignored";
    let mode: Mode = "idle";
    let swallowMomentum = false;
    let x = 0;
    let lastDx = 0;
    let lastMoveAt = 0;
    let samples: { t: number; x: number }[] = [];
    let wheelAccum = 0;
    let wheelAt = 0;
    let wheelStepAt = 0;

    const releaseVelocity = (now: number) => {
      if (now - lastMoveAt > REST_MS) return 0;
      if (samples.length >= 2) {
        const first = samples[0]!;
        const last = samples[samples.length - 1]!;
        const dt = last.t - first.t;
        if (dt >= 4) return ((last.x - first.x) / dt) * FRAME_MS;
      }
      return lastDx;
    };

    const finishActive = (now: number) => {
      const total = x;
      const vel = releaseVelocity(now);
      mode = "idle";
      swallowMomentum = true;
      samples = [];
      latest.current.end(total, vel);
    };

    abortRef.current = () => {
      if (mode !== "active" && mode !== "arming") return;
      mode = "ignored";
      samples = [];
    };

    const subscribe = window.brigadier?.onScrollWheel;

    const onNative = (ev: { phase: number; momentumPhase: number; dx: number; dy: number; precise: boolean; timestamp: number; x: number; y: number }) => {
      const { phase, momentumPhase, dx, dy, precise, timestamp } = ev;

      // Non-trackpad discrete horizontal wheel (Arc: 0.25 s cooldown, 0.05 s reset gap, >= 1.0 threshold).
      if (!precise && phase === 0 && momentumPhase === 0) {
        if (Math.abs(dx) <= Math.abs(dy)) return;
        const target = document.elementFromPoint(ev.x, ev.y);
        if (!target || !el.contains(target) || scrollsSideways(target, el, -dx)) return;
        if (timestamp - wheelAt > WHEEL_RESET_MS) wheelAccum = 0;
        wheelAccum += dx;
        wheelAt = timestamp;
        if (Math.abs(wheelAccum) >= 1 && timestamp - wheelStepAt >= WHEEL_COOLDOWN_MS) {
          wheelStepAt = timestamp;
          const dir: -1 | 1 = wheelAccum < 0 ? 1 : -1;
          wheelAccum = 0;
          latest.current.step?.(dir);
        }
        return;
      }

      // Momentum events never move the track or block a fresh .began.
      if (momentumPhase !== 0) {
        if (momentumPhase & (PHASE_ENDED | PHASE_CANCELLED)) swallowMomentum = false;
        return;
      }

      if (phase & PHASE_MAY_BEGIN) {
        swallowMomentum = false;
        return;
      }

      if (phase & PHASE_BEGAN) {
        swallowMomentum = false;
        if (mode === "active") finishActive(timestamp);
        const target = document.elementFromPoint(ev.x, ev.y);
        if (!target || !el.contains(target)) {
          mode = "ignored";
          return;
        }
        mode = "arming";
        x = 0;
        lastDx = 0;
        lastMoveAt = timestamp;
        samples = [];
        if (dx === 0 && dy === 0) return;
      }

      if (phase & (PHASE_BEGAN | PHASE_CHANGED)) {
        if (mode === "arming") {
          if (dx === 0 && dy === 0) return;
          const target = document.elementFromPoint(ev.x, ev.y);
          if (Math.abs(dx) <= Math.abs(dy) || scrollsSideways(target, el, -dx)) {
            mode = "ignored";
            return;
          }
          const scaled = dx * SWIPE.scale;
          if (!latest.current.start(scaled)) {
            mode = "ignored";
            return;
          }
          mode = "active";
          x = 0;
          samples = [{ t: timestamp, x: 0 }];
        }
        if (mode === "active") {
          const scaled = dx * SWIPE.scale;
          x += scaled;
          if (scaled !== 0) {
            lastDx = scaled;
            lastMoveAt = timestamp;
          }
          samples.push({ t: timestamp, x });
          while (samples.length > 2 && timestamp - samples[0]!.t > VEL_WINDOW_MS) samples.shift();
          latest.current.move(x, releaseVelocity(timestamp));
        }
        return;
      }

      if (phase & PHASE_ENDED) {
        if (mode === "active") finishActive(timestamp);
        else mode = "idle";
        return;
      }

      if (phase & PHASE_CANCELLED) {
        if (mode === "active") {
          mode = "idle";
          swallowMomentum = false;
          samples = [];
          latest.current.cancel();
        } else {
          mode = "idle";
        }
      }
    };

    // Stop DOM wheel propagation (preventing window Back/Forward and list jitter) while the sidebar owns the gesture or its momentum.
    let fallbackTimer = 0;
    const onWheel = (event: WheelEvent) => {
      if (subscribe) {
        if (mode === "active" || (swallowMomentum && Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
          event.preventDefault();
          event.stopPropagation();
        } else if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && !scrollsSideways(event.target, el, event.deltaX)) {
          event.stopPropagation();
        }
        return;
      }
      // Non-macOS / browser fallback when native NSEvent phases are unavailable.
      if (mode === "idle") {
        if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || scrollsSideways(event.target, el, event.deltaX)) return;
        const scaled = -event.deltaX * SWIPE.scale;
        if (!latest.current.start(scaled)) return;
        mode = "active";
        x = 0;
        lastDx = 0;
        lastMoveAt = event.timeStamp;
        samples = [{ t: event.timeStamp, x: 0 }];
      }
      if (mode !== "active") return;
      event.preventDefault();
      event.stopPropagation();
      const scaled = -event.deltaX * SWIPE.scale;
      x += scaled;
      if (scaled !== 0) {
        lastDx = scaled;
        lastMoveAt = event.timeStamp;
      }
      samples.push({ t: event.timeStamp, x });
      while (samples.length > 2 && event.timeStamp - samples[0]!.t > VEL_WINDOW_MS) samples.shift();
      latest.current.move(x, releaseVelocity(event.timeStamp));
      clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(() => {
        if (mode === "active") finishActive(performance.now());
        swallowMomentum = false;
      }, 120);
    };

    const off = subscribe?.(onNative);
    el.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      clearTimeout(fallbackTimer);
      off?.();
      el.removeEventListener("wheel", onWheel, { capture: true });
    };
  }, [area]);

  return useCallback(() => abortRef.current(), []);
}
