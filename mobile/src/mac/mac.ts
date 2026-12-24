// Each signed-in computer's lists and the open thread, as the desktop's daemon.ts keeps them: a snapshot, then numbered
// pushes naming what changed by id; a gap asks for a fresh snapshot. The phone holds every paired computer's at once
// [phone-polish D25]; `lists` is the focused one's, what the screens inside a session read.
import { useMemo } from "react";
import type { Frame } from "../../../app/shared/client";
import { applyListFrame, isHelper, type Project, type Row } from "../../../app/shared/rows";
import { applySpacesFrame, type Folder, type Space, type SpacesHeld } from "../../../app/shared/spaces";
import { closed } from "../../../app/shared/session/actions";
import type { ModelPick, ModelPicks } from "../../../app/shared/session/model";
import { store } from "../../../app/shared/store";
import { applyThreadFrame, mergePage, type Session } from "../../../app/shared/thread";
import Link from "../../modules/link";
import { restore, keep, trimThread } from "../cache";
import { fast, since, snapshot, reading, placeKey, places, threadPlace, type Position, type Saved } from "./resume";
export { readBack, rememberThreadPlace, threadPlace } from "./resume";
import { focus, linkOf, macNow, onClosed } from "../link";
import { onCard } from "../liveActivity";
import { keepRoute } from "../pair/pair";
import { dismissSessionNotifications, forgetPush } from "../push";
import { onTcp } from "../site/site";
import { applySide, followSide, isSide, send, side, sideMacNow, signedStreams } from "./side";

export { followSide, side, sideOlder } from "./side";

/** `usage`: when the accounts the computer keeps last changed, so a reader reads them again [D213]; `pulls`: its pull requests folders' kept searches, the same; `picks`: what a new chat starts on, Rust's. */
/** `indexing`: while Rust rebuilds its list, the partial rows it has so far, the sidebar's alone; `rows` stays the last whole list. */
type Lists = Position & { rows: Row[]; indexing?: Row[]; projects: Project[]; spaces: Space[]; inbox?: Space; folders: Folder[]; pullPrefs?: SpacesHeld["pullPrefs"]; ready: boolean; name: string; usage?: number; pulls?: number; picks?: ModelPicks };
/** Each computer's lists by its key: `ready` while its stream is signed in; once it ends, what was shown stays, not live. */
export const computers = store<Record<string, Lists>>({});
const EMPTY = { rows: [], projects: [], spaces: [], folders: [], ready: false, mac: "" };
/** The focused computer's lists. `mac`: its key, "" once its stream ended; rows of no computer now connected are inert. */
export const lists = store<{ rows: Row[]; projects: Project[]; spaces: Space[]; folders: Folder[]; ready: boolean; mac: string }>(EMPTY);
const mirror = () => {
  const l = computers.get()[macNow()];
  const prev = lists.get();
  if (l && prev.ready === l.ready && prev.mac === (l.ready ? macNow() : "") && prev.rows === l.rows && prev.projects === l.projects && prev.spaces === l.spaces && prev.folders === l.folders) return;
  lists.set(l ? { rows: l.rows, projects: l.projects, spaces: l.spaces, folders: l.folders, ready: l.ready, mac: l.ready ? macNow() : "" } : EMPTY);
};
// The focus moved (or the focused stream ended): the screens read the computer in front now.
onClosed(mirror);
const put = (pk: string, l: Partial<Lists>, save = true) => {
  const was = computers.get()[pk] ?? { rows: [], projects: [], spaces: [], folders: [], ready: false, name: "" };
  const next = { ...was, ...l };
  if (save && !("n" in l)) next.cursor = undefined; // An optimistic edit isn't a server snapshot.
  computers.set({ ...computers.get(), [pk]: next });
  if (save && !next.indexing) keep(pk, "lists", { cursor: next.cursor, n: next.n, rows: next.rows, projects: next.projects, spaces: next.spaces, inbox: next.inbox, folders: next.folders, pullPrefs: next.pullPrefs, name: next.name, picks: next.picks });
  if (pk === macNow()) mirror();
};

/** The paired computers' lists as last kept on the device, shown not live until each signs in [D98, D108]. */
export function seed(macs: readonly { pk: string; name: string }[]) {
  for (const { pk, name } of macs) {
    if (computers.get()[pk]) continue;
    void Promise.resolve(restore<Lists>(pk, "lists")).then((saved) => {
      if (!saved || computers.get()[pk]) return;
      put(pk, { ...saved, spaces: saved.spaces ?? [], folders: saved.folders ?? [], name, ready: false }, false);
    });
  }
}

