import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

import { useSidebar } from "../components/sidebar";
import { untuckLibrary } from "./library";
import { rubber, spring, SPRINGS, SWIPE } from "./motion";

/*
 * Two fingers across the sidebar's list change its space (aE7YA): the list follows them 1:1 and lets go to the next
 * past half its width or on a flick, rubber-banding past the last; past the first the Library comes in from the left
 * over the sidebar, and the same swipe back on the Library closes it. The window's tint goes with the swipe. Drawn
 * with `animate`, never styles.
 */

const tap = () => window.brigadier?.haptic("alignment");
const clamp = (n: number) => Math.min(Math.max(n, 0), 1);
/** The Library's width, strip and pane: how far a swipe goes to bring it in. */
const libraryWidth = (el: HTMLElement) => el.closest('[data-slot="sidebar-panel"]')?.querySelector<HTMLElement>(".library-page")?.offsetWidth || 1;
/** A paused animation held at one translateX, moved by `at`. */
function held(el: HTMLElement) {
  const moving = el.animate([{ translate: "0" }, { translate: "0" }], { duration: 1, fill: "forwards" });
  moving.pause();
  return { moving, at: (x: number) => (moving.effect as KeyframeEffect).setKeyframes([{ translate: `${x}px 0` }, { translate: `${x}px 0` }]) };
}

/**
 * Two fingers sideways on `area`, while `start(dx)` takes them: `move(x)` as they go (px, rightward positive), and
 * `end(x, speed)` (px a ms) as they lift (main's scroll news) or no wheel came for SWIPE.idleMs. The lift's momentum
 * is spent, not a new swipe.
 */
function useSideways(area: RefObject<HTMLElement | null>, on: { start: (dx: number) => boolean; move: (x: number) => void; end: (x: number, speed: number) => void }) {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let now: { x: number; speed: number; time: number; timer: number } | null = null;
    let spent = 0;
    const spend = () => {
      clearTimeout(spent);
      spent = window.setTimeout(() => (spent = 0), SWIPE.idleMs);
    };
    const finish = () => {
      const gesture = now;
      if (!gesture) return;
      now = null;
      clearTimeout(gesture.timer);
      latest.current.end(gesture.x, gesture.speed);
    };
    const onWheel = (event: WheelEvent) => {
      if (spent) {
        event.stopPropagation();
        spend();
        return;
      }
      if (!now && (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || !latest.current.start(-event.deltaX))) return;
      // Ours alone: the titlebar's Back/Forward swipe listens on the window.
      event.stopPropagation();
      now ??= { x: 0, speed: 0, time: event.timeStamp, timer: 0 };
      const gesture = now;
      gesture.x -= event.deltaX;
      gesture.speed = -event.deltaX / Math.max(event.timeStamp - gesture.time, 1);
      gesture.time = event.timeStamp;
      latest.current.move(gesture.x);
      clearTimeout(gesture.timer);
      gesture.timer = window.setTimeout(finish, SWIPE.idleMs);
    };
    const off = window.brigadier?.onScroll((news) => {
      if (news !== "lift" || !now) return;
      finish();
      spend();
    });
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      off?.();
      el.removeEventListener("wheel", onWheel);
    };
  }, [area]);
}

/** Past half the way, or a flick its way (`way` 1 rightward, -1 leftward). */
const lands = (past: number, speed: number, way: number) => past > SWIPE.page || speed * way > SWIPE.fast;

/**
 * `area` takes the wheel; `at` and `count` are the space showing and how many; `go` opens one; `tintOf(i)` is the colour
 * space i tints the window with (frame-ground's --tint, on the sidebar's wrapper).
 */
