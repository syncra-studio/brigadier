import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { useSidebar } from "../components/sidebar";
import { untuckLibrary } from "./library";
import { rubber, spring, type Spring, SPRINGS, SWIPE } from "./motion";

/*
 * Two fingers across the sidebar move its spaces 1:1 on a horizontal track and land past half or on a flick,
 * rubber-banding past the last; past the first the Library slides in from the left over the sidebar, and the same
 * swipe back on the Library closes it. The window's tint cross-fades linearly with progress. Drawn with `animate`,
 * never inline styles.
 */

const tap = () => window.brigadier?.haptic("alignment");
const clamp = (n: number, min = 0, max = 1) => Math.min(Math.max(n, min), max);
// Untucked Library width (calc(var(--spacing) * 104.5) = 26.125rem), used on frame 0 before React untucks the strip.
const PANE_REM = 26.125;
const MOMENTUM_GAP_MS = 140;
const IGNORED_GAP_MS = 250;
const END_STRAGGLER_MS = 40;
const PENDING_GAP_MS = 100;
const HELD_TIMEOUT_MS = 10_000;
const VELOCITY_WINDOW_MS = 70;
const REST_CUTOFF_MS = 80;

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

/** Whether an inner element inside `limit` (like overflowing footer space icons) scrolls horizontally toward `deltaX`. */
function scrollsSideways(from: EventTarget | null, limit: HTMLElement, deltaX: number): boolean {
  for (let at = from instanceof Element ? from : null; at && at !== limit; at = at.parentElement) {
    const { overflowX } = getComputedStyle(at);
    if ((overflowX === "auto" || overflowX === "scroll") && (deltaX < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
  }
  return false;
}

type SidewaysHandlers = {
  start: (dx: number) => boolean;
  move: (x: number) => void;
  end: (x: number, speed: number) => void;
};

/**
 * Two fingers sideways on `area`, while `start(dx)` takes them: `move(x)` as they go (px, rightward positive), and
 * `end(x, speed)` (px/ms) as they lift (main's scroll news) or after idle. Momentum after lift is absorbed until
 * main's `"end"`, so a fresh touch starts the next swipe immediately with zero wait.
 */
function useSideways(area: RefObject<HTMLElement | null>, on: SidewaysHandlers) {
  const latest = useRef(on);
  latest.current = on;
  const abortRef = useRef<() => void>(() => {});
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    type Phase = "idle" | "pending" | "active" | "ignored" | "momentum";
    let phase: Phase = "idle";
    let x = 0;
    let lastDx = 0;
    let pendingDx = 0;
    let pendingTime = 0;
    let lastTime = 0;
    let lastMoveWall = 0;
    let endedAt = 0;
    let ownedMomentum = false;
    let momentumDir = 0;
    let timer = 0;
    let samples: { t: number; x: number }[] = [];
    const hasScroll = Boolean(window.brigadier?.onScroll);

    const clear = () => {
      clearTimeout(timer);
      timer = 0;
    };
    const computeSpeed = () => {
      if (performance.now() - lastMoveWall > REST_CUTOFF_MS) return 0;
      if (samples.length >= 2) {
        const first = samples[0]!;
        const last = samples[samples.length - 1]!;
        const dt = last.t - first.t;
        if (dt >= 4) return (last.x - first.x) / dt;
      }
      return lastDx / 16;
    };
    const finish = () => {
      if (phase !== "active") return;
      clear();
      const total = x;
      const speed = computeSpeed();
      phase = "idle";
      samples = [];
      latest.current.end(total, speed);
    };
    const armMomentumFallback = () => {
      clear();
      timer = window.setTimeout(() => {
        if (phase === "momentum") [phase, ownedMomentum] = ["idle", false];
      }, MOMENTUM_GAP_MS);
    };
    abortRef.current = () => {
      if (phase !== "active" && phase !== "pending") return;
      clear();
      phase = "ignored";
      lastTime = performance.now();
      samples = [];
    };

    const onWheel = (event: WheelEvent) => {
      const time = event.timeStamp;
      if (phase === "ignored") {
        if (time - lastTime > IGNORED_GAP_MS) phase = "idle";
        else return void (lastTime = time);
      }
      if (phase === "momentum") {
        const reversed = ownedMomentum && Math.abs(event.deltaX) >= 4 && momentumDir !== 0 && Math.sign(-event.deltaX) !== Math.sign(momentumDir);
        if (time - lastTime > MOMENTUM_GAP_MS || reversed) {
          clear();
          [phase, ownedMomentum] = ["idle", false];
        } else {
          if (ownedMomentum) event.stopPropagation();
          lastTime = time;
          return armMomentumFallback();
        }
      }
      if (phase === "pending") {
        // A lone straggler wheel right after main's "end" expires silently; a real swipe delivers its 2nd event within ms.
        if (time - pendingTime > PENDING_GAP_MS || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) {
          clear();
          phase = "idle";
        } else if (event.deltaX !== 0 && Math.sign(-event.deltaX) !== Math.sign(pendingDx)) {
          event.stopPropagation();
          [pendingDx, pendingTime, lastTime] = [-event.deltaX, time, time];
          clear();
          timer = window.setTimeout(() => { if (phase === "pending") phase = "idle"; }, PENDING_GAP_MS);
          return;
        } else {
          event.stopPropagation();
          const dx = -event.deltaX;
          if (!latest.current.start(pendingDx + dx)) {
            clear();
            [phase, lastTime] = ["ignored", time];
            return;
          }
          phase = "active";
          [x, lastDx, lastTime, lastMoveWall] = [pendingDx + dx, dx || pendingDx, time, performance.now()];
          samples = [{ t: pendingTime, x: pendingDx }, { t: time, x }];
          latest.current.move(x);
          clear();
          timer = window.setTimeout(finish, hasScroll ? HELD_TIMEOUT_MS : SWIPE.idleMs);
          return;
        }
      }
      if (phase === "idle") {
        if (event.deltaX === 0 && event.deltaY === 0) return;
        if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || scrollsSideways(event.target, el, event.deltaX)) {
          [phase, lastTime] = ["ignored", time];
          return;
        }
        // Horizontal swipe over the sidebar or Library never triggers window Back/Forward.
        event.stopPropagation();
        // Right after main's "end", hold 1 tick so a straggler final wheel never starts a phantom swipe.
        if (performance.now() - endedAt < END_STRAGGLER_MS) {
          [phase, pendingDx, pendingTime, lastTime] = ["pending", -event.deltaX, time, time];
          clear();
          timer = window.setTimeout(() => { if (phase === "pending") phase = "idle"; }, PENDING_GAP_MS);
          return;
        }
        if (!latest.current.start(-event.deltaX)) {
          [phase, lastTime] = ["ignored", time];
          return;
        }
        phase = "active";
        [x, lastDx, lastTime, lastMoveWall] = [0, 0, time, performance.now()];
        samples = [{ t: time, x: 0 }];
      }
      event.stopPropagation();
      const dx = -event.deltaX;
      x += dx;
      if (dx !== 0) [lastDx, lastMoveWall] = [dx, performance.now()];
      lastTime = time;
      samples.push({ t: time, x });
      while (samples.length > 2 && time - samples[0]!.t > VELOCITY_WINDOW_MS) samples.shift();
      latest.current.move(x);
      clear();
      timer = window.setTimeout(finish, hasScroll ? HELD_TIMEOUT_MS : SWIPE.idleMs);
    };

    const off = window.brigadier?.onScroll((news) => {
      if (news === "end") {
        if (phase === "active") finish();
        clear();
        [phase, ownedMomentum, endedAt] = ["idle", false, performance.now()];
      } else if (news === "lift") {
        const owned = phase === "active";
        const dir = owned ? lastDx : 0;
        if (owned) finish();
        [phase, ownedMomentum, momentumDir] = ["momentum", owned, dir];
        armMomentumFallback();
      } else if (news === "mouse") {
        if (phase === "active") finish();
        clear();
        [phase, lastTime] = ["ignored", performance.now()];
      }
    });

    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      clear();
      off?.();
      el.removeEventListener("wheel", onWheel);
    };
  }, [area]);
  return useCallback(() => abortRef.current(), []);
}