/** Project `id` of computer `pk` shows `change` at once, till the next list push says; returns the undo [D98]. */
export function showProject(pk: string, id: string, change: Partial<Project>) {
  const of = () => computers.get()[pk]?.projects ?? [];
  const was = of().find((each) => each.id === id);
  const set = (to: Partial<Project>) => put(pk, { projects: of().map((each) => (each.id === id ? { ...each, ...to } : each)) });
  if (!was) return () => {};
  set(change);
  return () => set(Object.fromEntries(Object.keys(change).map((key) => [key, was[key as keyof Project]])));
}

/** Space or folder `id` of computer `pk` shows `change` at once, till the next spaces push says; returns the undo [D98]. */
export function showSpaces(pk: string, kind: "spaces" | "folders", id: string, change: Partial<Space & Folder>) {
  const of = () => (computers.get()[pk]?.[kind] ?? []) as (Space | Folder)[];
  const was = of().find((each) => each.id === id);
  const set = (to: object) => put(pk, { [kind]: of().map((each) => (each.id === id ? { ...each, ...to } : each)) });
  if (!was) return () => {};
  set(change);
  return () => set(Object.fromEntries(Object.keys(change).map((key) => [key, was[key as keyof typeof was]])));
}

/** Each computer's picks as its list last sent them. */
const rustPicks = new Map<string, ModelPicks>();
/** A pick of computer `pk` (`key`: a project id, "" none) shown at once, till its list sends its own; `pick` undefined: back to the list's. */
export const showPick = (pk: string, key: string, pick?: ModelPick) =>
  put(pk, { picks: pick ? { ...computers.get()[pk]?.picks, [key]: pick } : (rustPicks.get(pk) ?? computers.get()[pk]?.picks) });

/** The computer picked, or "all": kept on the device, whose lists the screens show. */
const SHOWING_KEY = "picked-computer";
const readShowing = () => {
  if (Link.screen) return "all";
  try { return localStorage.getItem(SHOWING_KEY) || "all"; } catch { return "all"; }
};
export const showing = store(readShowing());
showing.subscribe(() => { if (!Link.screen) try { localStorage.setItem(SHOWING_KEY, showing.get()); } catch {} });

/** A session, project, space, or folder of the list, tagged with the key of the computer it is on. */
export type Listed = Row & { mac: string };
export type ListedProject = Project & { mac: string };
export type ListedSpace = Space & { mac: string };
export type ListedFolder = Folder & { mac: string };

const decoratedRows = new WeakMap<Row[], Listed[]>();
const decoratedProjects = new WeakMap<Project[], ListedProject[]>();
const decoratedSpaces = new WeakMap<Space[], ListedSpace[]>();
const decoratedFolders = new WeakMap<Folder[], ListedFolder[]>();
const rowCache = new Map<string, WeakMap<Row, Listed>>();
const projectCache = new Map<string, WeakMap<Project, ListedProject>>();

function listedSpaces(pk: string, spaces: Space[]): ListedSpace[] {
  let out = decoratedSpaces.get(spaces);
  if (!out) (out = spaces.map((s) => ({ ...s, mac: pk })), decoratedSpaces.set(spaces, out));
  return out;
}

function listedFolders(pk: string, folders: Folder[]): ListedFolder[] {
  let out = decoratedFolders.get(folders);
  if (!out) (out = folders.map((f) => ({ ...f, mac: pk })), decoratedFolders.set(folders, out));
  return out;
}

function listedRows(pk: string, rows: Row[]): Listed[] {
  let out = decoratedRows.get(rows);
  if (out) return out;
  let per = rowCache.get(pk);
  if (!per) (per = new WeakMap(), rowCache.set(pk, per));
  out = rows.map((row) => {
    let wrapped = per!.get(row);
    if (!wrapped) {
      wrapped = { ...row, mac: pk };
      per!.set(row, wrapped);
    }
    return wrapped;
  });
  decoratedRows.set(rows, out);
  return out;
}

function listedProjects(pk: string, projects: Project[]): ListedProject[] {
  let out = decoratedProjects.get(projects);
  if (out) return out;
  let per = projectCache.get(pk);
  if (!per) (per = new WeakMap(), projectCache.set(pk, per));
  out = projects.map((project) => {
    let wrapped = per!.get(project);
    if (!wrapped) {
      wrapped = { ...project, mac: pk };
      per!.set(project, wrapped);
    }
    return wrapped;
  });
  decoratedProjects.set(projects, out);
  return out;
}

