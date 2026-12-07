/** The latest turn's: still (it grows into the space), watching the work, following the work, following. */
export type Mode = "still" | "watch" | "workFollow" | "follow";
type Left = { distance: number; mode: Mode; stick: boolean };

/** This window's sessionStorage item: the browser process keeps it, so it outlives the page. */
const KEPT = "thread-left";
/** At most one write in this long, however fast it scrolls. */
const WRITE_MS = 300;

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
    sessionStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(left)));
  }, WRITE_MS);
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

/** `measure`, the list's now, once the scrolling pauses a moment, and the lot written. */
export function keepHeights(key: string, measure: () => Heights | undefined): void {
  if (measuring) return void (measuring = { key, measure });
  measuring = { key, measure };
  setTimeout(() => {
    const now = measuring!.measure();
    if (now) heights.set(measuring!.key, now);
    measuring = undefined;
    const all = Object.fromEntries([...heights].map(([id, { by, estimate }]) => [id, { by: [...by], estimate }]));
    sessionStorage.setItem(SIZES, JSON.stringify(all));
  }, WRITE_MS);
}
