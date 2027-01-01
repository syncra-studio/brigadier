import { useEffect, useSyncExternalStore } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemonStatus, useRow } from "../daemon";
import { newId } from "../session/store";
import { CHAT, groupOf, HOME, isFolded, pageOf, TAB_KINDS, type Tab, type TabKind, type Tabs } from "./tab-kinds";
import { clearPane, closeEach, frontOwner, holderOf, isMoved, placeIn, shownOf, stripOf } from "./tab-strip";

export * from "./tab-kinds";
export * from "./tab-strip";

/*
 * The open chat's or session's tabs [D360, D361]. Rust owns them (crates/cli/src/tabs.rs); this shows each change at
 * once and reconciles with what Rust answers [D30]. Changes go one at a time per owner. A reply lost with the link
 * proves nothing either way, so the state read on reconnect decides, and a change still out is sent again: Rust
 * ignores one it already has [D71]. `reopen` is the one that can't go twice, so a lost one is left to that read.
 */

type Action = { args: string[]; change: (now: Tabs) => Tabs; once?: boolean; out?: boolean; run?: () => void; after?: () => void };
type Slot = { rev: number | null; rust: Tabs; pending: Action[]; shown: Tabs };

const NONE: Tabs = { tabs: [], active: CHAT, groups: {} };
const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();
/** Home's tabs are its draft's, each project's or Chats', as the old app's draft:<project> [D706]. */
let homeKey = HOME;
let homeAt: string | null = null;
export const own = (owner: string) => (owner === HOME ? homeKey : owner);
export const notify = (): void => listeners.forEach((listener) => listener());
export function setHomeTabs(project: string | null): void {
  homeAt = project;
  homeKey = project ? `${HOME}:${project}` : HOME;
  for (const listener of listeners) listener();
}
/** The project Home's tabs are its draft's, or null for Chats'. */
const homeProject = (): string | null => homeAt;
export const useTabsProject = (): string | null => useSyncExternalStore(subscribe, homeProject);
const opened = new Set<string>();
/** Tabs the user opened that the trail (history.ts) hasn't recorded yet: Back past that step closes them. */
export const userOpened = new Set<string>();
const opens = (id: string) => (opened.add(id), userOpened.add(id));

function slotOf(owner: string): Slot {
  let slot = slots.get(owner);
  if (!slot) slots.set(owner, (slot = { rev: null, rust: NONE, pending: [], shown: NONE }));
  return slot;
}

/**
 * As Rust's `regroup` after every change, so one shows as Rust will answer it: each group in one piece, none for an
 * agent with no tab here, and the front tab's group unfolded. A new group's colour is Rust's pick: its chip comes with
 * Rust's answer.
 */
function regroup(now: Tabs): Tabs {
  const key = (tab: Tab) => tab.driver ?? tab.id;
  const firsts = now.tabs.map(key);
  const tabs = now.tabs.toSorted((a, b) => firsts.indexOf(key(a)) - firsts.indexOf(key(b)));
  const groups = Object.fromEntries(Object.entries(now.groups).filter(([driver]) => tabs.some((tab) => tab.driver === driver)));
  const front = tabs.find((tab) => tab.id === now.active)?.driver;
  const unfold = Boolean(front && groups[front]?.folded);
  if (front && unfold) groups[front] = { ...groups[front]!, folded: false };
  // The same state as it came, when nothing changed: the bar redraws only on a change.
  if (!unfold && tabs.every((tab, at) => tab === now.tabs[at]) && Object.keys(groups).length === Object.keys(now.groups).length) return now;
  return { ...now, tabs, groups };
}

function draw(slot: Slot): void {
  slot.shown = regroup(slot.pending.reduce((now, action) => action.change(now), slot.rust));
  for (const listener of listeners) listener();
}

// Only a newer word counts: an answer overtaken by a later one never takes the view back. `mine`: the answer to this
// window's own change, whose line it scrolled to already.
function land(slot: Slot, reply: Record<string, any>, mine = false): void {
  if (slot.rev === null || reply.rev > slot.rev) {
    slot.rev = reply.rev;
    // Only kinds this build draws: a daemon from another build may still keep a kind this one dropped (worker tabs).
    const tabs = (reply.tabs as Tab[]).filter((tab) => tab.kind in TAB_KINDS);
    slot.rust = { tabs, active: tabs.some((tab) => tab.id === reply.active) ? reply.active : CHAT, groups: reply.groups ?? {}, closed: reply.closed };
    // A file Rust brought to the front at a line (an agent's `brigadier show path:line`) scrolls there, again too.
    if (!mine && reply.reveal && reply.reveal === slot.rust.active) reveals.set(reply.reveal, revealOf(reply.reveal) + 1);
  }
  draw(slot);
}