/**
 * The sessions list's view [phone-polish D24, D25]: with `pc` "all", the sessions and projects of every connected
 * paired computer, merged; with a computer's key, that one's (still shown, inert, once its stream ended). `pcs` are the
 * connected computers, for the tabs above the list; `ready` whether any of those shown is live.
 */
export function useSessions(pc: string, all: Record<string, Lists>) {
  return useMemo(() => {
    const pcs = Object.entries(all).filter(([, l]) => l.ready).map(([pk, l]) => ({ pk, name: l.name }));
    const keys = pc !== "all" ? [pc] : Object.keys(all);
    if (keys.length === 1) {
      const pk = keys[0]!;
      const comp = all[pk];
      return {
        pcs,
        ready: Boolean(comp?.ready),
        rows: comp ? listedRows(pk, comp.indexing ?? comp.rows) : [],
        projects: comp ? listedProjects(pk, comp.projects) : [],
        spaces: comp ? listedSpaces(pk, comp.spaces) : [],
        folders: comp ? listedFolders(pk, comp.folders) : [],
        pullPrefs: { [pk]: comp?.pullPrefs },
      };
    }
    return {
      pcs,
      ready: keys.some((pk) => all[pk]?.ready),
      rows: keys.flatMap((pk) => (all[pk] ? listedRows(pk, all[pk]!.indexing ?? all[pk]!.rows) : [])),
      projects: keys.flatMap((pk) => (all[pk] ? listedProjects(pk, all[pk]!.projects) : [])),
      spaces: keys.flatMap((pk) => (all[pk] ? listedSpaces(pk, all[pk]!.spaces) : [])),
      folders: keys.flatMap((pk) => (all[pk] ? listedFolders(pk, all[pk]!.folders) : [])),
      pullPrefs: Object.fromEntries(keys.map((pk) => [pk, all[pk]?.pullPrefs])),
    };
  }, [all, pc]);
}

export type Thread =
  | { id: string; status: "loading"; session: Session | null }
  | { id: string; status: "ready"; session: Session }
  | { id: string; status: "missing" | "error"; session: Session | null; error?: string };
export const thread = store<Thread | null>(null);

thread.subscribe(() => {
  const open = thread.get();
  if (open?.status !== "ready") return;
  keep(threadMac, `thread:${open.id}`, open.session, 1500);
});

// Each computer's list subscription: the last push's number and the rows and projects held.
type Sub = Position & { re: number; rows: Map<string, Row>; projects: Map<string, Project>; spaces: Space[]; inbox?: Space; folders: Folder[]; pullPrefs?: SpacesHeld["pullPrefs"] };
const subs = new Map<string, Sub>();
const subOf = (pk: string) => subs.get(pk) ?? subs.set(pk, { re: 0, rows: new Map(), projects: new Map(), spaces: [], folders: [] }).get(pk)!;

// The open thread's computer, its watch's id, its last push's number, and rAF-batched streaming state.
let threadMac = "";
export const threadMacNow = () => threadMac;
let threadRe = 0;
let threadN: number | undefined;
let olderRe = 0;
export const historyPage = store<"idle" | "loading" | "error">("idle");
let pendingThread: Thread | null = null;
let itemAt = new Map<string, number>();
let itemsAt: Session["items"] | null = null;
let threadRaf: number | null = null;

function flushThread() {
  if (threadRaf !== null) (cancelAnimationFrame(threadRaf), (threadRaf = null));
  if (!pendingThread) return;
  const next = pendingThread;
  pendingThread = null;
  thread.set(next);
}

function clearPendingThread() {
  if (threadRaf !== null) (cancelAnimationFrame(threadRaf), (threadRaf = null));
  pendingThread = null;
}

/** Signed in: resume the open thread and this computer's lists. */
export function start(pk: string, name: string) {
  linkOf(pk).settle();
  signedStreams.set(pk, linkOf(pk).streamNow());
  if (computers.get()[pk]?.name !== name) put(pk, { name }, false);
  linkOf(pk).onPush((frame) => {
    // A push that can't be applied is asked for again whole, once per push: the list's snapshot, or the thread's.
    try {
      onFrame(pk, frame);
    } catch (error) {
      console.warn("push fault:", error);
      const open = thread.get();
      if (frame.thread !== undefined && isSide(pk, frame)) followSide(side.get()?.id ?? null, pk);
      else if (frame.thread !== undefined) open && threadMac === pk && watch(open.id, open.session, pk);
      else subscribe(pk);
    }
  });
  flushThread();
  const open = thread.get();
  if (open && threadMac === pk) watch(open.id, open.session, pk);
  subscribe(pk);
  if (sideMacNow() === pk) followSide(side.get()!.id, pk);
}

