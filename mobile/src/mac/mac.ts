// Each signed-in computer's lists and the open thread, as the desktop's daemon.ts keeps them: a snapshot, then numbered
// pushes naming what changed by id; a gap asks for a fresh snapshot. The phone holds every paired computer's at once
// [phone-polish D25]; `lists` is the focused one's, what the screens inside a session read.
import { useMemo, useSyncExternalStore } from "react";
import type { Frame } from "../../../app/shared/client";
import { applyListFrame, isHelper, type Project, type Row } from "../../../app/shared/rows";
import { applySpacesFrame, type Folder, type Space, type SpacesHeld } from "../../../app/shared/spaces";
import { closed } from "../../../app/shared/session/actions";
import type { ModelPick, ModelPicks } from "../../../app/shared/session/model";
import { store } from "../../../app/shared/store";
import { applyThreadFrame, mergePage, type Session } from "../../../app/shared/thread";
import Link from "../../modules/link";
import { cached, keep } from "../cache";
import { focus, linkOf, macNow, onClosed } from "../link";
import { onCard } from "../liveActivity";
import { keepRoute } from "../pair/pair";
import { dismissSessionNotifications, forgetPush } from "../push";
import { onTcp } from "../site/site";

/** `usage`: when the accounts the computer keeps last changed, so a reader reads them again [D213]; `picks`: what a new chat starts on, Rust's. */
/** `indexing`: while Rust rebuilds its list, the partial rows it has so far, the sidebar's alone; `rows` stays the last whole list. */
type Lists = { rows: Row[]; indexing?: Row[]; projects: Project[]; spaces: Space[]; inbox?: Space; folders: Folder[]; pullPrefs?: SpacesHeld["pullPrefs"]; ready: boolean; name: string; usage?: number; picks?: ModelPicks };
/** Each computer's lists by its key: `ready` while its stream is signed in; once it ends, what was shown stays, not live. */
export const computers = store<Record<string, Lists>>({});
const EMPTY = { rows: [], projects: [], spaces: [], folders: [], ready: false, mac: "" };
/** The focused computer's lists. `mac`: its key, "" once its stream ended; rows of no computer now connected are inert. */
export const lists = store<{ rows: Row[]; projects: Project[]; spaces: Space[]; folders: Folder[]; ready: boolean; mac: string }>(EMPTY);
const mirror = () => {
  const l = computers.get()[macNow()];
  lists.set(l ? { rows: l.rows, projects: l.projects, spaces: l.spaces, folders: l.folders, ready: l.ready, mac: l.ready ? macNow() : "" } : EMPTY);
};
// The focus moved (or the focused stream ended): the screens read the computer in front now.
onClosed(mirror);
const put = (pk: string, l: Partial<Lists>, save = true) => {
  const was = computers.get()[pk] ?? { rows: [], projects: [], spaces: [], folders: [], ready: false, name: "" };
  const next = { ...was, ...l };
  computers.set({ ...computers.get(), [pk]: next });
  if (save) keep(pk, "lists", { rows: next.rows, projects: next.projects, spaces: next.spaces, inbox: next.inbox, folders: next.folders, pullPrefs: next.pullPrefs, name: next.name, picks: next.picks });
  if (pk === macNow()) mirror();
};