function read(owner: string): void {
  ask({ op: "run", args: ["tabs", owner] }, (reply) => {
    if (reply.ok) land(slotOf(owner), reply);
  });
}
/** Rust's tabs of session `key` changed (its thread's watch saw tabs.json written): read them now. */
export const syncTabs = (key: string): void => read(key);

function pump(owner: string): void {
  const slot = slotOf(owner);
  const action = slot.pending[0];
  if (!action || action.out) return;
  if (action.run) {
    slot.pending.shift();
    action.run();
    draw(slot);
    return pump(owner);
  }
  action.out = true;
  ask({ op: "run", args: ["tabs", owner, ...action.args] }, (reply) => {
    if (slot.pending[0] !== action) return;
    if (reply.error === "disconnected") {
      action.out = false;
      if (action.once) {
        slot.pending.shift();
        draw(slot);
      }
      return;
    }
    slot.pending.shift();
    if (reply.ok) land(slot, reply, true);
    else {
      draw(slot);
      // A chat deleted meanwhile has no tabs left to change.
      if (slots.get(owner) === slot && reply.error !== `no session "${owner}"`) (showToast(String(reply.error), { tone: "error" }), read(owner));
    }
    action.after?.();
    if (slots.get(owner) === slot) pump(owner);
  });
}

const act = (owner: string, action: Action): void => push(own(owner), action);
function push(key: string, action: Action): void {
  const slot = slotOf(key);
  slot.pending.push(action);
  draw(slot);
  pump(key);
}

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const NOOP_SUB = () => () => {};
const NO_TABS = () => NONE;

export function useTabs(owner: string): Tabs {
  return useSyncExternalStore(owner ? subscribe : NOOP_SUB, owner ? () => shownOf(owner) : NO_TABS);
}

/** `owner`'s tabs as Rust has them: the one in front may stand in a pane of a split (tab-strip.ts's `shownOf`). */
export const rawOf = (owner: string): Tabs => slots.get(own(owner))?.shown ?? NONE;

/** True once Rust has answered for `owner`, or its tabs came from Home's. */
export function useTabsRead(owner: string): boolean {
  return useSyncExternalStore(subscribe, () => (slots.get(own(owner))?.rev ?? null) !== null);
}

/** Asks Rust on opening, on every reconnect and when the session's folder changed (an agent's `brigadier show` opens
 *  a tab there), and sends again what the link took. */