/** Computer `pk`'s stream ended: what is shown stays, marked not live (unless its end is hushed), until its next sign-in. */
export function stop(pk: string) {
  signedStreams.delete(pk);
  linkOf(pk).onPush(null);
  subOf(pk).n = undefined;
  if (threadMac === pk) {
    flushThread();
    [threadN, threadRe, olderRe] = [undefined, 0, 0];
    historyPage.set("idle");
  }
  if (computers.get()[pk] && linkOf(pk).shownNow() < 0) put(pk, { ready: false }, false);
}

/** Computer `pk` was forgotten: nothing of it stays shown. */
export function drop(pk: string) {
  stop(pk);
  subs.delete(pk);
  forgetPush(pk);
  for (const key of [...places.keys()]) if (key.startsWith(`${pk}\n`)) places.delete(key);
  const { [pk]: _, ...rest } = computers.get();
  computers.set(rest);
  if (pk === macNow()) mirror();
}

function subscribe(pk: string, partial = true) {
  const sub = subOf(pk);
  sub.n = undefined;
  const held = computers.get()[pk];
  const req = partial ? { op: "subscribe", partial: true, ...since(pk, held?.indexing ? null : held) } : { op: "subscribe" };
  const re = send(pk, req, (reply) => {
    if (re !== sub.re) return;
    if (reply.ok === false) {
      if (reply.error === "closed") return;
      // Older daemons refuse `partial` on `subscribe`; fall back immediately to plain `subscribe`.
      if (partial) return subscribe(pk, false);
      setTimeout(() => subOf(pk).re === re && linkOf(pk).streamNow() >= 0 && subscribe(pk, false), 2000);
      return;
    }
    const base = reply.delta ? held : reply;
    sub.rows = new Map((Array.isArray(base?.rows) ? base.rows as Row[] : []).filter((row) => !isHelper(row)).map((row) => [row.id, row]));
    sub.projects = new Map((Array.isArray(base?.projects) ? base.projects as Project[] : []).map((p) => [p.id, p]));
    if (reply.delta) applyListFrame(reply, sub.rows, sub.projects);
    sub.cursor = reply.cursor;
    const sf = applySpacesFrame(reply, reply.delta && held ? held : { spaces: [], folders: [] });
    [sub.spaces, sub.inbox, sub.folders, sub.pullPrefs] = [sf.spaces, sf.inbox, sf.folders, sf.pullPrefs];
    sub.n = reply.n;
    // An older daemon sends none: the phone's own kept ones stand.
    const picks = reply.picks ?? held?.picks;
    if (picks) rustPicks.set(pk, picks);
    putList(pk, sub, Boolean(reply.indexing), { ready: true, usage: reply.usage as number | undefined, pulls: reply.pulls as number | undefined, ...(reply.picks ? { picks: reply.picks as ModelPicks } : {}) });
  });
  sub.re = re;
}

/** Opens a session's thread, on computer `mac` (by default the focused one, which it becomes); the computer follows one thread per connection, so the last one stops. */
export function openThread(id: string, mac = macNow()) {
  focus(mac);
  flushThread();
  void dismissSessionNotifications(id);
  const open = thread.get();
  if (open?.id === id && threadMac === mac && open.status !== "error") return;
  if (open && !reading.has(placeKey(threadMac, open.id))) trimThread(threadMac, open.id);
  threadMac = mac;
  [threadRe, threadN] = [0, undefined];
  historyPage.set("idle");
  const saved = restore<Saved>(mac, `thread:${id}`);
  const loading: Thread = { id, status: "loading", session: saved instanceof Promise ? null : saved };
  thread.set(loading);
  const show = (session: Saved | null) => {
    if (thread.get() !== loading || threadMac !== mac) return;
    if (session && !loading.session) thread.set({ ...loading, session });
    // start() watches after a pending sign-in. Never send a request into its handshake.
    if (!threadRe) watch(id, session, mac);
  };
  if (saved instanceof Promise) void saved.then(show);
  else show(saved);
}

