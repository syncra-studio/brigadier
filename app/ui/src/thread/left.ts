/** The latest turn's: still (it grows into the space), watching the work, following the work, following. */
export type Mode = "still" | "watch" | "workFollow" | "follow";
type Left = { distance: number; mode: Mode; stick: boolean };

/** This window's sessionStorage item: the browser process keeps it, so it outlives the page. */
const KEPT = "thread-left";
/** At most one write in this long, however fast it scrolls. */
const WRITE_MS = 300;

function kept(): [string, Left][] {
  try {
    return Object.entries(JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") as Record<string, Left>);
  } catch {
    return [];
  }
}

/**
 * Where each session was left: back to it, the view is where it was (follow.ts). Kept in sessionStorage too, as it
 * scrolls, since a page that dies leaves nothing: reloaded after its renderer died (main.ts), it opens each chat there.
 */
export const left = new Map<string, Left>(kept());
let writing: ReturnType<typeof setTimeout> | undefined;

export function keepLeft(key: string, where: Left): void {
  left.set(key, where);
  writing ??= setTimeout(() => {
    writing = undefined;
    sessionStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(left)));
  }, WRITE_MS);
}