export function useTabsFromRust(owner: string): void {
  const { daemon } = useDaemonStatus();
  const touched = useRow(owner)?.touched;
  const key = useSyncExternalStore(subscribe, () => own(owner));
  useEffect(() => {
    if (!daemon) return;
    read(key);
    for (const each of slots.keys()) pump(each);
  }, [key, daemon, touched]);
  // Another window on the same Home may have changed them: Rust's again as this one comes to the front.
  useEffect(() => {
    if (!daemon) return;
    const again = () => read(key);
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [key, daemon]);
}

export const tabsOf = (owner: string): Tabs => slotOf(own(owner)).shown;
/** The tabs of `key` (a session's id, or a draft's key, never Home's alias) once Rust has answered; null before. */
export const readTabsOf = (key: string): Tabs | null => {
  const slot = slots.get(key);
  return slot && slot.rev !== null ? slot.shown : null;
};

/** `owner`'s tabs, asked of Rust first if nothing has yet: an agent's browser call on a session not on screen. */
export function tabsRead(owner: string, fresh = false): Promise<Tabs> {
  const slot = slotOf(own(owner));
  if (!fresh && slot.rev !== null) return Promise.resolve(slot.shown);
  return new Promise((resolve) => ask({ op: "run", args: ["tabs", own(owner)] }, (reply) => {
    if (reply.ok) land(slot, reply);
    resolve(slot.shown);
  }));
}

/** Draft `key`'s tabs, by its own key, once Rust has them and every change to them. */
export function tabsSettled(key: string): Promise<Tabs> {
  const slot = slotOf(key);
  if (slot.rev === null) read(key);
  return new Promise((resolve) => {
    const look = () => slot.rev !== null && slot.pending.length === 0 && (listeners.delete(look), resolve(slot.shown));
    listeners.add(look);
    look();
  });
}

/** Settled draft `from`'s tabs `ids` are draft `to`'s, at its end, by the drafts' own keys. Never in neither, so a page stays live. */
export function takeTabs(from: string, to: string, ids: readonly string[]): void {
  const left = slotOf(from);
  const taken = left.shown.tabs.filter((tab) => ids.includes(tab.id));
  if (taken.length === 0) return;
  const change = (now: Tabs) => ({ ...now, tabs: [...now.tabs, ...taken.filter((tab) => !has(now, tab.id))] });
  push(to, { args: ["take", from, ...ids], change, after: () => rereadTabs(from) });
  const tabs = left.rust.tabs.filter((tab) => !ids.includes(tab.id));
  left.rust = { ...left.rust, tabs, active: tabs.some((tab) => tab.id === left.rust.active) ? left.rust.active : CHAT };
  draw(left);
}
/** Chat first, then the rest, as the strip has them. */
export const tabOrder = ({ tabs }: Tabs): string[] => [CHAT, ...tabs.map((tab) => tab.id)];

/** True once, for a tab just opened: it grows into its slot; one already open at a switch doesn't. */
export const justOpened = (id: string): boolean => opened.delete(id);

const has = (now: Tabs, id: string) => id === CHAT || now.tabs.some((tab) => tab.id === id);

/** Kinds a session has one of, as Rust's `ONE` [D478, D1114]. */
const ONE: readonly TabKind[] = ["review", "background", "actions", "workers", "subagents", "mockup", "files", "device"];

// An attachment is one tab by its id, whichever name it was opened by, as Rust has it.
const keyOf = (kind: TabKind, target?: string) => (kind === "attachment" ? target?.split("/")[0] : target);
const TEAM: readonly TabKind[] = ["workers", "subagents"];
const sameKind = (a: TabKind, b: TabKind) => a === b || (TEAM.includes(a) && TEAM.includes(b));
export const isSame = (tab: Tab, kind: TabKind, target?: string) => sameKind(tab.kind, kind) && (ONE.includes(kind) || (kind === "mockups" && target === undefined && tab.target === undefined) || (target !== undefined && keyOf(kind, tab.target) === keyOf(kind, target)));

/** Where a tab the user opens goes, as Rust's: beside the one in front, past the rest of its group, so it never splits one [D793]; one `behind` past those it opened too, so links keep their order. */
function beside(now: { tabs: readonly Tab[]; active: string }, behind = false): number {
  let at = now.tabs.findIndex((tab) => tab.id === now.active) + 1;
  const key = groupOf(now.tabs[at - 1]);
  while ((key && groupOf(now.tabs[at]) === key) || (behind && now.tabs[at]?.opener === now.active)) at += 1;
  return at;
}

/** Returns the new tab's id, or `id` where Forward opens that one again. `behind` keeps the front tab. */
export function openTab(owner: string, kind: TabKind, target?: string, id = `t-${newId()}`, behind = false): string {
  if (!tabsOf(owner).tabs.some((tab) => isSame(tab, kind, target))) opens(id);
  const made = Date.now();
  act(owner, {
    args: ["open", id, kind, ...(target === undefined ? [] : [target]), ...(behind ? ["--behind"] : [])],
    change: (now) => {
      const same = now.tabs.find((tab) => isSame(tab, kind, target));
      if (same) return { ...now, tabs: now.tabs.map((tab) => (tab === same ? { ...tab, kind, target } : tab)), active: behind ? now.active : same.id };
      if (has(now, id)) return behind ? now : { ...now, active: id };
      return { ...now, tabs: now.tabs.toSpliced(beside(now, behind), 0, { id, kind, opener: now.active, ...(target === undefined ? {} : { target }), ...(kind === "terminal" ? { made } : {}) }), active: behind ? now.active : id };
    },
  });
  return id;
}

/** A New tab becomes what was picked on it, in place, as Rust does, so the bar doesn't swap tabs: only a New tab (or a note's, for
 *  another note picked in its list, or a new schedule's, for the one it made, or a file's, for the one before it); one
 *  already open comes to the front instead; a browser with the page typed in it, or back to a New tab. */
export function replaceTab(owner: string, id: string, kind: TabKind, target?: string): void {
  const made = kind === "terminal" ? Date.now() : undefined;
  act(owner, {
    args: ["replace", id, kind, ...(target === undefined ? [] : [target])],
    change: (now) => {
      const same = now.tabs.find((tab) => isSame(tab, kind, kind === "browser" ? undefined : target));
      if (same) return { ...now, active: same.id };
      return now.tabs.some((tab) => tab.id === id && (tab.kind === "new" || (tab.kind === "browser" && kind === "new") || (tab.kind === kind && ["note", "file", "run"].includes(kind)))) ? { ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, kind, target, line: undefined, made } : tab)), active: id } : now;
    },
  });
}

