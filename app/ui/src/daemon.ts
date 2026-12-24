import { useSyncExternalStore } from "react";

import { client, QUIET_MS } from "../../shared/client";
import { putList, rows, set, showPick, view } from "./daemon-hooks";
import { type ModelPick, pickArgs } from "../../shared/session/model";
import type { Daemon } from "../../shared/rows";
import type { Session } from "./thread/item";
import { applyThreadFrame, mergePage } from "../../shared/thread";
import { setBoard } from "./mockup/board";
import { pruneUncertain } from "./session/uncertain";
import { pruneDeleting } from "./sessions/archive";
import { HOME } from "./shell/tab-kinds";
import { pruneTabs, syncTabs } from "./shell/tab-store";
import { pruneLeft, store } from "./thread/left";
import { asStopped, markStop } from "./thread/stopping";
import type { Source } from "./thread/thread";
import { applySide, dropSide, followSide, sideReply } from "./thread/side";
export { sideSource } from "./thread/side";

export type { Project, Row } from "../../shared/rows";
export { connected, onPulls, usePicks, useDaemon, useDaemonProjects, useDaemonSpaces, useDaemonStatus, useDaemonUsage, useFolderChat, useHasRows, useIndexing, useOnline, useProjectLogo, useRow, useRows, useRowsOf, useRowState, useSessionRows, useSteadyRow, view } from "./daemon-hooks";

let port: MessagePort | undefined;
const wire = client((frame) => port?.postMessage(frame), onFrame);
export const send = wire.send;
let listId = 0;
// The list at N, then each update N+1, N+2… in order [D40]. A gap asks for a fresh list.
let n: number | undefined;
/** Every open terminal's handler, each taking only its own stream's frames, by its watch id [D315]. */
export const termHandlers = new Set<(frame: Record<string, any>) => void>();
/** Every live Device view's handler, each taking only its own `sim` watch's pushes (shared/device.ts SimPush). */
export const simHandlers = new Set<(frame: Record<string, any>) => void>();
var onGit: ((frame: Record<string, any>) => void) | undefined;
var onBrowser: ((call: Record<string, any>) => void) | undefined;
let browserChat = "";

/** The open thread's request: what the view shows beside the rows (loading, not found, an error). */
type ThreadState = { id: string; status: "loading" | "ready" | "missing" | "error"; error?: string };
// One open thread: its snapshot at N, then updates N+1, N+2… that replace rows by id [D40, D64].
let thread: ThreadState | undefined;
let session: Session | null = null;
let threadRe = 0;
let threadN: number | undefined;
let itemAt = new Map<string, number>();
// The `n` of the first row held, or null once the whole history is in; the older page asked for, if any [D97].
let before: number | null = null;
let olderRe = 0;
// After find went to an island far up, the `n` of the first newer row not held, or null when the rows held reach the
// newest; those come a page at a time as the view scrolls down to them [D503].
let after: number | null = null;
// Bumped when the rows held start over (a snapshot, an island), so a page asked for before then is dropped.
let rowsRun = 0;
let newerAsked = false;
// Newer rows asked for before the snapshot came: asked again once it has, as the row that asked stays drawn.
let newerLater = false;
// The older page's answer, for whoever asked.
let olderDone: ((result: Paged) => void)[] = [];
const threadListeners = new Set<() => void>();
// The sessions last left, as Rust last sent them: one opened again paints at once, its snapshot then replacing rows by id [D30].
const KEPT_THREADS = 10;
export const left = new Map<string, Session>();

