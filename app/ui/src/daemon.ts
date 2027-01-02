import { client, QUIET_MS } from "../../shared/client";
import { putList, rows, set, showPick, view } from "./daemon-hooks";
import { type ModelPick, pickArgs } from "../../shared/session/model";
import type { Daemon } from "../../shared/rows";
import { pace } from "./pace";
import { pruneUncertain } from "./session/uncertain";
import { pruneDeleting } from "./sessions/archive";
import { HOME } from "./shell/tab-kinds";
import { pruneTabs } from "./shell/tab-store";
import { pruneLeft } from "./thread/left";
import { applyOpen, dropOpen, followOpen, openReply, pruneOpen } from "./thread/open";
import { applySide, dropSide, followSide, sideReply } from "./thread/side";
export { sideSource } from "./thread/side";
export { keep, left, openThread, openThreads, type OpenSource, type Older, type Paged, PaneHere, PaneRests, peekThread, resting, showStop, threadOf, threadSource, useResting, useThreadId, useThreadSource, useThreadStatus } from "./thread/open";

export type { Project, Row } from "../../shared/rows";
export { connected, onPulls, usePicks, useDaemon, useDaemonProjects, useDaemonSpaces, useDaemonStatus, useDaemonUsage, useFolderChat, useHasRows, useIndexing, useOnline, useProjectLogo, useRow, useRowActivity, useRows, useRowsOf, useRowState, useSessionRows, useSteadyRow, view } from "./daemon-hooks";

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
let browserChats: string[] = [];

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
  const tabWrite = args?.[0] === "tabs" && args.length > 2;
  if (waiting && (!waiting.draftReady || tabWrite)) {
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
  if (linked) send({ op: "browser", chats: browserChats });
}
/** The chats this window shows: their agents' browser calls come here first, once this window runs them. */
export const setBrowserChats = (chats: string[]) => void ((browserChats = chats), onBrowser && linked && send({ op: "browser", chats }));

function subscribe(): void {
  n = undefined;
  listId = send({ op: "subscribe", partial: true, ...pace() });
}

function onFrame(frame: Record<string, any>): void {
  if (frame.term !== undefined) return termHandlers.forEach((handler) => handler(frame));
  if (frame.sim !== undefined && frame.re === undefined) return simHandlers.forEach((handler) => handler(frame));
  if (frame.git !== undefined && frame.re === undefined) return onGit?.(frame);
  if (frame.browser !== undefined && frame.re === undefined) return onBrowser?.(frame.browser);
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
    if (onBrowser) send({ op: "browser", chats: browserChats });
    followOpen();
    followSide();
    endGap({ daemon, refused: undefined, stuck: undefined });
  } else if (frame.status === "refused" || (frame.re === listId && frame.ok === false)) {
    linked = false;
    endGap({ daemon: null, refused: frame.error }); // an app a session's agent opened: told by the list's answer, with no rows then
  } else if (frame.re === listId) {
    n = frame.n;
    listed(frame, true, true);
  } else if (sideReply(frame) || openReply(frame)) {
    return;
  } else if (frame.thread !== undefined) {
    if (!applySide(frame)) applyOpen(frame);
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
    pruneUncertain(live); pruneDeleting(live); pruneLeft(live); pruneTabs(live); pruneOpen(live);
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

/** The link is gone, by its own word or as main put another in its place. */
function down(): void {
  wire.reset();
  linked = false;
  n = undefined;
  dropSide();
  lost.push(...wire.drop());
  dropOpen();
  unanswered();
  // It keeps its first drop's end, however many tries fail meanwhile.
  if (view.daemon) return void (gap ??= setTimeout(endGap, QUIET_MS, { daemon: null }));
  // Before the first connection a failed try is the daemon main just launched still starting: connecting, not
  // disconnected. The socket tries every 250ms, so one that never comes up says so once this has passed [D476].
  endGap(view.daemon !== undefined || performance.now() > STARTING_MS ? { daemon: null } : {});
}
// At module level, not in an effect: main posts the port once the page has loaded, maybe before React's first effect.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== "daemon-port") return;
  if (port) (port.close(), down());
  [port] = event.ports;
  port.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => (data ? wire.receive(data) : down());
});

// One that can't start never answers: the launch screen says why, until one does.
window.brigadier?.onDaemonFailed?.((why) => view.daemon || set({ refused: why }));
