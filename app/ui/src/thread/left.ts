/** The latest turn's: still (it grows into the space), watching the work, following the work, following. */
export type Mode = "still" | "watch" | "workFollow" | "follow";
/** `row`: the row at the view's top when left up from the end, and `at`, its top's place in the view. */
export type Left = { distance: number; mode: Mode; stick: boolean; row?: string; at?: number };

import { slid } from "./slide";

/** This window's sessionStorage item: the browser process keeps it, so it outlives the page. */
const KEPT = "thread-left";
/** At most one write in this long, however fast it scrolls. */
const WRITE_MS = 300;
/** The sessions whose heights are kept, the last drawn: rows enough to fill sessionStorage otherwise (daemon.ts's KEPT_THREADS). */
const MEASURED = 10;

/** Into sessionStorage, if it has room: a write that can't is the guesses again after a reload, not an error. */
export function store(item: string, value: unknown): void {
  try {
    sessionStorage.setItem(item, JSON.stringify(value));
  } catch {
    // Full.
  }
}

function kept<T>(item: string): [string, T][] {
  try {
    return Object.entries(JSON.parse(sessionStorage.getItem(item) ?? "{}") as Record<string, T>);
  } catch {
    return [];
  }
}

/**
 * Where each session was left: back to it, the view is where it was (follow.ts). Kept in sessionStorage too, as it
 * scrolls, since a page that dies leaves nothing: reloaded after its renderer died (main.ts), it opens each chat there.
 */
export const left = new Map<string, Left>(kept(KEPT));
let writing: ReturnType<typeof setTimeout> | undefined;

export function keepLeft(key: string, where: Left): void {
  left.set(key, where);
  writing ??= setTimeout(() => {
    writing = undefined;
    store(KEPT, Object.fromEntries(left));
  }, WRITE_MS);
}

/** The row at `el`'s top, the first whose bottom is in view, and its top's place in the view. */
export function topRow(el: HTMLElement): { row: string; at: number } | null {
  const top = el.getBoundingClientRect().top + slid(el);
  for (const row of el.querySelectorAll<HTMLElement>("[data-item]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top) return { row: row.getAttribute("data-item")!, at: Math.round(box.top - top) };
  }
  return null;
}

/**
 * Row `row`, at `offset` in the list, put back `at` from the view's top, so rows that came or changed under it don't
 * move it: whether it's there, drawn with its rows above measured, or as far as the list goes.
 */
export function toRow(el: HTMLElement, row: string, at: number, offset: number): boolean {
  const top = Math.max(0, Math.round(offset - at));
  if (el.scrollTop !== top) el.scrollTop = top;
  const drawn = el.querySelector(`[data-item="${CSS.escape(row)}"]`);
  return drawn !== null && (Math.abs(drawn.getBoundingClientRect().top - el.getBoundingClientRect().top - at) <= 1 || el.scrollTop !== top || top === 0);
}

/** A session's row heights as last drawn, by row id. */
export type Heights = { by: Map<string, number>; estimate?: number };
const SIZES = "thread-heights";
/**
 * Each session's, while the window lasts: opened again, its list knows them before it draws, so the distance from the
 * end it was left at lands on the same row [D457, D516] (thread.tsx); kept in sessionStorage too, as it scrolls, so a
 * page reloaded after its renderer died draws the rows it left at the heights they had, not Virtua's guesses.
 */
export const heights = new Map<string, Heights>(kept<{ by: [string, number][]; estimate?: number }>(SIZES).map(([id, { by, estimate }]) => [id, { by: new Map(by), estimate }]));
let measuring: { key: string; measure: () => Heights | undefined } | undefined;
let sizing: ReturnType<typeof setTimeout> | undefined;

function setHeights(key: string, now: Heights): void {
  heights.delete(key);
  heights.set(key, now);
  if (heights.size > MEASURED) heights.delete(heights.keys().next().value!);
}

/**
 * The session's heights: `now`, as it's left, at once, so opened again they're there; or as it scrolls, `measure`, the
 * list's then, once the scrolling pauses a moment. Written together, a moment on.
 */
export function keepHeights(key: string, now: Heights | (() => Heights | undefined)): void {
  if (typeof now === "function") measuring = { key, measure: now };
  else {
    setHeights(key, now);
    // Measured later, that list may be the next session's.
    if (measuring?.key === key) measuring = undefined;
  }
  sizing ??= setTimeout(() => {
    sizing = undefined;
    const now = measuring?.measure();
    if (measuring && now) setHeights(measuring.key, now);
    measuring = undefined;
    store(SIZES, Object.fromEntries([...heights].map(([id, { by, estimate }]) => [id, { by: [...by], estimate }])));
  }, WRITE_MS);
}