export function closeThread() {
  flushThread();
  const prevMac = threadMac;
  const hadWatch = threadRe !== 0;
  const open = thread.get();
  if (open && !reading.has(placeKey(threadMac, open.id))) trimThread(threadMac, open.id);
  thread.set(null);
  threadRe = 0;
  threadN = undefined;
  if (hadWatch && prevMac) send(prevMac, { op: "thread_unwatch" }, () => {});
}

function watch(id: string, held: Saved | null, mac = macNow()) {
  clearPendingThread();
  threadMac = mac;
  threadN = undefined;
  olderRe = newerRe = jumpRe = 0;
  historyPage.set("idle");
  // Keep a reader's pages. At the newest message a saved copy never widens the first request.
  // A linked chat leaves this screen mounted. Its live reading position still applies while reopening.
  const back = reading.has(placeKey(mac, id)) || (thread.get()?.status === "ready" ? held?.after != null : threadPlace(mac, id));
  const reach = held && back ? { from: held.before ?? 1, ...(held.after != null && { to: held.after }) } : {};
  const re = send(mac, { op: "thread", session: id, ...reach, ...since(mac, held) }, (reply) => {
    if (re !== threadRe || threadMac !== mac || thread.get()?.id !== id) return;
    // The stream ended first: the thread waits for its computer, and the next sign-in asks again (`start`).
    if (reply.error === "closed") return;
    if (!reply.ok) return thread.set({ id, status: reply.error === "not_found" ? "missing" : "error", session: held ?? thread.get()!.session, error: reply.error });
    const session = snapshot(reply, held);
    if (!session) return watch(id, null, mac);
    threadN = reply.n;
    thread.set({ id, status: "ready", session });
  });
  threadRe = re;
}

/** The page before the first row held; false when there is none or one is on its way. */
export function older(): boolean {
  flushThread();
  const open = thread.get();
  if (open?.status !== "ready" || open.session.before == null || olderRe) return false;
  olderRe = page({ op: "thread_older", before: open.session.before }, (ok) => {
    olderRe = 0;
    historyPage.set(ok ? "idle" : "error");
  }, () => olderRe);
  historyPage.set(olderRe ? "loading" : "error");
  return olderRe !== 0;
}

/** Find going to row `n`, not held: the turns around it, an island; the rows under it come as the view gets there [D503]. */
export function jump(n: number, done: (ok: boolean) => void) {
  flushThread();
  // An older page on its way would start from rows no longer held.
  olderRe = newerRe = 0;
  historyPage.set("idle");
  jumpRe = page({ op: "thread_around", n }, done, () => jumpRe);
  if (!jumpRe) done(false);
}

/** The page under an island's last row, one at a time. */
export function newer() {
  flushThread();
  const after = thread.get()?.session?.after;
  if (after == null || newerRe) return;
  newerRe = page({ op: "thread_older", after }, () => (newerRe = 0), () => newerRe);
}

/** Back from an island to the newest rows: the snapshot again, the island gone at once. */
export function latest() {
  flushThread();
  const open = thread.get();
  if (open?.status !== "ready" || open.session.after == null) return;
  thread.set({ ...open, session: { ...open.session, after: null } });
  watch(open.id, null, threadMac);
}

let jumpRe = 0;
let newerRe = 0;
/** A page of the open thread put with its rows (the desktop's merge, app/shared/thread.ts); `mine`, whether it is still the one asked. */
function page(req: object, done: (ok: boolean) => void, mine: () => number): number {
  const open = thread.get();
  if (open?.status !== "ready" || threadN === undefined) return 0;
  const [id, mac, watching] = [open.id, threadMac, threadRe];
  const re: number = send(mac, { session: id, ...(fast(mac) && { limit: 80 }), ...req }, (reply) => {
    if (re !== mine() || threadRe !== watching || threadMac !== mac) return;
    flushThread();
    const now = thread.get();
    const ok = reply.ok === true && now?.id === id && now.status === "ready";
    if (ok) thread.set({ ...now, session: mergePage(now.session, reply, now.session.before ?? null, now.session.after ?? null).session });
    done(ok);
  });
  return re;
}

/** Who takes a terminal's pushes (`term`), as the desktop's termHandlers: the terminal sheet open. */
export const termHandlers = new Set<(frame: Frame) => void>();
/** Who takes a simulator's live pushes (`sim`): the native DeviceScreen open. */
export const simHandlers = new Set<(frame: Frame) => void>();
/** Who takes live computer browser tab audio chunks (`screenAudio`): Live browser view open. */
export const screenAudioHandlers = new Set<(frame: Frame) => void>();

