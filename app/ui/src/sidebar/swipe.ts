import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

import { useSidebar } from "../components/sidebar";
import { untuckLibrary } from "./library";
import { rubber, spring, type Spring, SPRINGS, SWIPE } from "./motion";
import { useSideways } from "./sideways";

/*
 * Horizontal space track and Library swipe driven by native macOS NSEvent phases (sideways.ts).
 * Moves spaces 1:1 with Arc's 0.5 scroll scale and commits on velocity >= 5 (scaled pt/frame) or past half.
 * Past the first space, the Library slides in continuously as part of the same strip. Past the last space,
 * a soft edge shadow and white outline + circle pull out from the right edge and fill to a solid white disc
 * at 23.5 pt damped pull (arming with an alignment tap); letting go armed pages New project in from the right.
 * Drawn with `animate`, never inline styles.
 */

const tap = () => window.brigadier?.haptic("alignment");
/** Arc's one swipe tap: the page under the fingers changed. Never on lift: a lifted finger can't feel it. */
const cross = (gesture: { near: number }, near: number) => {
  if (near === gesture.near) return;
  gesture.near = near;
  tap();
};
const clamp = (n: number, min = 0, max = 1) => Math.min(Math.max(n, min), max);
/**
 * A flick a lift would commit, -1 leftward, 1 rightward, 0 none: a lift at >= `SWIPE.vel` once the fingers moved 5% of
 * `width` its way, kept till it falls under half that or turns, so a wobble around it taps once. A quick flick lands
 * short of half, so the tap comes with it, fingers still down, not after the lift.
 */
const flickOf = (held: number, x: number, vel: number, width: number) => {
  const way = Math.sign(vel);
  if (Math.abs(vel) >= SWIPE.vel && way * x >= 0.05 * width) return way;
  return held && way === held && Math.abs(vel) >= SWIPE.vel / 2 ? held : 0;
};
// Untucked Library width (calc(var(--spacing) * 104.5) = 26.125rem), used on frame 0 before React untucks the strip.
const PANE_REM = 26.125;
// Circumference of the r=12.25 progress ring SVG circle (2π * 12.25).
const RING_C = 77;
const BAND_REST = { opacity: 0, transform: "translate(0px, -50%)" };
const BAND_EXIT = { opacity: 0, transform: "translate(14px, -50%)" };

/** The Library's full width when open (pane), or its current rendered width when already open. */
function libraryWidth(el: HTMLElement, requirePane: boolean) {
  const wrapper = el.closest<HTMLElement>('[data-slot="sidebar-wrapper"]');
  const page = el.closest('[data-slot="sidebar-panel"]')?.querySelector<HTMLElement>(".library-page");
  if (!requirePane || wrapper?.dataset.library !== "strip") {
    const width = page?.offsetWidth ?? 0;
    if (width > 1) return width;
  }
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Math.round(rem * PANE_REM);
}

type SpaceGesture = {
  baseAt: number; slideW: number; startP: number; startPage: number; libW: number;
  p: number; page: number; damped: number; paged: boolean; armed: boolean;
  /** As Arc, one swipe moves one step: the spaces it may reach, and whether the Library or New project is next. */
  lo: number; hi: number; toLibrary: boolean; toNew: boolean;
  /** The page a lift would land on now (-1 the Library, count New project); Arc taps when it changes, fingers still down. */
  near: number;
  /** The flick a lift would commit now (`flickOf`). */
  flick: number;
  tintScrub: Animation | null; tintKey: string;
};

type NewStep = {
  open: boolean;
  tint: () => string;
  onOpen: () => void;
};

/**
 * Horizontal space track + two-finger swipe: `area` receives the gesture, `viewport` clips the slides,
 * `track` is the flex strip of all spaces, `band` is the right-edge + ring, and `edge` is its soft edge shadow.
 */
