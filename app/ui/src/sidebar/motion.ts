/*
 * The sidebar's feel, to tune in one place [lead's Arc numbers, Arc 1.177's own]. What CSS draws (hover, Clear, the
 * foot's icons) is theme.css's --duration-sidebar-* times and --ease-sidebar-quick, made by `spring` from `quick`; the
 * widths are its --spacing-left-sidebar-* lengths.
 */

export type Spring = readonly [response: number, fraction: number];

/** Springs as response (s) and damping fraction: stiffness (2π/response)², damping 4π·fraction/response, mass 1. */
export const SPRINGS = {
  /** The Library's strip, hovered or picked; Clear's count. */
  quick: [0.18, 0.8],
  /** A swipe's list settling on its space, or back. */
  swipe: [0.25, 1],
  /** A click or a key changing the space. */
  space: [0.4, 1],
  /** The Library coming in from the left, or going: a flick, its foot icon, ⇧⌘L. */
  library: [0.2, 1],
  /** The Library settling open after a slow drag past halfway. */
  librarySlow: [0.23, 0.95],
  /** The sidebar shown or hidden: the toggle, ⌘B, a drag past its fold. */
  fold: [0.25, 0.9],
  /** A tile pressed (Arc's favourites'). */
  tile: [0.2, 0.5],
  /** A tile's count coming in (Arc's favourites'). */
  count: [0.4, 0.6],
  /** A row's Pin or Archive pressed (Arc's close button). */
  action: [0.3, 0.6],
} as const satisfies Record<string, Spring>;

/**
 * Two fingers across the sidebar change its space: the list follows them at Arc's 0.5 scroll scale, committing
 * on release velocity >= `vel` (scaled pt/frame) or past half (`page`). Past the last space a white + ring fills
 * to a solid disc at `armPt` (23.5 pt damped pull) and opens New project on release; past the first the Library
 * slides in continuously. Driven directly by macOS NSEvent phases (sideways.ts).
 */
export const SWIPE = { scale: 0.5, page: 0.5, vel: 5, armPt: 23.5, disarmPt: 20.5, stretch: 0.15, reach: 255 };

/** How far a pull of `dist` past an end shows: (1 − 1/(dist·0.15/255 + 1))·255. */
export const rubber = (dist: number) => (1 - 1 / ((dist * SWIPE.stretch) / SWIPE.reach + 1)) * SWIPE.reach;

const still = matchMedia("(prefers-reduced-motion: reduce)");
const springCache = new Map<string, { easing: string; duration: number }>();

/** A spring as a CSS easing and how long it takes to settle (ms), for an element's `animate`; none with reduced motion. */
export function spring([response, fraction]: Spring): { easing: string; duration: number } {
  const key = `${response}:${fraction}`;
  let built = springCache.get(key);
  if (!built) {
    const w0 = (2 * Math.PI) / response;
    const wd = w0 * Math.sqrt(Math.max(1 - fraction * fraction, 1e-6));
    const at = (t: number) => 1 - Math.exp(-fraction * w0 * t) * (Math.cos(wd * t) + ((fraction * w0) / wd) * Math.sin(wd * t));
    let end = 5;
    while (end > 0 && Math.abs(1 - at(end)) <= 0.001) end -= 0.001;
    const points = Array.from({ length: 25 }, (_, i) => (i === 24 ? 1 : +at((end * i) / 24).toFixed(3)));
    built = { easing: `linear(${points.join(", ")})`, duration: Math.round(end * 1000) };
    springCache.set(key, built);
  }
  return { easing: built.easing, duration: still.matches ? 0 : built.duration };
}

/** Pressed, `el` gives to 95% (a tile to 99%) and springs back as it's let go, with `how`. */
export function press(el: HTMLElement, how: Spring) {
  const motion = spring(how);
  const held = el.animate([{ scale: 1 }, { scale: how === SPRINGS.tile ? 0.99 : 0.95 }], { ...motion, fill: "forwards" });
  const up = () => {
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", up);
    const from = getComputedStyle(el).scale;
    held.cancel();
    el.animate([{ scale: from }, { scale: 1 }], motion);
  };
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
}