export function useSpaceSwipe(area: RefObject<HTMLElement | null>, at: number, count: number, go: (index: number) => void, tintOf: (index: number) => string) {
  const { open, setOpen, scrub } = useSidebar();
  const latest = useRef({ at, count, go, tintOf });
  latest.current = { at, count, go, tintOf };
  // The swipe under way: the list's hold, the tint's, which space it heads to; and the next list's start, once let go.
  const now = useRef<{ list: ReturnType<typeof held>; tint: Animation | null; to: number; paged: boolean; banged: boolean } | null>(null);
  const landing = useRef<{ from: number; list: Animation } | null>(null);
  const ground = () => area.current?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]') ?? null;
  // A new space's list comes in: from where the fingers let it go, or from its side on a click or a key.
  const shown = useRef(at);
  useLayoutEffect(() => {
    const el = area.current;
    const was = shown.current;
    shown.current = at;
    if (!el || was === at) return;
    const swiped = landing.current;
    landing.current = null;
    swiped?.list.cancel();
    const from = swiped ? swiped.from : Math.sign(at - was) * el.clientWidth;
    el.animate([{ translate: `${from}px 0` }, { translate: "0" }], spring(swiped ? SPRINGS.swipe : SPRINGS.space));
  }, [area, at]);
  useSideways(area, {
    start: () => open,
    move: (x) => {
      const el = area.current!;
      const { at, count, tintOf } = latest.current;
      if (!now.current) {
        ground()?.setAttribute("data-swiping", "");
        now.current = { list: held(el), tint: null, to: at, paged: false, banged: false };
      }
      const gesture = now.current;
      const step = x < 0 ? 1 : -1;
      const to = at + step;
      // Past the first: the list stays and the Library comes in over it.
      if (to < 0) {
        if (!gesture.paged) untuckLibrary();
        gesture.paged = true;
        gesture.list.at(0);
        scrub(clamp(x / libraryWidth(el)));
        return;
      }
      if (gesture.paged) scrub(0);
      // Past the last: it gives, with a tap as it's hit.
      if (to >= count) {
        if (!gesture.banged) tap();
        gesture.banged = true;
        gesture.list.at(-step * rubber(Math.abs(x)));
        return;
      }
      gesture.list.at(x);
      // The tint, scrubbed toward the space the swipe heads to.
      const wrapper = ground();
      if (!wrapper) return;
      if (!gesture.tint || gesture.to !== to) {
        gesture.tint?.cancel();
        gesture.tint = wrapper.animate([{ "--tint": tintOf(at) }, { "--tint": tintOf(to) }], { duration: 1000, fill: "forwards" });
        gesture.tint.pause();
        gesture.to = to;
      }
      gesture.tint.currentTime = clamp(Math.abs(x) / (el.clientWidth || 1)) * 1000;
    },
    end: (x, speed) => {
      const el = area.current!;
      const gesture = now.current!;
      now.current = null;
      const { at, count, go, tintOf } = latest.current;
      const step = x < 0 ? 1 : -1;
      const to = at + step;
      const width = el.clientWidth || 1;
      const wrapper = ground();
      // The tint eases from where the swipe left it to the space it lands on.
      const tintNow = wrapper && getComputedStyle(wrapper).getPropertyValue("--tint");
      gesture.tint?.cancel();
      const done = () => wrapper?.removeAttribute("data-swiping");
      if (to < 0) {
        const library = lands(x / libraryWidth(el), speed, 1);
        setOpen(!library, { how: SPRINGS.library, quiet: true });
        if (library) tap();
      } else if (gesture.paged) setOpen(true, { how: SPRINGS.library, quiet: true });
      const leaves = to >= 0 && to < count && lands(Math.abs(x) / width, speed, -step);
      const motion = spring(SPRINGS.swipe);
      if (leaves) {
        tap();
        landing.current = { from: x + step * width, list: gesture.list.moving };
        go(to);
      } else {
        const from = getComputedStyle(el).translate;
        gesture.list.moving.cancel();
        if (from !== "none") el.animate([{ translate: from }, { translate: "0" }], motion);
      }
      if (wrapper && tintNow && gesture.tint) wrapper.animate([{ "--tint": tintNow }, { "--tint": tintOf(leaves ? to : at) }], motion).finished.then(done, done);
      else done();
    },
  });
}

/** Two fingers leftward on the Library close it the same way, back to the sidebar. */
export function useLibrarySwipe(area: RefObject<HTMLElement | null>) {
  const { open, setOpen, scrub } = useSidebar();
  useSideways(area, {
    start: (dx) => !open && dx < 0,
    move: (x) => scrub(clamp(1 + Math.min(x, 0) / libraryWidth(area.current!))),
    end: (x, speed) => {
      const back = lands(-Math.min(x, 0) / libraryWidth(area.current!), speed, -1);
      setOpen(back, { how: SPRINGS.library, quiet: true });
      if (back) tap();
    },
  });
}