// Sessions shown before Rust has made them (a start from Home, a fork, a send as new): their own commands (tabs, draft,
// seen, chips…) wait for the start's answer, or with `listed` for Rust's list to show the session, then go in order, so
// none is refused as "no session" meanwhile [D30]. One gone (given back, deleted) answers each as a dropped link, which
// no caller shows as an error, never sending it to a session Rust deleted.
type Held = { request: object; onReply?: (frame: Record<string, any>) => void };
const unmadeRuns = new Map<string, { held: Held[]; listed: boolean; draftReady: boolean }>();
export const holdRuns = (id: string, listed = false) => void (unmadeRuns.has(id) || unmadeRuns.set(id, { held: [], listed, draftReady: false }));
/** Whether session `id`'s commands still wait for Rust to make it. */
export const holding = (id: string): boolean => unmadeRuns.get(id)?.draftReady === false;
/** A chat Rust has made can save draft edits while its panel and tabs still wait for Start. */
export function allowDraftRuns(id: string): void {
  const waiting = unmadeRuns.get(id);
  if (!waiting || waiting.draftReady) return;
  waiting.draftReady = true;
  for (const { request, onReply } of waiting.held.splice(0)) ask(request, onReply);
}

export function releaseRuns(id: string, gone = false): void {
  const waiting = unmadeRuns.get(id);
  unmadeRuns.delete(id);
  for (const { request, onReply } of waiting?.held ?? []) gone ? onReply?.({ ok: false, error: "disconnected" }) : ask(request, onReply);
}

/*
 * A dropped link is most often a restart or an update, back within a second. For QUIET_MS the window stays as it was
 * (`view.daemon` keeps the last one), and what's asked meanwhile waits here to go on the next link, once and in order.
 * What went on the lost link is never sent again: its caller is told the answer was lost when the wait ends.
 */
/** Asks about something of the lost link's own, a stream or its input: never sent on the next one, where each is opened again. */
const LINK_OPS = new Set(["git", "sim_input", "sim_watch", "term_ack", "terminal"]);
const DISCONNECTED = { ok: false, error: "disconnected" };
// `var`: read by handlers other modules set while this one is still loading.
var linked = false;
let gap: ReturnType<typeof setTimeout> | undefined;
let unsent: Held[] = [];
let lost: ((frame: Record<string, any>) => void)[] = [];
/** The next connection, before it's there: what a message held in the gap goes on. */
let next = {} as Daemon;
/** Whether frames can go now, as opposed to `view.daemon`, what the window shows. */
export const isLinked = () => linked;
/** The connection a message asked now goes on (session/sent.tsx). */
export const connection = () => (gap ? next : view.daemon);

/** The wait is over: `now` shows, what was held goes if linked, else is told, as is what the lost link took. */
function endGap(now: Parameters<typeof set>[0]): void {
  clearTimeout(gap);
  gap = undefined;
  next = {} as Daemon;
  set(now);
  const [held, went] = [unsent, lost];
  [unsent, lost] = [[], []];
  for (const { request, onReply } of held) ask(request, onReply);
  for (const reply of went) reply(DISCONNECTED);
}

/** How long a request may go unanswered before its caller is told, so a lost answer never leaves one waiting. */
const TIMEOUT_MS = 60_000;
/**
 * What has no limit: each can wait on the user (a sign-in, a system prompt), the network or long work, or sends what a
 * false failure would have the user send twice. A lost connection still ends them. The ops, by `op`:
 */
const UNTIMED_OPS = new Set(["browser", "terminal", "sim_boot", "sim_control", "sim_create", "sim_delete", "sim_launch", "sim_watch"]);
/** And the commands, by a `run`'s first argument. */
const UNTIMED_RUNS = new Set([
  "accounts", "agents", "app", "archive", "attach", "awake", "browser", "computer", "delete", "draft", "feedback", "forges", "fork", "host",
  "mockup", "models", "mods", "note", "plugins", "projects", "queue", "rebirth", "reconnect", "recover", "remote", "restore", "rewind", "schedule",
  "send", "setup", "shell", "side", "sim", "source", "start", "stop", "storage", "switch", "terminal", "voice", "warm", "workers",
]);

/** Keeps `pick` as where a new chat in `project` (null: none) starts: shown at once, Rust's own back where it refused [D30]. */
export function savePick(project: string | null, pick: ModelPick): void {
  showPick(project ?? "", pick);
  ask({ op: "run", args: pickArgs(project, pick) }, (reply) => reply.ok || showPick(project ?? ""));
}