type SpaceGesture = {
  baseAt: number; slideW: number; startP: number; startPage: number; libW: number;
  p: number; page: number; paged: boolean; banged: boolean;
  tintScrub: Animation | null; tintKey: string;
};

/**
 * Horizontal space track + two-finger swipe: `area` takes the wheel (the whole sidebar column), `viewport` clips the
 * spaces, `track` is the flex strip of all spaces. Returns `cancel` to abort an in-progress swipe on a dot click.
 */
export function useSpaceSwipe(
  area: RefObject<HTMLElement | null>, viewport: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>,
  spaceId: string, at: number, spaceIds: readonly string[], go: (index: number) => void, tintOf: (index: number) => string,
) {
  const { open, library, setLibrary, scrub, pageAt } = useSidebar();
  const count = spaceIds.length;
  const latest = useRef({ spaceId, at, count, spaceIds, go, tintOf, open, library, setLibrary, scrub, pageAt });
  latest.current = { spaceId, at, count, spaceIds, go, tintOf, open, library, setLibrary, scrub, pageAt };
  const gestureRef = useRef<SpaceGesture | null>(null);
  const trackAnim = useRef<Animation | null>(null);
  const tintAnim = useRef<Animation | null>(null);
  const mounted = useRef(false);
  const prevSpaceId = useRef(spaceId);
  const prevAt = useRef(at);
  const settledBySwipe = useRef<string | null>(null);
  const ground = () => area.current?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]') ?? null;
  const frameAt = (p: number) => ({ translate: `${-p * 100}% 0` });

  /** Visual continuous space index right now, read from layout only on gesture/transition start. */
  const positionOf = () => {
    const [vp, tr] = [viewport.current, track.current];
    return vp && tr && vp.clientWidth > 0 ? (vp.getBoundingClientRect().left - tr.getBoundingClientRect().left) / vp.clientWidth : latest.current.at;
  };
  const holdTrack = (p: number) => {
    const tr = track.current;
    if (!tr) return;
    const kf = [frameAt(p), frameAt(p)];
    if (trackAnim.current?.playState === "paused") return (trackAnim.current.effect as KeyframeEffect).setKeyframes(kf);
    trackAnim.current?.cancel();
    const anim = tr.animate(kf, { duration: 1, fill: "forwards" });
    anim.pause();
    trackAnim.current = anim;
  };
  const springTrack = (fromP: number, toP: number, how: Spring | null) => {
    const tr = track.current;
    if (!tr) return;
    trackAnim.current?.cancel();
    const to = frameAt(toP);
    trackAnim.current = !how || Math.abs(fromP - toP) < 1e-4
      ? tr.animate([to, to], { duration: 0, fill: "forwards" })
      : tr.animate([frameAt(fromP), to], { ...spring(how), fill: "forwards" });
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
  const settleTint = (gesture: SpaceGesture | null, target: number, how: Spring) => {
    const wrapper = ground();
    const tintNow = wrapper ? getComputedStyle(wrapper).getPropertyValue("--tint") : "";
    gesture?.tintScrub?.cancel();
    if (gesture) gesture.tintScrub = null;
    tintAnim.current?.cancel();
    tintAnim.current = null;
    const targetTint = latest.current.tintOf(target);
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
      const startP = positionOf();
      const startPage = cur.pageAt();
      const slideW = vp.clientWidth || 1;
      const libW = libraryWidth(el, true);
      gestureRef.current = { baseAt: cur.at, slideW, startP, startPage, libW, p: startP, page: startPage, paged: startPage > 0, banged: false, tintScrub: null, tintKey: "" };
      holdTrack(startP);
      return true;
    },
    move: (x) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const { count: n, scrub: scrubPage } = latest.current;
      const maxP = Math.max(n - 1, 0);
      // Unified coordinate: positive enters Library past space 0; negative moves into spaces [0, maxP].
      const virtualX = gesture.startPage * gesture.libW + x - gesture.startP * gesture.slideW;
      if (virtualX > 0) {
        if (!gesture.paged) untuckLibrary();
        gesture.paged = true;
        gesture.page = clamp(virtualX / gesture.libW);
        gesture.p = 0;
        holdTrack(0);
        scrubTint(gesture, 0);
        scrubPage(gesture.page);
        return;
      }
      if (gesture.paged && gesture.page > 0) {
        gesture.page = 0;
        scrubPage(0);
      }
      const spaceP = -virtualX / gesture.slideW;
      if (spaceP > maxP) {
        if (!gesture.banged) tap();
        gesture.banged = true;
        const overPx = (spaceP - maxP) * gesture.slideW;
        gesture.p = maxP + rubber(overPx) / gesture.slideW;
        holdTrack(gesture.p);
        scrubTint(gesture, maxP);
        return;
      }
      gesture.p = spaceP;
      holdTrack(gesture.p);
      scrubTint(gesture, gesture.p);
    },
    end: (x, speed) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      const cur = latest.current;
      const maxP = Math.max(cur.count - 1, 0);
      if (gesture.page > 0) {
        const flickOpen = speed > SWIPE.fast;
        const flickClose = speed < -SWIPE.fast;
        const openLib = flickOpen || (!flickClose && gesture.page > SWIPE.page);
        cur.setLibrary(openLib, { how: openLib && !flickOpen ? SPRINGS.librarySlow : SPRINGS.library });
        springTrack(gesture.p, 0, SPRINGS.swipe);
        settleTint(gesture, 0, SPRINGS.swipe);
        if (cur.at !== 0) {
          settledBySwipe.current = cur.spaceIds[0] ?? null;
          cur.go(0);
        }
        return;
      }
      if (gesture.paged) cur.setLibrary(false, { quiet: true });
      const base = Math.min(gesture.baseAt, maxP);
      let target: number;
      if (x < 0) {
        if (speed < -SWIPE.fast) target = Math.min(base + 1, maxP);
        else if (speed > SWIPE.fast) target = clamp(Math.floor(gesture.p), 0, base);
        else target = clamp(Math.round(gesture.p), 0, maxP);
      } else if (x > 0) {
        if (speed > SWIPE.fast) target = Math.max(base - 1, 0);
        else if (speed < -SWIPE.fast) target = clamp(Math.ceil(gesture.p), base, maxP);
        else target = clamp(Math.round(gesture.p), 0, maxP);
      } else {
        target = clamp(Math.round(gesture.p), 0, maxP);
      }
      if (target !== cur.at) tap();
      springTrack(gesture.p, target, SPRINGS.swipe);
      settleTint(gesture, target, SPRINGS.swipe);
      if (target !== cur.at) {
        settledBySwipe.current = cur.spaceIds[target] ?? null;
        cur.go(target);
      }
    },
  });

  /** Take the active gesture out of flight and stop the wheel stream for its remainder. */
  const dropGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return null;
    gestureRef.current = null;
    abortWheel();
    if (gesture.paged) latest.current.setLibrary(false, { quiet: true });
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

  // Initial mount, dot clicks, shortcuts, switcher picks, and project add/remove/reorder.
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
      // Same space shifted index because another project was added, removed or reordered.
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
    // Space changed externally (dot click, shortcut, switcher, or removed active project).
    const wasDragging = dropGesture();
    const stillExists = spaceIds.includes(prevSpaceId.current);
    springTrack(wasDragging ? wasDragging.p : positionOf(), at, stillExists ? SPRINGS.space : null);
    if (wasDragging) settleTint(wasDragging, at, SPRINGS.space);
    [prevSpaceId.current, prevAt.current] = [spaceId, at];
  }, [spaceId, at, count]);

  return cancel;
}

