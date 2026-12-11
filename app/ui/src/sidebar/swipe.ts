import { type RefObject, useEffect, useRef } from "react";

import { rubber, spring, SWIPE } from "./motion";

/*
 * Two fingers across the sidebar's list change its space (aE7YA): the list follows them, rubber-banding past the first
 * or last, and the window's tint goes with the swipe's progress, not on letting go. Drawn with `animate`, never styles.
 */

type Gesture = { x: number; at: number; speed: number; timer: number; list: Animation; tint: Animation | null; to: number; past: boolean };

/**
 * `area` takes the wheel; `at` and `count` are the space showing and how many; `go` opens one; `tintOf(i)` is the colour
 * space i tints the window with (frame-ground's --tint, on the sidebar's wrapper).
 */
export function useSpaceSwipe(area: RefObject<HTMLElement | null>, at: number, count: number, go: (index: number) => void, tintOf: (index: number) => string) {
  const latest = useRef({ at, count, go, tintOf });
  latest.current = { at, count, go, tintOf };
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let now: Gesture | null = null;
    const ground = () => el.closest<HTMLElement>('[data-slot="sidebar-wrapper"]');
    const settle = (gesture: Gesture) => {
      const { at, count, go, tintOf } = latest.current;
      const width = el.clientWidth || 1;
      const past = Math.abs(gesture.x) / width;
      const step = gesture.x < 0 ? 1 : -1;
      const to = at + step;
      const leaves = to >= 0 && to < count && (past > SWIPE.page || (past > SWIPE.flick && gesture.speed > SWIPE.fast));
      const { easing, duration } = spring(SWIPE.settle);
      const from = getComputedStyle(el).transform;
      gesture.list.cancel();
      gesture.tint?.pause();
      const wrapper = ground();
      const tintNow = wrapper && getComputedStyle(wrapper).getPropertyValue("--tint");
      gesture.tint?.cancel();
      const done = () => wrapper?.removeAttribute("data-swiping");
      if (leaves) {
        go(to);
        // The next space's list comes in from where the finger left the last one.
        el.animate([{ transform: `translateX(${gesture.x + step * width}px)` }, { transform: "translateX(0)" }], { duration, easing });
      } else el.animate([{ transform: from }, { transform: "translateX(0)" }], { duration, easing });
      if (wrapper && tintNow) wrapper.animate([{ "--tint": tintNow }, { "--tint": tintOf(leaves ? to : at) }], { duration, easing }).finished.then(done, done);
      else done();
    };
    const onWheel = (event: WheelEvent) => {
      const { at, count, tintOf } = latest.current;
      if (!now && (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || count < 2)) return;
      // Ours alone: the titlebar's Back/Forward swipe listens on the window.
      event.stopPropagation();
      const time = event.timeStamp;
      if (!now) {
        const wrapper = ground();
        wrapper?.setAttribute("data-swiping", "");
        now = { x: 0, at: time, speed: 0, timer: 0, list: el.animate([{ transform: "translateX(0)" }], { duration: 1, fill: "forwards" }), tint: null, to: at, past: false };
        now.list.pause();
      }
      const gesture = now;
      gesture.x -= event.deltaX;
      gesture.speed = Math.abs(event.deltaX) / Math.max(time - gesture.at, 1);
      gesture.at = time;
      const step = gesture.x < 0 ? 1 : -1;
      const to = at + step;
      const edge = to < 0 || to >= count;
      const shown = edge ? -step * rubber(Math.abs(gesture.x)) : gesture.x;
      (gesture.list.effect as KeyframeEffect).setKeyframes([{ transform: `translateX(${shown}px)` }]);
      // The tint, scrubbed toward the space the swipe heads to.
      const wrapper = ground();
      if (wrapper && !edge) {
        if (!gesture.tint || gesture.to !== to) {
          gesture.tint?.cancel();
          gesture.tint = wrapper.animate([{ "--tint": tintOf(at) }, { "--tint": tintOf(to) }], { duration: 1000, fill: "forwards" });
          gesture.tint.pause();
          gesture.to = to;
        }
        gesture.tint.currentTime = Math.min(Math.abs(gesture.x) / (el.clientWidth || 1), 1) * 1000;
      }
      // A tap on the trackpad as the swipe passes the point where letting go opens the next space.
      const past = !edge && Math.abs(gesture.x) / (el.clientWidth || 1) > SWIPE.page;
      if (past !== gesture.past) {
        gesture.past = past;
        if (past) window.brigadier?.haptic("alignment");
      }
      clearTimeout(gesture.timer);
      gesture.timer = window.setTimeout(() => {
        now = null;
        settle(gesture);
      }, SWIPE.idleMs);
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => el.removeEventListener("wheel", onWheel);
  }, [area]);
}