export function useSpaceSwipe(
  area: RefObject<HTMLElement | null>, viewport: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>,
  band: RefObject<HTMLElement | null>, edge: RefObject<HTMLElement | null>,
  spaceId: string, at: number, spaceIds: readonly string[],
  go: (index: number) => void, tintOf: (index: number) => string, newStep: NewStep,
) {
  const { open, library, setLibrary, scrub, pageAt } = useSidebar();
  const count = spaceIds.length;
  const latest = useRef({ spaceId, at, count, spaceIds, go, tintOf, newStep, open, library, setLibrary, scrub, pageAt });
  latest.current = { spaceId, at, count, spaceIds, go, tintOf, newStep, open, library, setLibrary, scrub, pageAt };
  const gestureRef = useRef<SpaceGesture | null>(null);
  const trackAnim = useRef<Animation | null>(null);
  const bandAnim = useRef<Animation | null>(null);
  const arcAnim = useRef<Animation | null>(null);
  const edgeAnim = useRef<Animation | null>(null);
  const tintAnim = useRef<Animation | null>(null);
  const mounted = useRef(false);
  const prevSpaceId = useRef(spaceId);
  const prevAt = useRef(at);
  const settledBySwipe = useRef<string | null>(null);
  const swipeOpened = useRef(false);
  const ground = () => area.current?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]') ?? null;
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
        const run = el.animate([from, opened ? BAND_EXIT : BAND_REST], motion);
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
  const scrubTint = (gesture: SpaceGesture, p: number) => {
    const wrapper = ground();
    if (!wrapper) return;
    const { count: n, tintOf: tint } = latest.current;
    const max = Math.max(n - 1, 0);
    const cp = clamp(p, 0, max);
    const i0 = Math.floor(cp);
    const i1 = Math.min(i0 + 1, max);
    const key = `${i0}:${i1}`;
    if (!gesture.tintScrub || gesture.tintKey !== key) {
      gesture.tintScrub?.cancel();
      gesture.tintScrub = wrapper.animate([{ "--tint": tint(i0) }, { "--tint": tint(i1) }], { duration: 1000, fill: "forwards" });
      gesture.tintScrub.pause();
      gesture.tintKey = key;
    }
    gesture.tintScrub.currentTime = (cp - i0) * 1000;
  };
  const settleTintTo = (gesture: SpaceGesture | null, targetTint: string, how: Spring) => {
    const wrapper = ground();
    const tintNow = wrapper ? getComputedStyle(wrapper).getPropertyValue("--tint") : "";
    gesture?.tintScrub?.cancel();
    if (gesture) gesture.tintScrub = null;
    tintAnim.current?.cancel();
    tintAnim.current = null;
    if (!wrapper || !tintNow || tintNow.trim() === targetTint.trim()) return void wrapper?.removeAttribute("data-swiping");
    const run = wrapper.animate([{ "--tint": tintNow }, { "--tint": targetTint }], spring(how));
    tintAnim.current = run;
    const done = () => {
      if (tintAnim.current !== run) return;
      tintAnim.current = null;
      wrapper.removeAttribute("data-swiping");
    };
    run.finished.then(done, done);
  };
  const settleTint = (gesture: SpaceGesture | null, target: number, how: Spring) => settleTintTo(gesture, latest.current.tintOf(target), how);

  const clearTint = useCallback(() => {
    tintAnim.current?.cancel();
    tintAnim.current = null;
    ground()?.removeAttribute("data-swiping");
  }, []);

  const abortWheel = useSideways(area, {
    start: () => {
      const cur = latest.current;
      const vp = viewport.current;
      const el = area.current;
      if (!cur.open || cur.library || !vp || !el) return false;
      const wrapper = ground();
      tintAnim.current?.cancel();
      tintAnim.current = null;
      wrapper?.setAttribute("data-swiping", "");
      const maxP = Math.max(cur.count - 1, 0);
      let startP = positionOf();
      if (!cur.newStep.open && startP > maxP + 0.01) startP = maxP;
      const startPage = cur.pageAt();
      const slideW = vp.clientWidth || 1;
      const libW = libraryWidth(el, true);
      const from = Math.round(startP);
      const inLibrary = startPage > 0;
      const lo = inLibrary ? 0 : clamp(from - 1, 0, maxP);
      const hi = inLibrary ? 0 : clamp(from + 1, 0, maxP);
      gestureRef.current = {
        baseAt: cur.at, slideW, startP, startPage, libW, p: startP, page: startPage, damped: 0, paged: inLibrary, armed: false, tintScrub: null, tintKey: "",
        lo, hi, toLibrary: inLibrary || from === 0, toNew: !inLibrary && from >= maxP, near: inLibrary ? -1 : from, flick: 0,
      };
      holdTrack(startP);
      return true;
    },
    move: (x, vel) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gesture.flick = flickOf(gesture.flick, x, vel, gesture.slideW);
      const { count: n, scrub: scrubPage, newStep: ns } = latest.current;
      const maxP = Math.max(n - 1, 0);
      // One continuous coordinate: positive enters Library past space 0; negative moves into spaces [0, maxP].
      const virtualX = gesture.startPage * gesture.libW + x - gesture.startP * gesture.slideW;
      if (virtualX > 0 && gesture.toLibrary) {
        if (gesture.damped > 0) { gesture.damped = 0; gesture.armed = false; pullBand(0); }
        if (!gesture.paged) untuckLibrary();
        gesture.paged = true;
        gesture.page = clamp(virtualX / gesture.libW);
        gesture.p = 0;
        holdTrack(0);
        scrubTint(gesture, 0);
        scrubPage(gesture.page);
        cross(gesture, (gesture.flick || (gesture.page > SWIPE.page ? 1 : -1)) > 0 ? -1 : 0);
        return;
      }
      if (gesture.paged && gesture.page > 0) {
        gesture.page = 0;
        scrubPage(0);
      }
      const spaceP = -virtualX / gesture.slideW;
      if (spaceP > maxP && gesture.toNew) {
        const overPx = (spaceP - maxP) * gesture.slideW;
        const damped = rubber(overPx);
        gesture.damped = damped;
        gesture.p = maxP + damped / gesture.slideW;
        holdTrack(gesture.p);
        scrubTint(gesture, maxP);
        if (!ns.open) {
          pullBand(damped);
          if (!gesture.armed && damped >= SWIPE.armPt) {
            gesture.armed = true;
            band.current?.setAttribute("data-armed", "");
          } else if (gesture.armed && damped < SWIPE.disarmPt) {
            gesture.armed = false;
            band.current?.removeAttribute("data-armed");
          }
          cross(gesture, gesture.armed ? n : maxP);
        } else {
          cross(gesture, spaceP > maxP + 0.5 ? n : maxP);
        }
        return;
      }
      if (gesture.damped > 0) { gesture.damped = 0; gesture.armed = false; pullBand(0); }
      gesture.p = clamp(spaceP, gesture.lo, gesture.hi);
      holdTrack(gesture.p);
      scrubTint(gesture, gesture.p);
      // Where a lift lands now, as `end` works it out: a flick's next one its way, else the nearest.
      const { p, lo, hi, flick } = gesture;
      cross(gesture, flick < 0 ? clamp(Math.floor(p + 1e-4) + 1, lo, hi) : flick > 0 ? clamp(Math.ceil(p - 1e-4) - 1, lo, hi) : Math.round(p));
    },
    end: (x, vel) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      const cur = latest.current;
      const maxP = Math.max(cur.count - 1, 0);
      if (gesture.page > 0) {
        const flickOpen = vel >= SWIPE.vel;
        const flickClose = vel <= -SWIPE.vel;
        const openLib = flickOpen || (!flickClose && gesture.page > SWIPE.page);
        // A flick quicker than its tap: late, but felt if a finger's still down.
        if (openLib && gesture.near !== -1) tap();
        cur.setLibrary(openLib, { how: openLib && !flickOpen ? SPRINGS.librarySlow : SPRINGS.library });
        springTrack(gesture.p, 0, SPRINGS.swipe);
        settleTint(gesture, 0, SPRINGS.swipe);
        if (cur.at !== 0) {
          settledBySwipe.current = cur.spaceIds[0] ?? null;
          cur.go(0);
        }
        return;
      }
      if (gesture.paged) cur.setLibrary(false);
      if (!cur.newStep.open && gesture.damped > 0) {
        const openNew = gesture.armed;
        releaseBand(openNew);
        if (openNew) {
          holdTrack(gesture.p);
          settleTintTo(gesture, cur.newStep.tint(), SPRINGS.swipe);
          swipeOpened.current = true;
          cur.newStep.onOpen();
          return;
        }
      } else {
        releaseBand(false);
      }
      const base = Math.min(gesture.baseAt, maxP);
      let target: number;
      if (vel <= -SWIPE.vel) {
        const step = Math.floor(gesture.p + 1e-4) + 1;
        target = clamp(x < 0 ? Math.max(base + 1, step) : step, 0, maxP);
      } else if (vel >= SWIPE.vel) {
        const step = Math.ceil(gesture.p - 1e-4) - 1;
        target = clamp(x > 0 ? Math.min(base - 1, step) : step, 0, maxP);
      } else {
        target = clamp(Math.round(gesture.p), 0, maxP);
      }
      target = clamp(target, gesture.lo, gesture.hi);
      if (target !== cur.at && target !== gesture.near) tap();
      springTrack(gesture.p, target, SPRINGS.swipe);
      settleTint(gesture, target, SPRINGS.swipe);
      if (target !== cur.at) {
        settledBySwipe.current = cur.spaceIds[target] ?? null;
        cur.go(target);
      }
    },
    cancel: () => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      const cur = latest.current;
      releaseBand(false);
      if (gesture.paged) cur.setLibrary(false, { how: SPRINGS.library });
      springTrack(gesture.p, cur.at, SPRINGS.swipe);
      settleTint(gesture, cur.at, SPRINGS.swipe);
    },
    step: (dir) => {
      const cur = latest.current;
      if (!cur.open || cur.library) return;
      const maxP = Math.max(cur.count - 1, 0);
      const next = clamp(cur.at + dir, 0, maxP);
      if (next !== cur.at) {
        tap();
        cur.go(next);
      }
    },
  });

  /** Take the active gesture out of flight and ignore the rest of its phase stream. */
  const dropGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return null;
    gestureRef.current = null;
    abortWheel();
    releaseBand(false);
    if (gesture.paged) latest.current.setLibrary(false);
    return gesture;
  };

  /** Abort any active swipe cleanly (e.g. clicking a dot or pressing a shortcut mid-swipe). */
  const cancel = useCallback(
    (targetAt?: number) => {
      const gesture = dropGesture();
      if (!gesture) return;
      const to = targetAt ?? latest.current.at;
      springTrack(gesture.p, to, SPRINGS.space);
      settleTint(gesture, to, SPRINGS.space);
    },
    [abortWheel],
  );

  // Initial mount, dot clicks, shortcuts, switcher picks, New project open/close, and project add/remove/reorder.
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      [prevSpaceId.current, prevAt.current] = [spaceId, at];
      return springTrack(at, at, null);
    }
    if (settledBySwipe.current === spaceId && prevAt.current !== at) {
      settledBySwipe.current = null;
      [prevSpaceId.current, prevAt.current] = [spaceId, at];
      return;
    }
    settledBySwipe.current = null;
    if (prevSpaceId.current === spaceId) {
      if (prevAt.current !== at) {
        const gesture = dropGesture();
        if (gesture) {
          gesture.tintScrub?.cancel();
          ground()?.removeAttribute("data-swiping");
        }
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
    springTrack(wasDragging ? wasDragging.p : positionOf(), at, how);
    if (wasDragging) settleTint(wasDragging, at, SPRINGS.space);
    [prevSpaceId.current, prevAt.current] = [spaceId, at];
  }, [spaceId, at, count]);

  return { cancel, clearTint };
}

