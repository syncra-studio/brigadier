// The open threads: the session in the main area, or each one of a split, followed live side by side; `front` is the one
// last used, which the window's own parts read. Each is its snapshot at N, then updates N+1, N+2… that replace rows by
// id [D40, D64].
import { createContext, use, useSyncExternalStore } from "react";

import { applyThreadFrame, mergePage } from "../../../shared/thread-merge";
import { ask, isLinked, send } from "../daemon";
import { setBoard } from "../mockup/board";
import { syncTabs } from "../shell/tab-store";
import type { Session } from "./item";
import { store } from "./left";
import { asStopped, markStop } from "./stopping";
import type { Source } from "./thread";

/** The open thread's request: what the view shows beside the rows (loading, not found, an error). */
type ThreadState = { id: string; status: "loading" | "ready" | "missing" | "error"; error?: string };
/** An older page came (`before`: the new first row's `n`, null once the whole history is in), or why not. */
export type Paged = { ok: true; before: number | null } | { ok: false; error: string };
/** Find in the conversation's matches in every row: each row's `n` and how many [D470]. */
export type Older = { ok: true; matches: { n: number; count: number }[]; more: boolean } | { ok: false; error: string };
type Reach = { from?: number; to?: number };

type Open = {
  thread: ThreadState;
  session: Session | null;
  re: number;
  n: number | undefined;
  itemAt: Map<string, number>;
  // The `n` of the first row held, or null once the whole history is in; the older page asked for, if any [D97].
  before: number | null;
  olderRe: number;
  // After find went to an island far up, the `n` of the first newer row not held, or null when the rows held reach the
  // newest; those come a page at a time as the view scrolls down to them [D503].
  after: number | null;
  // Bumped when the rows held start over (a snapshot, an island), so a page asked for before then is dropped.
  rowsRun: number;
  newerAsked: boolean;
  // Newer rows asked for before the snapshot came: asked again once it has, as the row that asked stays drawn.
  newerLater: boolean;
  // The older page's answer, for whoever asked.
  olderDone: ((result: Paged) => void)[];
};

const opened = new Map<string, Open>();
let front: string | undefined;
const at = (id: string | undefined): Open | undefined => (id === undefined ? undefined : opened.get(id));

// One set of listeners for them all: each reads its own thread, unchanged by another's rows.
const threadListeners = new Set<() => void>();
// The sessions last left, as Rust last sent them: one opened again paints at once, its snapshot then replacing rows by id [D30].
const KEPT_THREADS = 10;
export const left = new Map<string, Session>();

let threadFrame = 0;
let threadPending = false;
function flushThread(): void {
  threadFrame = 0;
  if (document.hidden) {
    threadPending = true;
    return;
  }
  threadPending = false;
  for (const listener of threadListeners) listener();
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && threadPending) flushThread();
});

function tell(): void {
  if (threadFrame) {
    cancelAnimationFrame(threadFrame);
    threadFrame = 0;
  }
  threadPending = false;
  for (const listener of threadListeners) listener();
}

function setThread(open: Open, next: ThreadState, nextSession = open.session, coalesce = false): void {
  open.thread = next;
  open.session = nextSession;
  if (next.status === "ready" && nextSession) keepReach(next.id, reachOf(nextSession));
  if (!coalesce) return tell();
  if (document.hidden) threadPending = true;
  else if (!threadFrame) threadFrame = requestAnimationFrame(flushThread);
}

/** A page or an island put with the rows held (app/shared/thread.ts). */
function merge(open: Open, frame: Record<string, any>): void {
  if (!open.session) return;
  const { session: next, touch } = mergePage(open.session, frame, open.before, open.after);
  if (!touch) open.rowsRun++;
  [open.before, open.after] = [next.before as number | null, next.after as number | null];
  open.itemAt = new Map(next.items.map((item, at) => [item.id, at]));
  setThread(open, open.thread, next);
}

function paging(open: Open, result: Paged): void {
  open.olderRe = 0;
  const waiting = open.olderDone;
  open.olderDone = [];
  for (const done of waiting) done(result);
}

