import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

import { useSidebar } from "../components/sidebar";
import { rubber, spring, type Spring, SPRINGS, SWIPE } from "./motion";
import { useSideways } from "./sideways";

/*
 * Horizontal space track driven by native macOS NSEvent phases (sideways.ts).
 * Moves spaces 1:1 with Arc's 0.5 scroll scale and commits on velocity >= 5 (scaled pt/frame) or past half.
 * Past the first space the strip gives a little and springs back. Past the last space,
 * a soft edge shadow and white outline + circle pull out from the right edge and fill to a solid white disc
 * at 23.5 pt damped pull. Letting go while armed opens New space from the right.
 * Drawn with `animate`, never inline styles.
 */

const clamp = (n: number, min = 0, max = 1) => Math.min(Math.max(n, min), max);
// Circumference of the r=12.25 progress ring SVG circle (2π * 12.25).
const RING_C = 77;
/** The ground's three colours (theme.css's frame-ground), given joined by "|". */
const groundFrame = (tint: string) => {
  const [g1, g2, g3] = tint.split("|");
  return { "--g1": g1!, "--g2": g2!, "--g3": g3! };
};
const groundRead = (el: Element) => {
  const style = getComputedStyle(el);
  return ["--g1", "--g2", "--g3"].map((name) => style.getPropertyValue(name)).join("|");
};
const BAND_REST = { opacity: 0, transform: "translate(0px, -50%)" };

type SpaceGesture = {
  baseAt: number; slideW: number; startP: number;
  p: number; ring: boolean; armed: boolean;
  /** As Arc, one swipe moves one step: the spaces it may reach, and whether New space is next. */
  lo: number; hi: number; toNew: boolean;
  /** The space the swipe heads to and its tint, faded in over the ground as it goes. */
  nextI: number; nextTint: string;
};

type NewStep = {
  open: boolean;
  tint: () => string;
  onOpen: () => void;
};

/**
 * Horizontal space track + two-finger swipe: `area` receives the gesture, `viewport` clips the slides,
 * `track` is the flex strip of every space, `band` is the New space ring, and `edge` is its soft edge shadow.
 */