/** Two fingers leftward on the Library close it continuously from its live position, back to the sidebar. */
export function useLibrarySwipe(area: RefObject<HTMLElement | null>) {
  const { open, library, setLibrary, scrub, pageAt } = useSidebar();
  const latest = useRef({ open, library, setLibrary, scrub, pageAt });
  latest.current = { open, library, setLibrary, scrub, pageAt };
  const active = useRef<{ startPage: number; width: number; near: number; flick: number } | null>(null);
  useSideways(area, {
    start: (dx) => {
      const cur = latest.current;
      const el = area.current;
      const live = cur.pageAt();
      if (!cur.open || (!cur.library && live <= 0.01) || (cur.library && live >= 0.99 && dx >= 0) || !el) return false;
      active.current = { startPage: live, width: libraryWidth(el, false), near: live > SWIPE.page ? 1 : 0, flick: 0 };
      return true;
    },
    move: (x, vel) => {
      const gesture = active.current;
      if (!gesture) return;
      const page = clamp(gesture.startPage + x / gesture.width);
      latest.current.scrub(page);
      gesture.flick = flickOf(gesture.flick, x, vel, gesture.width);
      cross(gesture, (gesture.flick || (page > SWIPE.page ? 1 : -1)) > 0 ? 1 : 0);
    },
    end: (x, vel) => {
      const gesture = active.current;
      if (!gesture) return;
      active.current = null;
      const page = clamp(gesture.startPage + x / gesture.width);
      const flickClose = vel <= -SWIPE.vel;
      const flickOpen = vel >= SWIPE.vel;
      const close = flickClose || (!flickOpen && page < 1 - SWIPE.page);
      latest.current.setLibrary(!close, { how: SPRINGS.library });
    },
    cancel: () => {
      if (!active.current) return;
      active.current = null;
      latest.current.setLibrary(latest.current.library, { how: SPRINGS.library });
    },
  });
}