/** Two fingers leftward on the Library close it 1:1 from its live position, back to the sidebar. */
export function useLibrarySwipe(area: RefObject<HTMLElement | null>) {
  const { open, library, setLibrary, scrub, pageAt } = useSidebar();
  const latest = useRef({ open, library, setLibrary, scrub, pageAt });
  latest.current = { open, library, setLibrary, scrub, pageAt };
  const active = useRef<{ startPage: number; width: number } | null>(null);
  useSideways(area, {
    start: (dx) => {
      const cur = latest.current;
      const el = area.current;
      if (!cur.open || !cur.library || dx >= 0 || !el) return false;
      active.current = { startPage: cur.pageAt(), width: libraryWidth(el, false) };
      return true;
    },
    move: (x) => {
      const gesture = active.current;
      if (!gesture) return;
      latest.current.scrub(clamp(gesture.startPage + x / gesture.width));
    },
    end: (x, speed) => {
      const gesture = active.current;
      if (!gesture) return;
      active.current = null;
      const page = clamp(gesture.startPage + x / gesture.width);
      const flickClose = speed < -SWIPE.fast;
      const flickOpen = speed > SWIPE.fast;
      const close = flickClose || (!flickOpen && page < 1 - SWIPE.page);
      latest.current.setLibrary(!close, { how: SPRINGS.library });
    },
  });
}