/** The rows a session holds, for its snapshot to reach: from its first (1 once its whole history is in) to its end [D516]. */
const reachOf = (held: Session | null | undefined): Reach => (held ? { from: held.before ?? 1, to: held.after ?? undefined } : {});

/**
 * The rows each session held, in this window's sessionStorage, which outlives the page: reloaded after its renderer
 * died (main.ts), a session opens on the same rows, so the place kept in thread/left.ts is on them again.
 */
const REACH = "thread-reach";
const reached: Record<string, Reach> = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(REACH) ?? "{}");
  } catch {
    return {};
  }
})();
function keepReach(id: string, reach: Reach): void {
  if (reached[id]?.from === reach.from && reached[id]?.to === reach.to) return;
  reached[id] = reach;
  store(REACH, reached);
}

/** Follows it by its own name on this connection, so none ends another's watch. */
function watch(open: Open, reach: Reach = {}): void {
  open.n = undefined;
  if (open.olderRe) paging(open, { ok: false, error: "stale" });
  if (isLinked()) open.re = send({ op: "thread", session: open.thread.id, side: open.thread.id, pieces: true, ...reach });
}

export function keep(id: string, kept: Session): void {
  left.delete(id);
  left.set(id, kept);
  if (left.size > KEPT_THREADS) left.delete(left.keys().next().value!);
}

/** When each session was last peeked at (0 while a peek is on its way). */
const peeked = new Map<string, number>();
/**
 * The pointer or focus is on a session: Rust's snapshot of it, unfollowed, into the kept threads, so opening it
 * paints its rows at once instead of an empty column until the watch's snapshot comes [D477].
 */
export function peekThread(id: string): void {
  const when = peeked.get(id);
  if (opened.has(id) || when === 0 || (when !== undefined && performance.now() - when < 2000)) return;
  peeked.set(id, 0);
  ask({ op: "peek", session: id, ...reachOf(left.get(id)) }, (reply) => {
    peeked.set(id, performance.now());
    const open = at(id);
    if (!reply.ok || open?.thread.status === "ready") return;
    keep(id, reply.session);
    // Opened while it was on its way: it paints now, and the watch's snapshot replaces it.
    if (open && !open.session) setThread(open, open.thread, reply.session);
  });
}

function follow(id: string): void {
  const had = at(id);
  if (had && (had.thread.status === "loading" || had.thread.status === "ready")) return;
  // Older pages and an island are kept too, and the snapshot reaches the same rows, so the place left comes back [D516].
  const kept = left.get(id) ?? null;
  const open: Open = {
    thread: { id, status: "loading" },
    session: kept,
    re: 0,
    n: undefined,
    itemAt: new Map(),
    // The kept rows' own, so a send before the snapshot leaves an island (`latest`).
    before: kept?.before ?? null,
    after: kept?.after ?? null,
    olderRe: 0,
    rowsRun: 0,
    newerAsked: false,
    newerLater: false,
    olderDone: [],
  };
  if (had?.olderRe) paging(had, { ok: false, error: "stale" });
  opened.set(id, open);
  watch(open, kept ? reachOf(kept) : reached[id]);
}

/** Follows `ids`, the sessions the main area shows, `last` the one last used; any other's rows are kept and its watch ends. */
export function openThreads(ids: readonly string[], last: string): void {
  for (const [id, open] of opened) {
    if (ids.includes(id)) continue;
    if (open.thread.status === "ready" && open.session) keep(id, open.session);
    opened.delete(id);
    if (open.olderRe) paging(open, { ok: false, error: "stale" });
    if (isLinked()) send({ op: "thread_unwatch", side: id });
  }
  front = last;
  for (const id of ids) follow(id);
  tell();
}

/** Opens a session's thread, or asks again for one that failed; the last one's rows go at once, so no other session flashes in. */
export const openThread = (id: string): void => (opened.has(id) ? (follow(id), tell()) : openThreads([id], id));

/** Whether `id` is in a split on screen without being the one last used: what the window does isn't its. */
export const resting = (id: string): boolean => front !== id && opened.has(id);