const reveals = new Map<string, number>();
/** How many times a file tab was asked to show its line: the viewer scrolls to it again on each. */
export const revealOf = (id: string): number => reveals.get(id) ?? 0;

/** Opens a checkout file as the old app did: one already open comes to the front, a preview takes the preview's place. */
export function openFile(owner: string, path: string, { line, preview, id = `t-${newId()}` }: { line?: number; preview: boolean; id?: string }): void {
  const isOpen = (tab: Tab) => tab.kind === "file" && tab.target === path;
  const { tabs } = tabsOf(owner);
  if (!tabs.some(isOpen) && !(preview && tabs.some((tab) => tab.preview))) opens(id);
  act(owner, {
    args: ["file", id, path, line === undefined ? "-" : String(line), preview ? "preview" : "keep"],
    change: (now) => {
      const open = now.tabs.find(isOpen);
      if (open) return { ...now, tabs: now.tabs.map((tab) => (tab === open ? { ...tab, preview: Boolean(tab.preview) && preview, line: line ?? tab.line } : tab)), active: open.id };
      const file: Tab = { id, kind: "file", opener: now.active, target: path, ...(line === undefined ? {} : { line }), preview };
      const at = preview ? now.tabs.findIndex((tab) => tab.preview) : -1;
      // The preview keeps its id, so the bar doesn't grow a tab and shrink back [D419, D424].
      const { id: kept, opener } = now.tabs[at] ?? file;
      if (at >= 0) return { ...now, tabs: now.tabs.with(at, { ...file, id: kept, opener }), active: kept };
      return { ...now, tabs: now.tabs.toSpliced(beside(now), 0, file), active: id };
    },
  });
  if (line !== undefined) {
    const at = tabsOf(owner).active;
    reveals.set(at, revealOf(at) + 1);
  }
}

/** A preview file tab stays open for good. */
export function keepTab(owner: string, id: string): void {
  act(owner, { args: ["keep", id], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, preview: false } : tab)) }) });
}

/** A Review tab's scope, kept in its record so it comes back after a restart [D1187]. */
export function setTabScope(owner: string, id: string, scope: string): void {
  act(owner, { args: ["scope", id, scope], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, scope } : tab)) }) });
}

/** A browser tab follows its page, so it opens there again after a restart; Rust keeps its title for the `@` menu. */
export function setTabUrl(owner: string, id: string, url: string, title?: string): void {
  act(owner, { args: ["url", id, url, ...(title ? [title] : [])], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id && tab.kind === "browser" ? { ...tab, target: url } : tab)) }) });
}

/** A browser or New tab's profile, which its page opens on from then on (crates/cli/src/tabs.rs's `profile`) [D515].
 *  An address already open got no tab `id`: the one that has it keeps its own. */
export function setTabProfile(owner: string, id: string, profile: string): void {
  if (!has(tabsOf(owner), id)) return;
  act(owner, { args: ["profile", id, profile], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id && (tab.kind === "browser" || tab.kind === "new") ? { ...tab, profile } : tab)) }) });
}

/** Every open tab of every chat and session the app has read, with where it is. */
export const allTabs = (): { owner: string; tab: Tab }[] => [...slots].flatMap(([owner, slot]) => slot.shown.tabs.map((tab) => ({ owner, tab })));

/**
 * An agent's browser tab `id`: opened at the end of its group, else of the strip, with the front left as it is; or one
 * it goes on in, or is given, moved to its group's end, so a driver's tabs stay one group, as Rust does [D894 D909].
 */