/** A timed curve for an element's `animate`; none with reduced motion. */
const curve = (duration: number, easing: string) => ({ easing, duration: still.matches ? 0 : duration });
/** A folder opening, closing, or closing on the open chat, as a drawer (Arc's, from the owner's recording). */
export const FOLDER = {
  open: () => curve(200, "cubic-bezier(0, 0, 0.58, 1)"),
  close: () => curve(242, "cubic-bezier(0.25, 0.1, 0.25, 1)"),
  closeOnOpenChat: () => curve(108, "cubic-bezier(0.27, 0.31, 0.31, 0.95)"),
};
/** A row moving to its place, coming in or going (Arc's, from the owner's recording). */
export const rowMove = () => curve(120, "cubic-bezier(0, 0, 0.58, 1)");
/** How the rows move at the next layout, once, in place of `rowMove`: a folder's. */
export const nextMove: { how?: { easing: string; duration: number } } = {};

/** A tile moving to its slot and size, coming in or going (Arc's favourites': AppKit's own). */
export const tileMove = () => curve(250, "cubic-bezier(0.25, 0.1, 0.25, 1)");

/** A copy of `el` over everything at `at` while it moves as `frames`, so no list's edge cuts it. */
function float(el: HTMLElement, at: DOMRect, frames: Keyframe[], motion: { easing: string; duration: number }): HTMLElement | undefined {
  const column = document.querySelector(".sidebar-column");
  if (!motion.duration || !column) return;
  const over = document.createElement("div");
  over.popover = "manual";
  over.inert = true;
  over.className = "pointer-events-none fixed inset-auto m-0 list-none overflow-visible border-0 bg-transparent p-0 text-inherit";
  over.append(el.cloneNode(true));
  column.append(over);
  over.showPopover();
  const place = { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` };
  over.animate(frames.map((each) => ({ ...place, ...each })), motion).onfinish = () => over.remove();
  return over;
}

/** What's gone from the page fades where it was. */
export const fadeAway = (el: HTMLElement, at: DOMRect, motion: { easing: string; duration: number }) => void float(el, at, [{ opacity: 1 }, { opacity: 0 }], motion);

/** What the drag holds, where the pointer took hold of it, and its fill then, which its picture keeps. */
export const grab: { el?: HTMLElement; x: number; y: number; fill: string } = { x: 0, y: 0, fill: "" };

/**
 * Let go at x, y, what was dragged flies from there to its new place (`find`'s, once laid out), which stays empty till it
 * lands; its old row fades if it left its list. `centred`: the pointer had no hold on it, as a row dropped as a tile.
 */
export function land(find: () => HTMLElement | null | undefined, { clientX, clientY }: { clientX: number; clientY: number }, centred = false): void {
  const { el: old, x, y, fill } = grab;
  const was = old?.getBoundingClientRect();
  requestAnimationFrame(() => {
    if (old && was && !old.isConnected) fadeAway(old, was, rowMove());
    const el = find();
    if (!el) return;
    // Its list's own slide to the new place gives way to this.
    for (const each of el.getAnimations({ subtree: true })) if (!(each instanceof CSSAnimation || each instanceof CSSTransition)) each.cancel();
    const to = el.getBoundingClientRect();
    const from = { x: clientX - (centred ? to.width / 2 : x), y: clientY - (centred ? to.height / 2 : y) };
    const motion = curve(300, "cubic-bezier(0.25, 0.1, 0.25, 1)");
    const over = float(el, to, [{ translate: `${from.x - to.x}px ${from.y - to.y}px` }, { translate: "0px 0px" }], motion);
    if (!over) return;
    over.querySelector("[data-nav-row]")?.animate([{ backgroundColor: fill }, { backgroundColor: fill }], motion);
    el.animate([{ opacity: 0 }, { opacity: 0 }], motion);
  });
}
