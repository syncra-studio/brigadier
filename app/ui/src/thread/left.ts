/** The latest turn: done, at work (thinking, tools, notes), or answering. */
export type Phase = "idle" | "work" | "answer";
/** The blank space (px) under the end, in its own store (onboarding/api's `store`) so only the spacer redraws. */
export type Space = { get(): number; set(next: number): void; use(): number };
/** The latest turn's: still, watching it grow into a send's space (followed once it outgrows that), following. */
export type Mode = "still" | "watch" | "follow";
/** `row`: the row at the view's top when left up from the end, `at`, its top's place in the view, and `n`, its number in the session. */
export type Left = { distance: number; mode: Mode; stick: boolean; row?: string; at?: number; n?: number };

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

export function kept<T>(item: string): [string, T][] {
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

/**
 * Where `want` was left, brought back: its row at the same place in the view, so rows that came or changed under it
 * don't move it, else the distance from the end (within `near`). Whether it's there, or as far as the list goes.
 */
export function toPlace(el: HTMLElement, want: Left, near: number, offset: (id: string) => { start: number; size: number } | undefined): boolean {
  const place = want.row === undefined ? undefined : offset(want.row);
  if (place === undefined) {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - want.distance);
    return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop - want.distance) <= near || el.scrollTop === 0;
  }
  // A height only guessed may not reach the place: to the row's top first, so the list draws and measures it.
  const drawn = el.querySelector(`[data-item="${CSS.escape(want.row!)}"]`) !== null;
  const at = want.at ?? 0;
  const top = Math.max(0, Math.round(drawn || place.size > -at ? place.start - at : place.start));
  const was = el.scrollTop;
  if (Math.abs(was - top) >= 1) el.scrollTop = top;
  // There once a pass moves nothing: the list has drawn its rows for this place by then.
  return drawn && Math.abs(el.scrollTop - was) < 1;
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

const OPENED = "thread-opened";
/** The groups and work folds the user's click opened (or shut, by its shut key), by session: kept in sessionStorage so a reload draws them as they were. */
export const opened = new Map<string, ReadonlySet<string>>(
  kept<string[]>(OPENED)
    .filter(([id, keys]) => id !== "" && Array.isArray(keys) && keys.length > 0)
    .map(([id, keys]) => [id, new Set(keys)]),
);
let opening: ReturnType<typeof setTimeout> | undefined;

function storeOpened(): void {
  store(
    OPENED,
    Object.fromEntries([...opened].filter(([id, keys]) => id !== "" && keys.size > 0).map(([id, keys]) => [id, [...keys]])),
  );
}

/** Updates a session's opened keys in memory and debounces persistence; omits empty sets and demo threads without an id. */
export function keepOpened(key: string | undefined, next: ReadonlySet<string>): void {
  const id = key ?? "";
  if (next.size > 0) opened.set(id, next);
  else opened.delete(id);
  if (!key) return;
  opening ??= setTimeout(() => {
    opening = undefined;
    storeOpened();
  }, WRITE_MS);
}

export function pruneLeft(live: ReadonlySet<string>): void {
  let dirtyL = false;
  for (const k of [...left.keys()]) if (!live.has(k)) { left.delete(k); dirtyL = true; }
  if (dirtyL) store(KEPT, Object.fromEntries(left));
  let dirtyH = false;
  for (const k of [...heights.keys()]) if (!live.has(k)) { heights.delete(k); dirtyH = true; }
  if (dirtyH) store(SIZES, Object.fromEntries([...heights].map(([id, { by, estimate }]) => [id, { by: [...by], estimate }])));
  let dirtyO = false;
  for (const k of [...opened.keys()]) if (k !== "" && !live.has(k)) { opened.delete(k); dirtyO = true; }
  if (dirtyO) storeOpened();
}