export function useSpaceSwipe(
  area: RefObject<HTMLElement | null>, viewport: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>,
  band: RefObject<HTMLElement | null>, edge: RefObject<HTMLElement | null>,
  spaceId: string, at: number, spaceIds: readonly string[],
  go: (index: number) => void, tintOf: (index: number) => string, newStep: NewStep,
) {
  const { open } = useSidebar();
  const count = spaceIds.length;
  const latest = useRef({ spaceId, at, count, spaceIds, go, tintOf, newStep, open });
  latest.current = { spaceId, at, count, spaceIds, go, tintOf, newStep, open };
  const gestureRef = useRef<SpaceGesture | null>(null);
  const trackAnim = useRef<Animation | null>(null);
  const bandAnim = useRef<Animation | null>(null);
  const arcAnim = useRef<Animation | null>(null);
  const edgeAnim = useRef<Animation | null>(null);
  // The ground's tint stays put while a space changes; the next one's fades in over it on .ground-next (theme.css frame-ground).
  const groundAnim = useRef<Animation | null>(null);
  const coverTint = useRef<Animation | null>(null);
  const coverOp = useRef<Animation | null>(null);
  const heldTint = useRef("");
  const coverTo = useRef("");
  const mounted = useRef(false);
  const prevSpaceId = useRef(spaceId);
  const prevAt = useRef(at);
  const settledBySwipe = useRef<string | null>(null);
  const swipeOpened = useRef(false);
  const ground = () => area.current?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]') ?? null;
  const cover = () => ground()?.querySelector<HTMLElement>(":scope > .ground-next") ?? null;
  const frameAt = (p: number) => ({ translate: `${-p * 100}% 0` });

  /** Visual continuous space index right now, read from layout only on gesture/transition start. */
  const positionOf = () => {
    const [vp, tr] = [viewport.current, track.current];
    return vp && tr && vp.clientWidth > 0 ? (vp.getBoundingClientRect().left - tr.getBoundingClientRect().left) / vp.clientWidth : latest.current.at;
  };
  const holdAnim = (ref: RefObject<Animation | null>, el: Element, kf: Keyframe[]) => {
    if (ref.current?.playState === "paused") return (ref.current.effect as KeyframeEffect).setKeyframes(kf);
    ref.current?.cancel();
    const anim = el.animate(kf, { duration: 1, fill: "forwards" });
    anim.pause();
    ref.current = anim;
  };
  // The strip's sides fade only while it slides (theme.css sidebar-slides): at rest, what's in it is crisp to its edges.
  const sliding = (on: boolean) => track.current?.parentElement?.toggleAttribute("data-sliding", on);
  const holdTrack = (p: number) => track.current && (sliding(true), holdAnim(trackAnim, track.current, [frameAt(p), frameAt(p)]));
  const springTrack = (fromP: number, toP: number, how: Spring | null) => {
    const tr = track.current;
    if (!tr) return;
    trackAnim.current?.cancel();
    const to = frameAt(toP);
    const run = !how || Math.abs(fromP - toP) < 1e-4
      ? tr.animate([to, to], { duration: 0, fill: "forwards" })
      : tr.animate([frameAt(fromP), to], { ...spring(how), fill: "forwards" });
    trackAnim.current = run;
    sliding(true);
    run.onfinish = () => trackAnim.current === run && sliding(false);
    return run;
  };
  const pullBand = (damped: number) => {
    const el = band.current;
    const sh = edge.current;
    const arc = el?.querySelector<SVGCircleElement>(".sidebar-new-arc") ?? null;
    if (!el) return;
    if (damped <= 0) {
      el.removeAttribute("data-armed");
      bandAnim.current?.cancel();
      bandAnim.current = null;
      arcAnim.current?.cancel();
      arcAnim.current = null;
      edgeAnim.current?.cancel();
      edgeAnim.current = null;
      return;
    }
    const k = clamp(damped / SWIPE.armPt);
    const tx = -Math.min(damped, SWIPE.armPt + 6);
    const frame = { opacity: clamp(k * 2.5), transform: `translate(${tx}px, -50%)` };
    holdAnim(bandAnim, el, [frame, frame]);
    if (arc) {
      const offset = RING_C * (1 - k);
      holdAnim(arcAnim, arc, [{ strokeDashoffset: offset }, { strokeDashoffset: offset }]);
    }
    if (sh) holdAnim(edgeAnim, sh, [{ opacity: k }, { opacity: k }]);
  };
  const releaseBand = (opened: boolean) => {
    const el = band.current;
    const sh = edge.current;
    const motion = spring(SPRINGS.swipe);
    if (el) {
      if (!opened) el.removeAttribute("data-armed");
      if (bandAnim.current) {
        const style = getComputedStyle(el);
        const from = { opacity: Number(style.opacity) || 0, transform: style.transform === "none" ? BAND_REST.transform : style.transform };
        bandAnim.current.cancel();
        const run = el.animate([from, opened ? { opacity: 0, transform: "translate(14px, -50%)" } : BAND_REST], motion);
        bandAnim.current = run;
        const done = () => {
          if (bandAnim.current !== run) return;
          run.cancel();
          bandAnim.current = null;
          el.removeAttribute("data-armed");
          arcAnim.current?.cancel();
          arcAnim.current = null;
        };
        run.finished.then(done, done);
      } else {
        el.removeAttribute("data-armed");
        arcAnim.current?.cancel();
        arcAnim.current = null;
      }
    }
    if (sh && edgeAnim.current) {
      const op = Number(getComputedStyle(sh).opacity) || 0;
      edgeAnim.current.cancel();
      const run = sh.animate([{ opacity: op }, { opacity: 0 }], motion);
      edgeAnim.current = run;
      const done = () => { if (edgeAnim.current === run) { run.cancel(); edgeAnim.current = null; } };
      run.finished.then(done, done);
    }
  };
  const holdGround = (tint: string) => {
    const wrapper = ground();
    if (!wrapper) return;
    wrapper.setAttribute("data-swiping", "");
    heldTint.current = tint;
    holdAnim(groundAnim, wrapper, [groundFrame(tint), groundFrame(tint)]);
  };
  const coverAt = (tint: string, opacity: number) => {
    const el = cover();
    if (!el) return;
    if (coverTo.current !== tint) {
      coverTo.current = tint;
      holdAnim(coverTint, el, [groundFrame(tint), groundFrame(tint)]);
    }
    holdAnim(coverOp, el, [{ opacity }, { opacity }]);
  };
  const coverOpacity = () => {
    const el = cover();
    return el && coverTo.current ? Number(getComputedStyle(el).opacity) || 0 : 0;
  };
  /** Holds the ground at what it shows now, the cover's tint part way over the held one, so the cover can start again. */
  const rebase = () => {
    const wrapper = ground();
    const w = coverOpacity();
    if (!wrapper || w === 0) return;
    groundAnim.current?.cancel();
    const mix = wrapper.animate([groundFrame(heldTint.current), groundFrame(coverTo.current)], { duration: 1, fill: "forwards" });
    mix.pause();
    mix.currentTime = w;
    groundAnim.current = mix;
    heldTint.current = groundRead(wrapper);
  };
  const dropTint = () => {
    for (const ref of [groundAnim, coverTint, coverOp]) {
      ref.current?.cancel();
      ref.current = null;
    }
    heldTint.current = coverTo.current = "";
    const wrapper = ground();
    if (!wrapper) return;
    // The ground takes its space's own tint while transitions are off, so none eases it after.
    groundRead(wrapper);
    wrapper.removeAttribute("data-swiping");
  };
  const scrubTint = (gesture: SpaceGesture, p: number) => {
    const max = Math.max(latest.current.count - 1, 0);
    const base = Math.min(gesture.baseAt, max);
    const cp = clamp(p, 0, max);
    const next = cp >= base ? Math.min(base + 1, max) : base - 1;
    if (gesture.nextI !== next) [gesture.nextI, gesture.nextTint] = [next, latest.current.tintOf(next)];
    coverAt(gesture.nextTint, next === base ? 0 : clamp(Math.abs(cp - base)));
  };
  const settleTintTo = (to: string, how: Spring) => {
    const el = cover();
    if (!heldTint.current || !el) return dropTint();
    const back = to === heldTint.current;
    if (!back && to !== coverTo.current) {
      rebase();
      coverAt(to, 0);
    }
    const from = coverOpacity();
    if (back && from === 0) return dropTint();
    coverOp.current?.cancel();
    const run = el.animate([{ opacity: from }, { opacity: back ? 0 : 1 }], { ...spring(how), fill: "forwards" });
    coverOp.current = run;
    const done = () => coverOp.current === run && dropTint();
    run.finished.then(done, done);
  };
  const settleTint = (target: number, how: Spring) => settleTintTo(latest.current.tintOf(target), how);

  /** Where letting go now lands: a flick moves a step, a slow drag the nearer space. */
  const landing = (gesture: SpaceGesture, x: number, vel: number) => {
    const maxP = Math.max(latest.current.count - 1, 0);
    const base = Math.min(gesture.baseAt, maxP);
    let target = Math.round(gesture.p);
    if (vel <= -SWIPE.vel) {
      const step = Math.floor(gesture.p + 1e-4) + 1;
      target = x < 0 ? Math.max(base + 1, step) : step;
    } else if (vel >= SWIPE.vel) {
      const step = Math.ceil(gesture.p - 1e-4) - 1;
      target = x > 0 ? Math.min(base - 1, step) : step;
    }
    return clamp(target, gesture.lo, gesture.hi);
  };

  const abortWheel = useSideways(area, {
    start: () => {
      const cur = latest.current;
      const vp = viewport.current;
      const el = area.current;
      if (!cur.open || !vp || !el) return false;
      const layer = cover();
      if (heldTint.current) rebase();
      else holdGround(cur.tintOf(cur.at));
      if (layer) holdAnim(coverOp, layer, [{ opacity: 0 }, { opacity: 0 }]);
      const maxP = Math.max(cur.count - 1, 0);
      let startP = positionOf();
      if (!cur.newStep.open && startP > maxP + 0.01) startP = maxP;
      const slideW = vp.clientWidth || 1;
      const from = Math.round(startP);
      gestureRef.current = {
        baseAt: cur.at, slideW, startP, p: startP, ring: false, armed: false, nextI: -1, nextTint: "",
        lo: clamp(from - 1, 0, maxP), hi: clamp(from + 1, 0, maxP), toNew: from >= maxP,
      };
      holdTrack(startP);
      return true;
    },
    move: (x) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const { lo, hi, toNew } = gesture;
      const p = gesture.startP - x / gesture.slideW;
      const from = clamp(p, lo, hi);
      // Past the last space it pulls, damped, and before the first it only gives. Else one step is as far as it goes.
      const damped = (p > hi ? toNew : lo === 0) ? rubber(Math.abs(p - from) * gesture.slideW) : 0;
      gesture.p = from + (Math.sign(p - from) * damped) / gesture.slideW;
      holdTrack(gesture.p);
      scrubTint(gesture, from);
      const ring = p > hi && toNew && !latest.current.newStep.open;
      if (ring !== gesture.ring) {
        gesture.ring = ring;
        gesture.armed = false;
        pullBand(0);
      }
      if (!ring) return;
      pullBand(damped);
      if (!gesture.armed && damped >= SWIPE.armPt) {
        gesture.armed = true;
        band.current?.setAttribute("data-armed", "");
        // Under the fingers, as macOS taps only there: letting go now opens New space.
        window.brigadier?.haptic("level");
      } else if (gesture.armed && damped < SWIPE.disarmPt) {
        gesture.armed = false;
        band.current?.removeAttribute("data-armed");
      }
    },
    end: (x, vel) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      const cur = latest.current;
      const { armed } = gesture;
      releaseBand(armed);
      if (armed) {
        holdTrack(gesture.p);
        settleTintTo(cur.newStep.tint(), SPRINGS.swipe);
        swipeOpened.current = true;
        cur.newStep.onOpen();
        return;
      }
      const target = landing(gesture, x, vel);
      const slide = springTrack(gesture.p, target, SPRINGS.swipe);
      settleTint(target, SPRINGS.swipe);
      if (target !== cur.at) {
        settledBySwipe.current = cur.spaceIds[target] ?? null;
        // The space's own render waits till the slide runs by itself: begun in one frame, the render holds the slide back.
        const land = () => cur.go(target);
        if (slide) void slide.ready.then(land, land);
        else land();
      }
    },
    cancel: () => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      const cur = latest.current;
      releaseBand(false);
      springTrack(gesture.p, cur.at, SPRINGS.swipe);
      settleTint(cur.at, SPRINGS.swipe);
    },
    step: (dir) => {
      const cur = latest.current;
      if (!cur.open) return;
      const maxP = Math.max(cur.count - 1, 0);
      const next = clamp(cur.at + dir, 0, maxP);
      if (next !== cur.at) cur.go(next);
    },
  });

  /** Take the active gesture out of flight and ignore the rest of its phase stream. */
  const dropGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return null;
    gestureRef.current = null;
    abortWheel();
    releaseBand(false);
    return gesture;
  };

  /** Abort any active swipe cleanly (e.g. clicking a space or pressing a shortcut mid-swipe). */
  const cancel = useCallback(
    (targetAt?: number) => {
      const gesture = dropGesture();
      if (!gesture) return;
      const to = targetAt ?? latest.current.at;
      springTrack(gesture.p, to, SPRINGS.space);
      settleTint(to, SPRINGS.space);
    },
    [abortWheel],
  );

  // Initial mount, foot clicks, shortcuts, switcher picks, New space open/close, and project add/remove/reorder.
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      [prevSpaceId.current, prevAt.current] = [spaceId, at];
      return void springTrack(at, at, null);
    }
    if (settledBySwipe.current === spaceId && prevAt.current !== at) {
      settledBySwipe.current = null;
      [prevSpaceId.current, prevAt.current] = [spaceId, at];
      return;
    }
    settledBySwipe.current = null;
    if (prevSpaceId.current === spaceId) {
      if (prevAt.current !== at) {
        if (dropGesture()) dropTint();
        springTrack(at, at, null);
      }
      prevAt.current = at;
      return;
    }
    const wasDragging = dropGesture();
    const fromSwipeOpen = swipeOpened.current;
    swipeOpened.current = false;
    const stillExists = spaceIds.includes(prevSpaceId.current);
    const how = fromSwipeOpen ? SPRINGS.swipe : stillExists ? SPRINGS.space : null;
    // A click, shortcut or pick fades the tint the same way a swipe does; only a swipe already holds the old one.
    if (how && !heldTint.current) holdGround(latest.current.tintOf(spaceIds.indexOf(prevSpaceId.current)));
    springTrack(wasDragging ? wasDragging.p : positionOf(), at, how);
    const settle = wasDragging ? SPRINGS.space : how;
    if (settle) settleTint(at, settle);
    [prevSpaceId.current, prevAt.current] = [spaceId, at];
  }, [spaceId, at, count]);

  return { cancel };
}
