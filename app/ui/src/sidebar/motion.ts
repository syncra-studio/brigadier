/*
 * The sidebar's feel, to tune in one place [lead's Arc numbers]. What CSS draws (hover, Clear, the foot's icons, the
 * tiles) is theme.css's --duration-sidebar-* times and --ease-sidebar-quick, made by `spring` from `quick`; the widths
 * are its --spacing-left-sidebar-* lengths.
 */

/** Springs as response (s) and damping fraction: stiffness (2π/response)², damping 4π·fraction/response, mass 1. */
export const SPRINGS = {
  ui: [0.35, 0.9],
  quick: [0.18, 0.8],
} as const satisfies Record<string, readonly [number, number]>;

/**
 * Two fingers across the sidebar change its space: the list follows them, and lets go to the next space past `page` of
 * its width, or past `flick` when it moves faster than `fast` (px a ms). Past the first or last space it rubber-bands.
 * The swipe ends when no wheel event came for `idleMs` (a trackpad's own end isn't sent to a page).
 */
export const SWIPE = { page: 0.4, flick: 0.25, fast: 0.5, idleMs: 120, stretch: 0.15, reach: 255, settle: SPRINGS.ui };

/** How far a pull of `dist` past an end shows: (1 − 1/(dist·0.15/255 + 1))·255. */
export const rubber = (dist: number) => (1 - 1 / ((dist * SWIPE.stretch) / SWIPE.reach + 1)) * SWIPE.reach;

/** A spring as a CSS easing and how long it takes to settle (ms), for an element's `animate`. */
export function spring([response, fraction]: readonly [number, number]): { easing: string; duration: number } {
  const w0 = (2 * Math.PI) / response;
  const wd = w0 * Math.sqrt(Math.max(1 - fraction * fraction, 1e-6));
  const at = (t: number) => 1 - Math.exp(-fraction * w0 * t) * (Math.cos(wd * t) + ((fraction * w0) / wd) * Math.sin(wd * t));
  let end = 5;
  while (end > 0 && Math.abs(1 - at(end)) <= 0.001) end -= 0.001;
  const points = Array.from({ length: 25 }, (_, i) => (i === 24 ? 1 : +at((end * i) / 24).toFixed(3)));
  return { easing: `linear(${points.join(", ")})`, duration: Math.round(end * 1000) };
}