/** A new connection: each snapshot reaches the rows it still shows, so a place far up stays put [D537]. */
export const followOpen = (): void => opened.forEach((open) => watch(open, reachOf(open.session)));

/** The connection dropped: they keep their rows; reconnecting asks for fresh snapshots. */
export function dropOpen(): void {
  for (const open of opened.values()) {
    open.n = undefined;
    if (open.olderRe) paging(open, { ok: false, error: "disconnected" });
  }
}

/** Sessions Rust no longer lists drop out of what's kept of those left. */
export function pruneOpen(live: ReadonlySet<string>): void {
  for (const k of [...peeked.keys()]) if (!live.has(k)) peeked.delete(k);
  for (const k of [...left.keys()]) if (!live.has(k)) left.delete(k);
  const gone = Object.keys(reached).filter((k) => !live.has(k));
  for (const k of gone) delete reached[k];
  if (gone.length) store(REACH, reached);
}

const failed = (open: Open, error: string): void =>
  setThread(open, { id: open.thread.id, status: error === "not_found" ? "missing" : "error", error });

/** A push of an open thread's watch. */
export function applyOpen(frame: Record<string, any>): void {
  const open = [...opened.values()].find((each) => each.re === frame.watch);
  if (!open) return;
  const { id } = open.thread;
  // The session was made again under the same id: start over from a fresh snapshot.
  if (frame.reset) return watch(open);
  if (frame.error) return failed(open, frame.error);
  if (!open.session || open.n === undefined) return;
  if (frame.n !== open.n + 1) return watch(open, reachOf(open.session));
  open.n = frame.n;
  if ("board" in frame) setBoard(id, frame.board);
  if (frame.tabs) syncTabs(id);
  const next = applyThreadFrame(open.session, frame, open.before, open.after, open.itemAt);
  if (!next) return watch(open, reachOf(open.session));
  setThread(open, open.thread, next, true);
}

/** The answer to an open thread's watch or its older page; false when it's neither. */
export function openReply(frame: Record<string, any>): boolean {
  if (!frame.re) return false;
  for (const open of opened.values()) {
    if (frame.re === open.re) {
      if (!frame.ok) return failed(open, frame.error), true;
      const next: Session = frame.session;
      setBoard(open.thread.id, frame.session.board ?? null);
      open.itemAt = new Map(next.items.map((item, at) => [item.id, at]));
      open.n = frame.n;
      open.before = frame.session.before;
      open.after = next.after ?? null;
      open.rowsRun++;
      setThread(open, { id: open.thread.id, status: "ready" }, next);
      if (open.newerLater) {
        open.newerLater = false;
        newer(open);
      }
      return true;
    }
    if (open.session && frame.re === open.olderRe) {
      if (!frame.ok) return paging(open, { ok: false, error: frame.error }), true;
      merge(open, frame);
      paging(open, { ok: true, before: open.before });
      return true;
    }
  }
  return false;
}

/** Asks for a page or an island of an open thread; its answer is dropped once the rows held start over. */
function page(open: Open | undefined, request: object, done: (result: Paged) => void): void {
  if (!open?.session || open.n === undefined) return done({ ok: false, error: "loading" });
  const [id, re, run] = [open.thread.id, open.re, open.rowsRun];
  ask({ session: id, ...request }, (frame) => {
    if (at(id) !== open || open.re !== re || open.rowsRun !== run) return done({ ok: false, error: "stale" });
    if (!frame.ok) return done({ ok: false, error: frame.error });
    merge(open, frame);
    done({ ok: true, before: open.before });
  });
}

function newer(open: Open): void {
  if (open.after === null || open.newerAsked) return;
  if (open.n === undefined) return void (open.newerLater = true);
  open.newerAsked = true;
  page(open, { op: "thread_older", after: open.after }, () => (open.newerAsked = false));
}

export const showStop = (id: string) => {
  const open = at(id);
  return markStop(id, open?.session ?? null, () => (open ? setThread(open, open.thread) : tell()));
};