function onFrame(pk: string, frame: Frame) {
  if (frame.route !== undefined) return void keepRoute(pk, frame.route).catch(() => {});
  if (frame.card !== undefined) return onCard(pk, frame.card);
  // A terminal's, simulator's and site's live on the focused computer's stream; the thread's on its own computer's.
  if (frame.term !== undefined) return pk === macNow() && termHandlers.forEach((handler) => handler(frame));
  if (frame.sim !== undefined) return pk === macNow() && simHandlers.forEach((handler) => handler(frame));
  if (frame.screenAudio !== undefined) return pk === macNow() && screenAudioHandlers.forEach((handler) => handler(frame));
  if (frame.tcp !== undefined) return pk === macNow() && onTcp(frame);
  if (frame.thread !== undefined) return isSide(pk, frame) ? applySide(frame) : pk === threadMac && applyThread(frame);
  const sub = subOf(pk);
  if (frame.re !== undefined || typeof frame.n !== "number" || sub.n === undefined) return;
  if (frame.n !== sub.n + 1) return subscribe(pk);
  // Applied before its number is taken: one that throws leaves the number where it was, so it is asked for again.
  applyListFrame(frame, sub.rows, sub.projects);
  Object.assign(sub, applySpacesFrame(frame, sub));
  sub.n = frame.n;
  if (frame.picks) rustPicks.set(pk, frame.picks as ModelPicks);
  putList(pk, sub, Boolean(frame.indexing), { ready: true, usage: frame.usage, pulls: frame.pulls, ...(frame.picks ? { picks: frame.picks as ModelPicks } : {}) }, frame);
}

/**
 * A list as Rust holds it now, as the desktop's putList: while it's indexing, the partial rows go to `indexing` for the
 * sidebar only, and nothing is kept on the device, so the last whole list stays what the rest reads and what opens next.
 */
function putList(pk: string, sub: Sub, indexing: boolean, rest: Partial<Lists>, change?: Frame) {
  const was = computers.get()[pk];
  const rows = was && change && !change.rows.length && !change.gone.length ? was.indexing ?? was.rows : [...sub.rows.values()];
  const projects = was && change && !change.projects?.length && !change.projects_gone?.length ? was.projects : [...sub.projects.values()];
  // A local edit invalidated the saved cursor. Only a new snapshot can vouch for those rows.
  const cursor = change && !was?.cursor && !was?.indexing ? undefined : sub.cursor;
  const held = { cursor, n: sub.n, projects, spaces: sub.spaces, inbox: sub.inbox, folders: sub.folders, pullPrefs: sub.pullPrefs, ...rest };
  put(pk, indexing ? { ...held, indexing: rows } : { ...held, rows, indexing: undefined }, !indexing);
}

function applyThread(frame: Frame) {
  const open = pendingThread ?? thread.get();
  if (!open || frame.thread !== open.id || frame.watch !== threadRe) return;
  // The session was made again under the same id.
  if (frame.reset) return watch(open.id, null, threadMac);
  if (frame.error) {
    clearPendingThread();
    return thread.set({ id: open.id, status: frame.error === "not_found" ? "missing" : "error", session: open.session, error: frame.error });
  }
  if (open.status !== "ready" || threadN === undefined) return;
  if (frame.n !== threadN + 1) return watch(open.id, open.session, threadMac);
  // Applied before its number is taken, as the list's; past an island's end, nothing till the view gets there.
  // Each item's place, kept across pushes so a streamed token costs a lookup, not a rebuild; made again when the items are another list.
  if (itemsAt !== open.session.items) itemAt = new Map(open.session.items.map((item, at) => [item.id, at]));
  const session = applyThreadFrame(open.session, frame, open.session.before ?? null, open.session.after ?? null, itemAt);
  itemsAt = session.items;
  threadN = frame.n;
  // Its Mockups board, whole, when Rust's board file changed; null once it's gone.
  const board = "board" in frame ? { board: frame.board as Session["board"] } : {};
  const tabs = frame.tabs ? { tabs: frame.tabs as Session["tabs"] } : {};
  const next: Saved = { ...session, ...board, ...tabs, n: frame.n };
  pendingThread = { ...open, session: next };
  if (threadRaf === null) threadRaf = requestAnimationFrame(flushThread);
}

/** The live rows the lists show: not closed (archived, or a delete under way or left unfinished: the Archived dock's), not a note's side chat, not a worker (those sit in their lead's thread). */
export const shown = (row: Row) => !closed(row) && !row.noteChat && !row.worker;