export function driveTab(owner: string, id: string, url: string, driver: string): void {
  act(owner, {
    args: ["drive", id, url, driver],
    change: (now) => {
      const at = now.tabs.findIndex((tab) => tab.id === id);
      const was = now.tabs[at];
      if (was && (was.kind !== "browser" || was.driver === driver)) return now;
      if (!was && id === CHAT) return now;
      // Dropped inside or beside its group, it stays where it was let go, as Chrome's.
      if (was && [now.tabs[at - 1], now.tabs[at + 1]].some((tab) => tab?.driver === driver)) return { ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, driver, given: tab.given || !tab.driver } : tab)) };
      const rest = was ? now.tabs.toSpliced(at, 1) : now.tabs;
      const last = rest.findLastIndex((tab) => tab.driver === driver);
      const made: Tab = was ? { ...was, driver, given: was.given || !was.driver } : { id, kind: "browser", opener: now.active, target: url, driver };
      return { ...now, tabs: rest.toSpliced(last < 0 ? (was ? at : rest.length) : last + 1, 0, made) };
    },
  });
}

/** Browser tab `id` is the user's again: no agent works it (tabs.rs's `user`) [D775]. */
export function userTab(owner: string, id: string): void {
  act(owner, { args: ["user", id], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id && tab.kind === "browser" ? { ...tab, driver: undefined } : tab)) }) });
}

/** Every tab `driver` works is the user's again, open where it is: its group goes (tabs.rs's `ungroup`) [D901]. */
export function ungroupTabs(owner: string, driver: string): void {
  act(owner, { args: ["ungroup", driver], change: (now) => ({ ...now, tabs: now.tabs.map((tab) => (groupOf(tab) === driver ? { ...tab, driver: undefined } : tab)) }) });
}

/**
 * Folds `driver`'s group to its chip, or unfolds it, as a browser's chip click does: the tab in front, if folded away,
 * gives the front to the next one not folded, right first, then left (tabs/group.rs's `fold`).
 */
export function foldGroup(owner: string, driver: string, folded: boolean): void {
  act(frontOwner(owner), {
    args: ["fold", driver, folded ? "yes" : "no"],
    change: (now) => {
      const group = now.groups[driver];
      if (!group) return now;
      const next = { ...now, groups: { ...now.groups, [driver]: { ...group, folded } } };
      const at = now.tabs.findIndex((tab) => tab.id === now.active);
      if (at < 0 || !isFolded(next, now.tabs[at])) return next;
      const open = [...now.tabs.slice(at), ...now.tabs.slice(0, at).toReversed()].find((tab) => !isFolded(next, tab));
      return { ...next, active: open?.id ?? CHAT };
    },
  });
}

/** Whether any chat's or session's tabs have `id`: Home's move to the session its first message makes. */
export const tabOpenAnywhere = (id: string): boolean => tabAnywhere(id) !== null;

/** Tab `id` and the session or Home it's in, wherever it is open. */
export function tabAnywhere(id: string): { owner: string; tab: Tab } | null {
  for (const [owner, slot] of slots) {
    const tab = slot.shown.tabs.find((each) => each.id === id);
    if (tab) return { owner, tab };
  }
  return null;
}

/** Tab `id` of `owner`'s strip comes to the front; a run's own tab, its chat. */
export function selectTab(owner: string, id: string): void {
  const run = pageOf(owner) && shownOf(owner).tabs.find((tab) => tab.id === id && tab.kind === "run");
  if (run && run.target && shownOf(run.target).active !== CHAT) selectTab(run.target, CHAT);
  act(holderOf(owner, id), { args: ["select", id], change: (now) => (has(now, id) ? { ...now, active: id } : now) });
}

/** `now` with only `tabs`: `at`, the time it's done, is its last close's if any went. */
const cut = (now: Tabs, tabs: Tab[], at: number): Tabs => ({ ...now, tabs, closed: tabs.length < now.tabs.length ? at : now.closed });

export function closeTab(owner: string, id: string): void {
  const [time, its] = [Date.now(), holderOf(owner, id)];
  clearPane(its, id);
  act(its, {
    args: ["close", id],
    change: (now) => {
      const at = now.tabs.findIndex((tab) => tab.id === id);
      if (at < 0) return now;
      const gone = now.tabs[at]!;
      const tabs = now.tabs.toSpliced(at, 1);
      if (now.active !== id) return cut(now, tabs, time);
      return { ...cut(now, tabs, time), active: has({ ...now, tabs }, gone.opener) ? gone.opener : ((tabs[at] ?? tabs[at - 1])?.id ?? CHAT) };
    },
  });
}