/** Sends a request to the daemon; `onReply` gets its answer, or a disconnected or timeout error. */
export function ask(request: object, onReply?: (frame: Record<string, any>) => void): number {
  const { op, args } = request as { op?: string; args?: unknown[] };
  // The session a command is about: `<command> <id>`, or `models --session <id>`.
  const named = args?.[1] === "--session" ? args[2] : args?.[1];
  // What settles a start (recover, delete) never waits for it; Stop goes once Rust lists the session, as its first turn
  // can wait on the agent long after it's made.
  const now = ["start", "recover", "delete"].includes(String(args?.[0])) || (args?.[0] === "stop" && rows.has(String(named)));
  const waiting = op === "run" && !now ? unmadeRuns.get(String(named)) : undefined;
  const panelOrTabWrite = (args?.[0] === "panel" || args?.[0] === "tabs") && args.length > 2;
  if (waiting && (!waiting.draftReady || panelOrTabWrite)) {
    waiting.held.push({ request, onReply });
    return 0;
  }
  if (!linked) {
    if (!gap) onReply?.(DISCONNECTED);
    else if (!LINK_OPS.has(String(op))) unsent.push({ request, onReply });
    else if (onReply) lost.push(onReply);
    return 0;
  }
  const untimed = op === "run" ? UNTIMED_RUNS.has(String(args?.[0])) : UNTIMED_OPS.has(String(op));
  return wire.ask(request, onReply, untimed ? 0 : TIMEOUT_MS);
}

/** Where the git watch's pushed frames go: one watch per connection [D71]. */
export function setGitHandler(handler: typeof onGit): void {
  onGit = handler;
}

/** Where agents' browser calls go: this window runs them once the daemon is told so, on each connect [D516]. */
export function setBrowserHandler(handler: typeof onBrowser): void {
  onBrowser = handler;
  if (linked) send({ op: "browser", chat: browserChat });
}
/** The chat this window shows: its agent's browser calls come here first, once this window runs them. */
export const setBrowserChat = (chat: string) => void ((browserChat = chat), onBrowser && linked && send({ op: "browser", chat }));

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

function setThread(next: ThreadState | undefined, nextSession = session, coalesce = false): void {
  thread = next;
  session = nextSession;
  if (next?.status === "ready" && nextSession) keepReach(next.id, reachOf(nextSession));
  if (coalesce) {
    if (document.hidden) {
      threadPending = true;
      return;
    }
    if (!threadFrame) threadFrame = requestAnimationFrame(flushThread);
    return;
  }
  if (threadFrame) {
    cancelAnimationFrame(threadFrame);
    threadFrame = 0;
  }
  threadPending = false;
  for (const listener of threadListeners) listener();
}

/** A page or an island put with the rows held (app/shared/thread.ts). */
function merge(frame: Record<string, any>): void {
  if (!thread || !session) return;
  const { session: next, touch } = mergePage(session, frame, before, after);
  if (!touch) rowsRun++;
  [before, after] = [next.before as number | null, next.after as number | null];
  itemAt = new Map(next.items.map((item, at) => [item.id, at]));
  setThread(thread, next);
}

/** An older page came (`before`: the new first row's `n`, null once the whole history is in), or why not. */
export type Paged = { ok: true; before: number | null } | { ok: false; error: string };
/** Find in the conversation's matches in the rows not loaded: each row's `n` and how many [D470]. */
export type Older = { ok: true; matches: { n: number; count: number }[]; more: boolean } | { ok: false; error: string };

function paging(result: Paged): void {
  olderRe = 0;
  const waiting = olderDone;
  olderDone = [];
  for (const done of waiting) done(result);
}

/** The rows a session holds, for its snapshot to reach: from its first (1 once its whole history is in) to its end [D516]. */
const reachOf = (held: Session | null | undefined): { from?: number; to?: number } =>
  held ? { from: held.before ?? 1, to: held.after ?? undefined } : {};