/** The paired computers' lists as last kept on the device, shown not live until each signs in [D98, D108]. */
export function seed(macs: readonly { pk: string; name: string }[]) {
  for (const { pk, name } of macs) {
    const saved = computers.get()[pk] ? null : cached<Omit<Lists, "ready">>(pk, "lists");
    if (saved) put(pk, { ...saved, spaces: saved.spaces ?? [], folders: saved.folders ?? [], name, ready: false }, false);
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
export function useSessions(pc: "all" | string) {
  const all = useSyncExternalStore(computers.subscribe, computers.get);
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
// The open thread's newest rows, kept on the device as each snapshot and push lands, so it opens on them next time.
const TRIM = 200;
type ThreadPlace = { from: number; rows: number; opened: ReadonlySet<string>; flat: boolean; away: boolean; anchor?: { id: string; offset: number } };
const places = new Map<string, ThreadPlace>();
const placeKey = (mac: string, id: string) => `${mac}\n${id}`;

export const threadPlace = (mac: string, id: string) => places.get(placeKey(mac, id));

/** Keep the page under a reader who went back past the cached tail. */
export function rememberThreadPlace(mac: string, session: Session, place?: ThreadPlace) {
  const key = placeKey(mac, session.id);
  if (!place) {
    places.delete(key);
    return;
  }
  places.set(key, place);
  if (session.items.length > TRIM) keep(mac, `thread:${session.id}`, session);
}

thread.subscribe(() => {
  const open = thread.get();
  if (open?.status !== "ready") return;
  const { session } = open;
  const cut = session.items.length - TRIM;
  keep(threadMac, `thread:${open.id}`, cut <= 0 ? session : { ...session, items: session.items.slice(cut), before: session.items[cut]!.n ?? session.before }, 1500);
});

// Each computer's list subscription: the last push's number and the rows and projects held.
type Sub = { n?: number; re: number; rows: Map<string, Row>; projects: Map<string, Project>; spaces: Space[]; inbox?: Space; folders: Folder[]; pullPrefs?: SpacesHeld["pullPrefs"] };
const subs = new Map<string, Sub>();
const subOf = (pk: string) => subs.get(pk) ?? subs.set(pk, { re: 0, rows: new Map(), projects: new Map(), spaces: [], folders: [] }).get(pk)!;

// The open thread's computer, its watch's id, its last push's number, and rAF-batched streaming state.
let threadMac = "";
export const threadMacNow = () => threadMac;
let threadRe = 0;
let threadN: number | undefined;
let olderRe = 0;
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

function send(pk: string, req: object, onReply: (f: Frame) => void): number {
  try {
    return linkOf(pk).request(req, onReply);
  } catch {
    // Not connected: the next sign-in starts over.
    return 0;
  }
}

/** Computer `pk` (named `name`) signed in: its lists, and the open thread if it is on it, start again from fresh snapshots. */
export function start(pk: string, name: string) {
  linkOf(pk).settle();
  put(pk, { name });
  linkOf(pk).onPush((frame) => {
    // A push that can't be applied is asked for again whole, once per push: the list's snapshot, or the thread's.
    try {
      onFrame(pk, frame);
    } catch (error) {
      console.warn("push fault:", error);
      const open = thread.get();
      if (frame.thread !== undefined) open && threadMac === pk && watch(open.id, open.session, pk);
      else subscribe(pk);
    }
  });
  subscribe(pk);
  const open = thread.get();
  if (open && threadMac === pk) watch(open.id, open.session, pk);
  if (side.get() && sideMac === pk) followSide(side.get()!.id, pk);
}

/** Computer `pk`'s stream ended: what is shown stays, marked not live (unless its end is hushed), until its next sign-in. */
export function stop(pk: string) {
  linkOf(pk).onPush(null);
  subOf(pk).n = undefined;
  if (threadMac === pk) [threadN, olderRe] = [undefined, 0];
  if (computers.get()[pk] && linkOf(pk).shownNow() < 0) put(pk, { ready: false });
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
  const req = partial ? { op: "subscribe", partial: true } : { op: "subscribe" };
  const re = send(pk, req, (reply) => {
    if (re !== sub.re) return;
    if (reply.ok === false) {
      if (reply.error === "closed") return;
      // Older daemons refuse `partial` on `subscribe`; fall back immediately to plain `subscribe`.
      if (partial) return subscribe(pk, false);
      setTimeout(() => subOf(pk).re === re && linkOf(pk).streamNow() >= 0 && subscribe(pk, false), 2000);
      return;
    }
    sub.rows = new Map((Array.isArray(reply.rows) ? (reply.rows as Row[]) : []).filter((row) => !isHelper(row)).map((row) => [row.id, row]));
    sub.projects = new Map((Array.isArray(reply.projects) ? (reply.projects as Project[]) : []).map((p) => [p.id, p]));
    const sf = applySpacesFrame(reply, { spaces: [], folders: [] });
    sub.spaces = sf.spaces;
    sub.inbox = sf.inbox;
    sub.folders = sf.folders;
    sub.pullPrefs = sf.pullPrefs;
    sub.n = reply.n;
    // An older daemon sends none: the phone's own kept ones stand.
    if (reply.picks) rustPicks.set(pk, reply.picks as ModelPicks);
    putList(pk, sub, Boolean(reply.indexing), { ready: true, usage: reply.usage as number | undefined, ...(reply.picks ? { picks: reply.picks as ModelPicks } : {}) });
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
  const session = cached<Session>(mac, `thread:${id}`);
  thread.set({ id, status: "loading", session });
  watch(id, threadPlace(mac, id) ? session : null, mac);
}

export function closeThread() {
  clearPendingThread();
  const prevMac = threadMac;
  const hadWatch = threadRe !== 0;
  thread.set(null);
  threadRe = 0;
  threadN = undefined;
  if (hadWatch && prevMac && linkOf(prevMac).streamNow() >= 0) {
    send(prevMac, { op: "thread_unwatch" }, () => {});
  }
}

/** A second thread followed beside the open one, as the desktop's sideSource: a worker's page, its lead's still live. */
export const side = store<{ id: string; session: Session | null } | null>(null);
let [sideMac, sideRe, sideN] = ["", 0, undefined as number | undefined];
export function followSide(id: string | null, mac = macNow()) {
  const was = side.get();
  side.set(id ? { id, session: was?.id === id ? was.session : null } : null);
  if (!id) return void (sideRe && send(sideMac, { op: "thread_unwatch", side: true }, () => {}), (sideRe = 0));
  [sideMac, sideN] = [mac, undefined];
  const re = (sideRe = send(mac, { op: "thread", session: id, side: true }, (reply) => {
    if (re !== sideRe || !reply.ok) return;
    sideN = reply.n;
    side.set({ id, session: reply.session });
  }));
}
function applySide(frame: Frame) {
  const now = side.get();
  if (!now || frame.error) return;
  if (frame.reset || (sideN !== undefined && frame.n !== sideN + 1)) return followSide(now.id, sideMac);
  if (!now.session || sideN === undefined) return;
  sideN = frame.n;
  side.set({ id: now.id, session: applyThreadFrame(now.session, frame, now.session.before ?? null, null) });
}

function watch(id: string, held: Session | null, mac = macNow()) {
  clearPendingThread();
  threadMac = mac;
  threadN = undefined;
  olderRe = 0;
  // Reaching back to the rows it already holds (from the first once its whole history is in), so pages stay.
  const reach = held ? { from: held.before ?? 1, ...(held.after != null && { to: held.after }) } : {};
  const re = send(mac, { op: "thread", session: id, ...reach }, (reply) => {
    if (re !== threadRe || threadMac !== mac || thread.get()?.id !== id) return;
    // The stream ended first: the thread waits for its computer, and the next sign-in asks again (`start`).
    if (reply.error === "closed") return;
    if (!reply.ok) return thread.set({ id, status: reply.error === "not_found" ? "missing" : "error", session: held ?? thread.get()!.session, error: reply.error });
    threadN = reply.n;
    thread.set({ id, status: "ready", session: reply.session });
  });
  threadRe = re;
}

/** The page before the first row held; false when there is none or one is on its way. */
export function older(): boolean {
  flushThread();
  const open = thread.get();
  if (open?.status !== "ready" || open.session.before == null || olderRe) return false;
  olderRe = page({ op: "thread_older", before: open.session.before }, () => (olderRe = 0), () => olderRe);
  return olderRe !== 0;
}

/** Find going to row `n`, not held: the turns around it, an island; the rows under it come as the view gets there [D503]. */
export function jump(n: number, done: (ok: boolean) => void) {
  flushThread();
  // An older page on its way would start from rows no longer held.
  olderRe = newerRe = 0;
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
  const re: number = send(mac, { session: id, ...req }, (reply) => {
    if (re !== mine()) return;
    flushThread();
    const now = thread.get();
    const ok = reply.ok === true && threadRe === watching && threadMac === mac && now?.id === id && now.status === "ready";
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
  if (frame.thread !== undefined) return sideRe && pk === sideMac && frame.watch === sideRe ? applySide(frame) : pk === threadMac && applyThread(frame);
  const sub = subOf(pk);
  if (frame.re !== undefined || typeof frame.n !== "number" || sub.n === undefined) return;
  if (frame.n !== sub.n + 1) return subscribe(pk);
  // Applied before its number is taken: one that throws leaves the number where it was, so it is asked for again.
  applyListFrame(frame, sub.rows, sub.projects);
  const sf = applySpacesFrame(frame, { spaces: sub.spaces, inbox: sub.inbox, folders: sub.folders, pullPrefs: sub.pullPrefs });
  sub.spaces = sf.spaces;
  sub.inbox = sf.inbox;
  sub.folders = sf.folders;
  sub.pullPrefs = sf.pullPrefs;
  sub.n = frame.n;
  if (frame.picks) rustPicks.set(pk, frame.picks as ModelPicks);
  putList(pk, sub, Boolean(frame.indexing), { ready: true, usage: frame.usage, ...(frame.picks ? { picks: frame.picks as ModelPicks } : {}) });
}

/**
 * A list as Rust holds it now, as the desktop's putList: while it's indexing, the partial rows go to `indexing` for the
 * sidebar only, and nothing is kept on the device, so the last whole list stays what the rest reads and what opens next.
 */
function putList(pk: string, sub: Sub, indexing: boolean, rest: Partial<Lists>) {
  const rows = [...sub.rows.values()];
  const held = { projects: [...sub.projects.values()], spaces: sub.spaces, inbox: sub.inbox, folders: sub.folders, pullPrefs: sub.pullPrefs, ...rest };
  put(pk, indexing ? { ...held, indexing: rows } : { ...held, rows, indexing: undefined }, !indexing);
}

function applyThread(frame: Frame) {
  const open = pendingThread ?? thread.get();
  if (!open || frame.watch !== threadRe) return;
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
  const mockups = frame.mockups ? { mockups: frame.mockups as Session["mockups"] } : {};
  const tabs = frame.tabs ? { tabs: frame.tabs as Session["tabs"] } : {};
  pendingThread = { ...open, session: { ...session, ...mockups, ...tabs } };
  if (threadRaf === null) threadRaf = requestAnimationFrame(flushThread);
}

/** The live rows the lists show: not closed (archived, or a delete under way or left unfinished: the Archived dock's), not a note's side chat, not a worker (those sit in their lead's thread). */
export const shown = (row: Row) => !closed(row) && !row.noteChat && !row.worker;
