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
  /** A row moving to its place, or coming in. */
  row: [0.126, 1],
  /** A tile pressed (Arc's favourites'). */
  tile: [0.4, 0.6],
  /** A tile moving to its new slot: a drag's empty slot, a pin added, removed or reordered (Arc's favourites'). */
  tileMove: [0.18, 0.9],
  /** Tiles changing size as a row takes more or fewer of them. */
  tileReflow: [0.3, 0.95],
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

/** Pressed, `el` gives to 95% and springs back as it's let go, with `how`. */
export function press(el: HTMLElement, how: Spring) {
  const motion = spring(how);
  const held = el.animate([{ scale: 1 }, { scale: 0.95 }], { ...motion, fill: "forwards" });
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
/** How the rows move at the next layout, once, in place of the row spring: a folder's. */
export const nextMove: { how?: { easing: string; duration: number } } = {};