/**
 * The rows each session held, in this window's sessionStorage, which outlives the page: reloaded after its renderer
 * died (main.ts), a session opens on the same rows, so the place kept in thread/left.ts is on them again.
 */
const REACH = "thread-reach";
const reached: Record<string, { from?: number; to?: number }> = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(REACH) ?? "{}");
  } catch {
    return {};
  }
})();
function keepReach(id: string, reach: { from?: number; to?: number }): void {
  if (reached[id]?.from === reach.from && reached[id]?.to === reach.to) return;
  reached[id] = reach;
  store(REACH, reached);
}

function watch(reach: { from?: number; to?: number } = {}): void {
  threadN = undefined;
  if (olderRe) paging({ ok: false, error: "stale" });
  if (thread && linked) threadRe = send({ op: "thread", session: thread.id, ...reach });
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
  const at = peeked.get(id);
  if (thread?.id === id || at === 0 || (at !== undefined && performance.now() - at < 2000)) return;
  peeked.set(id, 0);
  ask({ op: "peek", session: id, ...reachOf(left.get(id)) }, (reply) => {
    peeked.set(id, performance.now());
    if (!reply.ok || (thread?.id === id && thread.status === "ready")) return;
    keep(id, reply.session);
    // Opened while it was on its way: it paints now, and the watch's snapshot replaces it.
    if (thread?.id === id && !session) setThread(thread, reply.session);
  });
}

/** Opens a session's thread; the last one's rows go at once, so no other session flashes in. */
export function openThread(id: string): void {
  if (thread?.id === id && (thread.status === "loading" || thread.status === "ready")) return;
  // Older pages and an island are kept too, and the snapshot reaches the same rows, so the place left comes back [D516].
  if (thread?.status === "ready" && session) keep(thread.id, session);
  const kept = left.get(id) ?? null;
  // The kept rows' own, so a send before the snapshot leaves an island (`latest`).
  [before, after, newerLater] = [kept?.before ?? null, kept?.after ?? null, false];
  setThread({ id, status: "loading" }, kept);
  watch(kept ? reachOf(kept) : reached[id]);
}

function applyThread(frame: Record<string, any>): void {
  if (!thread || frame.watch !== threadRe) return;
  // The session was made again under the same id: start over from a fresh snapshot.
  if (frame.reset) return watch();
  if (frame.error) return setThread({ id: thread.id, status: frame.error === "not_found" ? "missing" : "error", error: frame.error });
  if (!session || threadN === undefined) return;
  if (frame.n !== threadN + 1) return watch(reachOf(session));
  threadN = frame.n;
  if ("board" in frame) setBoard(thread.id, frame.board);
  if (frame.tabs) syncTabs(thread.id);
  setThread(thread, applyThreadFrame(session, frame, before, after, itemAt), true);
}

function subscribe(): void {
  n = undefined;
  listId = send({ op: "subscribe", partial: true });
}