/** `closeOthers` among `owner`'s own tabs. */
export function keepOnly(owner: string, id: string): void {
  if (closeEach(owner, id, (tabs) => tabs.filter((tab) => tab.id !== id))) return;
  const time = Date.now();
  act(owner, { args: ["close-others", id], change: (now) => (has(now, id) ? { ...cut(now, now.tabs.filter((tab) => tab.id === id), time), active: id } : now) });
}

/** `closeRight` among `owner`'s own tabs. */
export function cutAfter(owner: string, id: string): void {
  if (closeEach(owner, id, (tabs) => tabs.slice(tabs.findIndex((tab) => tab.id === id) + 1))) return;
  const time = Date.now();
  act(owner, {
    args: ["close-right", id],
    change: (now) => {
      if (!has(now, id)) return now;
      const tabs = now.tabs.slice(0, now.tabs.findIndex((tab) => tab.id === id) + 1);
      return { ...cut(now, tabs, time), active: has({ ...now, tabs }, now.active) ? now.active : id };
    },
  });
}

export function moveTab(owner: string, id: string, place: number): void {
  const at = holderOf(owner, id);
  const to = placeIn(owner, at, (tab) => tab.id === id, place);
  act(at, {
    args: ["move", id, String(to)],
    change: (now) => {
      const at = now.tabs.findIndex((tab) => tab.id === id);
      return at < 0 ? now : { ...now, tabs: now.tabs.toSpliced(at, 1).toSpliced(to, 0, now.tabs[at]!) };
    },
  });
}

/** `driver`'s whole group to `to` among the other tabs, as its chip dragged; inside another group, past it (tabs/group.rs). */
export function moveGroup(owner: string, driver: string, place: number): void {
  const at = frontOwner(owner);
  const to = placeIn(owner, at, (tab) => groupOf(tab) === driver, place);
  act(at, {
    args: ["move-group", driver, String(to)],
    change: (now) => {
      const rest = now.tabs.filter((tab) => groupOf(tab) !== driver);
      return { ...now, tabs: rest.toSpliced(to, 0, ...now.tabs.filter((tab) => groupOf(tab) === driver)) };
    },
  });
}

/** Which tab comes back is Rust's to know, so it shows when Rust answers: with a run in front, the last closed of the page's and its chat's. */
export function reopenTab(owner: string): void {
  const front = frontOwner(owner);
  act((shownOf(owner).closed ?? 0) > (shownOf(front).closed ?? 0) ? owner : front, { args: ["reopen"], change: (now) => now, once: true });
}

/** ⌃Tab and its reverse pass over tabs folded away, as a browser's do. */
export function stepTab(owner: string, step: 1 | -1): void {
  const now = stripOf(owner);
  const order = tabOrder(now).filter((id) => id === now.active || isMoved(owner, id) || !isFolded(now, now.tabs.find((tab) => tab.id === id)));
  selectTab(owner, order[(order.indexOf(now.active) + step + order.length) % order.length]!);
}

/**
 * Home's tabs show on the session at once; `start --carry-tabs` moves what Rust has, so `start` waits its turn behind
 * Home's changes still out. The session's rev 0 yields to Rust's first answer after.
 */
export function carryHome(to: string, start: () => void): void {
  const home = slotOf(homeKey);
  slots.set(to, { rev: 0, rust: home.shown, pending: [], shown: home.shown });
  act(HOME, {
    args: [],
    change: () => NONE,
    run: () => {
      home.rust = NONE;
      start();
    },
  });
}

/** A session Rust gave back is gone, its tabs with it: they're Home's again, read there [D30]. */
export const dropTabs = (owner: string): void => void (slots.delete(owner), notify());
export const pruneTabs = (live: ReadonlySet<string>): void => {
  // One just started, with Home's tabs, isn't listed yet.
  const gone = (key: string) => !key.startsWith("@") && !live.has(key) && !(slots.get(key)?.rev === 0 && slots.get(key)!.shown.tabs.length > 0);
  const pruned = [...slots].filter(([key]) => gone(key) && slots.delete(key));
  notify();
  void import("../browser/pages").then(({ closeGonePages }) => closeGonePages(pruned.flatMap(([, slot]) => slot.shown.tabs)));
};
export function rereadTabs(key: string): void { slotOf(key).rev = null; read(key); }

/** A file that isn't an image opens in a tab, never the default app: `label` names it there [D2104]. */
export const openAttachment = (owner: string, id: string, label: string) => openTab(owner, "attachment", `${id}/${label.replaceAll("/", " ")}`);