/** An open thread as the view's source, a Stop on its way drawn: null while it loads. */
export type OpenSource = Omit<Source, "older"> & {
  older(): Promise<Paged>;
  /** The rows held after find went to an island far up: the page under them, or the newest again [D503]. */
  newer(): void;
  latest(): void;
  /** Find going to row `n`, not held: the turns around it, the rows between left to load as the view gets there. */
  jump(n: number): Promise<Paged>;
  findOlder(query: string, limit: number): Promise<Older>;
};

const sourceOf = (which: () => string | undefined): OpenSource => ({
  subscribe(listener) {
    threadListeners.add(listener);
    return () => threadListeners.delete(listener);
  },
  get: () => asStopped(which(), at(which())?.session ?? null),
  older() {
    const open = at(which());
    // `before` is only this session's once its snapshot is in.
    if (!open?.session || open.n === undefined) return Promise.resolve({ ok: false, error: "loading" });
    if (open.before === null) return Promise.resolve({ ok: true, before: null });
    if (!open.olderRe && !isLinked()) return Promise.resolve({ ok: false, error: "disconnected" });
    if (!open.olderRe) open.olderRe = send({ op: "thread_older", session: open.thread.id, before: open.before });
    return new Promise((done) => open.olderDone.push(done));
  },
  newer() {
    const open = at(which());
    if (open) newer(open);
  },
  latest() {
    const open = at(which());
    if (!open || open.after === null) return;
    // The island goes at once, so a message sent from it shows under the rows while the newest come.
    open.after = null;
    if (open.session) setThread(open, open.thread, { ...open.session, after: null });
    watch(open);
  },
  jump(n) {
    const open = at(which());
    // An older page on its way would start from rows no longer held.
    if (open?.olderRe) paging(open, { ok: false, error: "stale" });
    return new Promise((done) => page(open, { op: "thread_around", n }, done));
  },
  findOlder(query, limit) {
    // Bound to this session's watch: an answer after it changed (another session, a reconnect) is dropped.
    const open = at(which());
    const re = open?.re;
    return new Promise((done) => {
      if (!open?.session || open.n === undefined) return done({ ok: false, error: "loading" });
      const { id } = open.thread;
      // Every row's, held or not: the view counts only what it draws itself.
      ask({ op: "thread_find", session: id, before: Number.MAX_SAFE_INTEGER, query, limit }, (frame) => {
        if (at(id) !== open || open.re !== re) return done({ ok: false, error: "stale" });
        done(frame.ok ? { ok: true, matches: frame.matches, more: frame.more } : { ok: false, error: frame.error });
      });
    });
  },
});

/** The thread last used. */
export const threadSource = sourceOf(() => front);

const sources = new Map<string, OpenSource>();
/** Session `id`'s thread while it's open, one source for its life. */
export function threadOf(id: string): OpenSource {
  const kept = sources.get(id) ?? sourceOf(() => id);
  sources.set(id, kept);
  return kept;
}

/** The session whose pane of a split this is drawn in; none: the open one's. */
export const PaneHere = createContext<string | undefined>(undefined);

/** The thread around this: its pane's in a split, else the open one. */
export function useThreadSource(): OpenSource {
  const pane = use(PaneHere);
  return pane === undefined ? threadSource : threadOf(pane);
}
function useHere<T>(read: (thread: ThreadState | undefined) => T): T {
  const pane = use(PaneHere);
  return useSyncExternalStore(threadSource.subscribe, () => read(at(pane ?? front)?.thread));
}
/** Whether a pane isn't the one in use: a chat's moved tab has its own beside it (splits/panes.tsx). */
export const PaneRests = createContext(false);
/** Whether this is drawn in a pane of a split that isn't the one last used. */
export function useResting(): boolean {
  const pane = use(PaneHere);
  const rests = use(PaneRests);
  return useSyncExternalStore(threadSource.subscribe, () => rests || (pane !== undefined && resting(pane)));
}
export const useThreadId = (): string | undefined => useHere((thread) => thread?.id);
export const useThreadStatus = (): string => useHere((thread) => (thread ? `${thread.id}\0${thread.status}` : ""));