function onFrame(frame: Record<string, any>): void {
  if (frame.term !== undefined) return termHandlers.forEach((handler) => handler(frame));
  if (frame.sim !== undefined && frame.re === undefined) return simHandlers.forEach((handler) => handler(frame));
  if (frame.git !== undefined && frame.re === undefined) return onGit?.(frame);
  if (frame.browser !== undefined && frame.re === undefined) return onBrowser?.(frame.browser);
  // Try it on a computer-use offer card: its page in the Extensions sheet, its switch first on it, even from the
  // menu-bar item, as Try it may come from the phone [archived-bench D61]. Only the main window asks.
  if (frame.settings !== undefined && frame.re === undefined) {
    void import("./settings/shell").then(({ openSettingsRoute }) => openSettingsRoute(frame.settings, undefined, undefined, true));
    return;
  }
  // A page an accepted card was about, over the chat.
  if (frame.peek !== undefined && frame.re === undefined) {
    void import("./browser/peek").then(({ openPeek }) => openPeek(frame.peek, frame.session ?? HOME));
    return;
  }
  // Not a reply that came after its request timed out, which may say the same.
  if (frame.status === "running" && frame.re === undefined) {
    clearTimeout(lasting);
    lasting = undefined;
    linked = true;
    const daemon = Object.assign(next, { pid: frame.pid, version: frame.version, build: frame.build });
    subscribe();
    if (onBrowser) send({ op: "browser", chat: browserChat });
    // The open thread's snapshot reaches the rows it still shows, so a place far up stays put [D537].
    watch(reachOf(session));
    followSide();
    endGap({ daemon, refused: undefined, stuck: undefined });
  } else if (frame.status === "refused" || (frame.re === listId && frame.ok === false)) {
    linked = false;
    endGap({ daemon: null, refused: frame.error }); // an app a session's agent opened: told by the list's answer, with no rows then
  } else if (frame.re === listId) {
    n = frame.n;
    listed(frame, true, true);
  } else if (sideReply(frame)) {
    return;
  } else if (thread && frame.re === threadRe) {
    if (!frame.ok) return setThread({ id: thread.id, status: frame.error === "not_found" ? "missing" : "error", error: frame.error });
    const next: Session = frame.session;
    setBoard(thread.id, frame.session.board ?? null);
    itemAt = new Map(next.items.map((item, at) => [item.id, at]));
    threadN = frame.n;
    before = frame.session.before;
    after = next.after ?? null;
    rowsRun++;
    setThread({ id: thread.id, status: "ready" }, next);
    if (newerLater) {
      newerLater = false;
      threadSource.newer();
    }
  } else if (thread && session && olderRe && frame.re === olderRe) {
    if (!frame.ok) return paging({ ok: false, error: frame.error });
    merge(frame);
    paging({ ok: true, before });
  } else if (frame.thread !== undefined) {
    if (!applySide(frame)) applyThread(frame);
  } else if (frame.re === undefined && typeof frame.n === "number" && n !== undefined) {
    if (frame.n !== n + 1) return subscribe();
    n = frame.n;
    listed(frame, false, (frame.gone as string[]).length > 0 || view.indexing !== undefined);
  }
}

function listed(frame: Record<string, any>, first: boolean, prune: boolean): void {
  putList(frame, first);
  if (frame.indexing) return;
  if (prune) {
    const live = new Set(rows.keys());
    pruneUncertain(live); pruneDeleting(live); pruneLeft(live); pruneTabs(live);
    for (const k of [...peeked.keys()]) if (!live.has(k)) peeked.delete(k);
    for (const k of [...left.keys()]) if (!live.has(k)) left.delete(k);
    let dirtyR = false;
    for (const k of Object.keys(reached)) if (!live.has(k)) { delete reached[k]; dirtyR = true; }
    if (dirtyR) store(REACH, reached);
  }
  for (const [id, { listed }] of unmadeRuns) if (listed && rows.has(id)) releaseRuns(id);
}

/** How long after the page loads a daemon that hasn't answered yet counts as still starting. */
const STARTING_MS = 5000;
/** How long the daemon may go unanswered before the page says so (proposed): an update's handover takes seconds [D2]. */
const LASTING_MS = 60_000;
let lasting: ReturnType<typeof setTimeout> | undefined;
const unanswered = () => (lasting ??= setTimeout(() => set({ stuck: true }), LASTING_MS));
unanswered();

// At module level, not in an effect: main posts the port once the page has loaded, maybe before React's first effect.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== "daemon-port") return;
  [port] = event.ports;
  wire.reset();
  port.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => {
    if (data) return wire.receive(data);
    wire.reset();
    linked = false;
    n = undefined;
    // The open thread keeps its rows while disconnected; reconnecting asks for a fresh snapshot.
    threadN = undefined;
    dropSide();
    lost.push(...wire.drop());
    if (olderRe) paging({ ok: false, error: "disconnected" });
    unanswered();
    // It keeps its first drop's end, however many tries fail meanwhile.
    if (view.daemon) return void (gap ??= setTimeout(endGap, QUIET_MS, { daemon: null }));
    // Before the first connection a failed try is the daemon main just launched still starting: connecting, not
    // disconnected. The socket tries every 250ms, so one that never comes up says so once this has passed [D476].
    endGap(view.daemon !== undefined || performance.now() > STARTING_MS ? { daemon: null } : {});
  };
});

/** Asks for a page or an island of the open thread; its answer is dropped once the rows held start over. */
function page(request: object, done: (result: Paged) => void): void {
  const [id, re, run] = [thread?.id, threadRe, rowsRun];
  if (!id || !session || threadN === undefined) return done({ ok: false, error: "loading" });
  ask({ session: id, ...request }, (frame) => {
    if (thread?.id !== id || threadRe !== re || rowsRun !== run) return done({ ok: false, error: "stale" });
    if (!frame.ok) return done({ ok: false, error: frame.error });
    merge(frame);
    done({ ok: true, before });
  });
}

export const showStop = (id: string) => markStop(id, thread?.id === id ? session : null, () => setThread(thread, session));
/** The open thread as the view's source, a Stop on its way drawn: null while it loads. */
export const threadSource: Omit<Source, "older"> & {
  older(): Promise<Paged>;
  /** The rows held after find went to an island far up: the page under them, or the newest again [D503]. */
  newer(): void;
  latest(): void;
  /** Find going to row `n`, not held: the turns around it, the rows between left to load as the view gets there. */
  jump(n: number): Promise<Paged>;
  findOlder(query: string, limit: number): Promise<Older>;
} = {
  subscribe(listener) {
    threadListeners.add(listener);
    return () => threadListeners.delete(listener);
  },
  get: () => asStopped(thread?.id, session),
  older() {
    // `before` is only this session's once its snapshot is in.
    if (!thread || !session || threadN === undefined) return Promise.resolve({ ok: false, error: "loading" });
    if (before === null) return Promise.resolve({ ok: true, before: null });
    if (!olderRe && !linked) return Promise.resolve({ ok: false, error: "disconnected" });
    if (!olderRe) olderRe = send({ op: "thread_older", session: thread.id, before });
    return new Promise((done) => olderDone.push(done));
  },
  newer() {
    if (after === null || newerAsked) return;
    if (threadN === undefined) return void (newerLater = true);
    newerAsked = true;
    page({ op: "thread_older", after }, () => (newerAsked = false));
  },
  latest() {
    if (after === null) return;
    // The island goes at once, so a message sent from it shows under the rows while the newest come.
    after = null;
    if (thread && session) setThread(thread, { ...session, after: null });
    watch();
  },
  jump(n) {
    // An older page on its way would start from rows no longer held.
    if (olderRe) paging({ ok: false, error: "stale" });
    return new Promise((done) => page({ op: "thread_around", n }, done));
  },
  findOlder(query, limit) {
    // Bound to this session's watch: an answer after it changed (another session, a reconnect) is dropped.
    const id = thread?.id;
    const re = threadRe;
    return new Promise((done) => {
      if (!id || !session || threadN === undefined) return done({ ok: false, error: "loading" });
      if (before === null && after === null) return done({ ok: true, matches: [], more: false });
      // Every row's, so an answer stays whole while the rows held move (an island, a page): the view counts its own.
      ask({ op: "thread_find", session: id, before: Number.MAX_SAFE_INTEGER, query, limit }, (frame) => {
        if (thread?.id !== id || threadRe !== re) return done({ ok: false, error: "stale" });
        done(frame.ok ? { ok: true, matches: frame.matches, more: frame.more } : { ok: false, error: frame.error });
      });
    });
  },
};

export const useThread = (): ThreadState | undefined => useSyncExternalStore(threadSource.subscribe, () => thread);
export const useThreadId = (): string | undefined => useSyncExternalStore(threadSource.subscribe, () => thread?.id);
export const useThreadStatus = (): string => useSyncExternalStore(threadSource.subscribe, () => (thread ? `${thread.id}\0${thread.status}` : ""));
