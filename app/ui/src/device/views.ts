import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { Listed } from "../../../shared/device";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemonStatus } from "../daemon";
import { HOME, openTab, own, pageOf, replaceTab, syncTabs, tabsOf, tabsRead } from "../shell/tab-store";

/*
 * Where device views live, per session: the Simulators tab's devices and the one in front, each picture in picture's corner and width, and each detached window's bounds. Rust keeps each session's
 * layout (crates/cli/src/sim/views.rs) and broadcasts every change; changes show here at once.
 * A device is in one place per session: the Simulators tab (`panel`), a PiP, or a detached window.
 */

export type Corner = "tl" | "tr" | "bl" | "br";
export type Pip = { device: string; corner: Corner; width: number; x?: number; y?: number };
export type Bounds = { x: number; y: number; w: number; h: number };
export type DeviceWindow = Bounds & { device: string };
export type Where = "panel" | "pip" | "window";
/** Rust's word on which devices have their one live view in another chat, and where. */
export type Away = Record<string, { chat: string; in: Where }>;
export type Views = { tabs: string[]; active: string | null; pips: Pip[]; windows: DeviceWindow[]; away: Away };

const PIP_WIDTH = 180;
const EMPTY: Views = { tabs: [], active: null, pips: [], windows: [], away: {} };

type Slot = { rev: number; views: Views; loaded: boolean };
const bySession = new Map<string, Slot>();
const UNREAD: Slot = { rev: -1, views: EMPTY, loaded: false };
const slotOf = (id: string): Slot => bySession.get(id) ?? UNREAD;

// The session last used (chat id or `@home` draft key); detached windows read `?session=`.
let session = new URLSearchParams(location.search).get("session") ?? "";
let main = false;
// Every session on the main window's screen, more than one in a split.
let shows: readonly string[] = [];
// Those of them whose Simulators tab is in sight.
const sees = new Set<string>();

const askFor = (at: string) =>
  ask({ op: "sim_views", session: at, ...(main && { shows, sees: [...sees], home: true, visible: document.visibilityState === "visible" }) }, (reply) => land(reply, false, true));
/** Asks for the layout of every session on screen, the one last used last. */
const askAll = () => [...shows.filter((each) => each !== session), session].forEach(askFor);

const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

// Devices returned to a session's Simulators tab bring it to the front when that session shows.
const returns = new Map<string, Set<string>>();
function revealReturned(owner: string, device: string) {
  const devices = returns.get(owner) ?? new Set<string>();
  devices.add(device);
  returns.set(owner, devices);
}

// Count of agent `sim show`s per device so cards refresh device state immediately.
const shownTimes = new Map<string, number>();

// Every active session's detached windows, by session id (kept open by the main window).
let every: Record<string, { rev: number; windows: DeviceWindow[] }> | undefined;
const everyListeners = new Set<() => void>();
function heardWindows(reply: Record<string, any>) {
  if (!main) return;
  const was = every;
  if (reply.every && typeof reply.every === "object") every = reply.every;
  const owner = reply.session;
  const at = typeof owner === "string" ? every?.[owner] : undefined;
  if (every && typeof owner === "string" && typeof reply.rev === "number" && Array.isArray(reply.windows) && !(at && at.rev >= reply.rev)) {
    every = { ...every, [owner]: { rev: reply.rev, windows: reply.windows } };
  }
  if (every !== was) for (const listener of everyListeners) listener();
}

/** Every active session's detached device windows, by session id. */
export const useEveryWindow = () =>
  useSyncExternalStore((listener) => (everyListeners.add(listener), () => void everyListeners.delete(listener)), () => every);

/** A device window moved (`bounds`, `moved` if by the user) or closed, kept in its own session's layout (`owner`). */
export function windowHeard(device: string, owner: string, bounds?: Bounds & { moved?: boolean }) {
  if (!every) return;
  if (!bounds && every[owner]) {
    every = { ...every, [owner]: { ...every[owner], windows: every[owner].windows.filter((each) => each.device !== device) } };
    revealReturned(owner, device);
    for (const listener of everyListeners) listener();
  }
  ask({ op: "sim_views", session: owner, window: device, ...(bounds && { bounds }) }, (reply) => {
    if (reply.ok) return;
    if (reply.error) showToast(String(reply.error), { tone: "error" });
    askFor(owner);
  });
}

function land(reply: Record<string, any>, opensPanel = false, again = false) {
  heardWindows(reply);
  if (opensPanel && reply.show?.in === "window" && typeof reply.show.device === "string") window.brigadier?.focusDeviceWindow(reply.show.device);
  // The tab an agent opened for it is known first, or the live card would take the device out as a PiP.
  if (opensPanel && reply.show?.in === "panel" && reply.show.chat) return void tabsRead(reply.show.chat, true).then(() => land(reply));
  if (opensPanel && reply.show?.in === "closed" && reply.show.chat) syncTabs(reply.show.chat);
  const owner = typeof reply.session === "string" ? reply.session : session;
  const cur = slotOf(owner);
  if (typeof reply.rev !== "number" || reply.rev < cur.rev || (reply.rev === cur.rev && !again)) return;
  const next: Views = {
    tabs: reply.tabs ?? [],
    active: reply.active ?? null,
    pips: reply.pips ?? [],
    windows: reply.windows ?? [],
    away: reply.away ?? {},
  };
  const out = (views: Views) => [...views.windows, ...views.pips].some((each) => each.device === reply.active);
  if (opensPanel && !reply.show && reply.active && out(cur.views) && !out(next)) revealReturned(owner, reply.active);
  if (shows.includes(owner)) {
    const returned = returns.get(owner);
    returns.delete(owner);
    if (returned && next.tabs.some((device) => returned.has(device))) openTab(owner, "device");
  }
  bySession.set(owner, { rev: reply.rev, views: next, loaded: true });
  if (typeof reply.show?.device === "string") {
    shownTimes.set(reply.show.device, (shownTimes.get(reply.show.device) ?? 0) + 1);
  }
  notify();
}

const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** A session's device views now, outside React: what the focus tells its agent. */
export const viewsOf = (owner: string): Views => slotOf(own(owner)).views;

/** `owner`'s device views, or those of the session last used. */
export function useViews(owner?: string): { views: Views; loaded: boolean; session: string } {
  const at = useSyncExternalStore(subscribe, () => (owner === undefined ? session : own(owner)));
  const { views, loaded } = useSyncExternalStore(subscribe, () => slotOf(at));
  return { views, loaded, session: at };
}

/** How many times an agent has shown `device` here: a card's cue to read it again. */
export const useShownTimes = (device: string | undefined) => useSyncExternalStore(subscribe, () => shownTimes.get(device ?? "") ?? 0);

/** Reads views on connect and listens for Rust's layout pushes and who works on each device. */
export function useViewsFromRust(opensPanel = false): void {
  const { daemon } = useDaemonStatus();
  useEffect(() => {
    const heard = (frame: Record<string, any>) => {
      if (frame.sim === "views") land(frame, opensPanel);
      else if (frame.sim === "looking" && typeof frame.device === "string") setLooking(String(frame.session), frame.device, frame.looking);
    };
    simHandlers.add(heard);
    return () => void simHandlers.delete(heard);
  }, [opensPanel]);
  useEffect(() => {
    main ||= opensPanel;
    if (daemon) askAll();
  }, [daemon, opensPanel]);
  useEffect(() => {
    if (!opensPanel || !daemon) return;
    document.addEventListener("visibilitychange", askAll);
    return () => document.removeEventListener("visibilitychange", askAll);
  }, [daemon, opensPanel]);
}

type ListedDevices = Listed[] | { error: string };
let lastList: ListedDevices | undefined;

/** Reads all real simulators and emulators on this machine (shared pool); with `session`, Rust's word on what it only looks on. */
export function useDeviceList(session?: string): [ListedDevices | undefined, () => void] {
  const [listed, setListed] = useState(lastList);
  const list = useCallback(
    () =>
      ask({ op: "sim_devices", ...(session && { session }) }, (reply) => {
        const current: ListedDevices = reply.ok ? reply.devices : { error: String(reply.error) };
        setListed(current);
        if (reply.ok) {
          lastList = current;
          heard(reply.devices, session);
        }
      }),
    [session],
  );
  return [listed, list];
}

/** Switches the main window to `next` session's device layout. */
export function setViewsSession(next: string) {
  if (next === session) return;
  session = next;
  notify();
  askFor(next);
}

/** Keeps the session last used, `owner`, and `all` those on screen synced with Rust's per-session device views. */
export function useSessionDevices(owner: string | null, all: readonly string[] = owner === null ? [] : [owner]) {
  const key = owner === null ? null : own(owner);
  const keys = all.map(own).join("\n");
  useLayoutEffect(() => {
    if (key !== null) setViewsSession(key);
  }, [key]);
  useEffect(() => {
    if (!keys) return;
    const mine = (shows = keys.split("\n"));
    if (main) askAll();
    return () => {
      if (shows !== mine) return;
      shows = [];
      if (main) askAll();
    };
  }, [keys]);
}

/** Tells Rust `owner`'s Simulators tab is in sight while `active`: of two sessions with one device, the one seen has it live. */
export function useTabInSight(owner: string, active: boolean) {
  const key = own(owner);
  useEffect(() => {
    if (!active) return;
    // Once for a tab drawn anew in another place, as it's in sight again by then.
    const tell = () => queueMicrotask(() => main && askAll());
    sees.add(key);
    tell();
    return () => {
      sees.delete(key);
      tell();
    };
  }, [key, active]);
}

/** The user opens `owner`'s Simulators tab, in New tab `from`'s place if it's from one: the device in front there is theirs. */
export function openDevices(owner: string, from?: string): void {
  const front = viewsOf(owner).active;
  if (front) keepUp(front, own(owner));
  if (from) replaceTab(owner, from, "device");
  else openTab(owner, "device");
}

/** Carries Home draft's open device views into the session created from it. */
export function carryViews(from: string, to: string) {
  const cur = bySession.get(from);
  if (!cur || (cur.views.tabs.length === 0 && cur.views.pips.length === 0 && cur.views.windows.length === 0)) return;
  bySession.set(to, { rev: 1, views: cur.views, loaded: true });
  bySession.set(from, { rev: cur.rev + 1, views: EMPTY, loaded: true });
  notify();
}

function change(mine: string, next: (now: Views) => Views) {
  const cur = slotOf(mine);
  const updated = next(cur.views);
  bySession.set(mine, { rev: cur.rev, views: updated, loaded: true });
  notify();
  ask({ op: "sim_views", session: mine, set: updated, base: cur.rev }, (reply) => {
    if (reply.ok) return land(reply);
    land(reply, false, true);
    if (reply.stale) return change(mine, next);
    if (reply.error) showToast(String(reply.error), { tone: "error" });
    askFor(mine);
  });
}

const without = (now: Views, device: string): Views => {
  const tabs = now.tabs.filter((each) => each !== device);
  const at = now.tabs.indexOf(device);
  return {
    ...now,
    tabs,
    active: now.active === device ? (tabs[Math.max(0, at - 1)] ?? null) : now.active,
    pips: now.pips.filter((each) => each.device !== device),
    windows: now.windows.filter((each) => each.device !== device),
  };
};

export const whereIs = (now: Views, device: string): Where | null =>
  now.windows.some((each) => each.device === device) ? "window" : now.pips.some((each) => each.device === device) ? "pip" : now.tabs.includes(device) ? "panel" : null;

/** The user opened or moved `device`'s view: it stays up as theirs, not shut down with an agent's work (Rust's warm.rs). */
export const keepUp = (device: string, at = session) => ask({ op: "sim_views", session: at, theirs: device });

// Each change is to the layout of session `at`, a tab's or card's own; none, the one last used.

/** `device` comes into the Simulators tab, and that to the front. */
export function toPanel(device: string, at = session) {
  // A page has no tabs: it comes to New chat's.
  if (pageOf(at)) {
    at = own(HOME);
    window.location.hash = "";
  }
  keepUp(device, at);
  change(at, (now) => {
    const rest = without(now, device);
    return { ...rest, tabs: [...rest.tabs, device], active: device };
  });
  if (main && at) openTab(at, "device");
}

/** This chat's view of `device` becomes its one live view; the other chat's says so. */
export function bringBack(device: string, at = session) {
  keepUp(device, at);
  ask({ op: "sim_views", session: at, claim: device }, (reply) => land(reply, false, true));
}

export const closeTab = (device: string, at = session) => change(at, (now) => without(now, device));

export function toPip(device: string, at = session, corner: Corner = "tr") {
  // With no Simulators tab it comes by itself (live-card.tsx), not by the user.
  if (whereIs(slotOf(at).views, device) !== "panel" || tabsOf(at).tabs.some((tab) => tab.kind === "device")) keepUp(device, at);
  change(at, (now) => ({ ...without(now, device), pips: [...now.pips.filter((each) => each.device !== device), { device, corner, width: PIP_WIDTH }] }));
}
export const placePip = (device: string, corner: Corner, width: number, at: { x: number; y: number }) =>
  change(session, (now) => ({
    ...now,
    pips: now.pips.map((each) =>
      each.device === device ? { ...each, corner, width: Math.round(width), x: Math.round(at.x), y: Math.round(at.y) } : each,
    ),
  }));

export const sizePip = (device: string, width: number) =>
  change(session, (now) => ({ ...now, pips: now.pips.map((each) => (each.device === device ? { ...each, width: Math.round(width) } : each)) }));

export function pipFits(from: Element | null, box?: { w: number; h: number }) {
  // A PiP is a window of its own: it fits the screen.
  const room = from && (from.closest(".device-pips")?.getBoundingClientRect() ?? { width: screen.availWidth, height: screen.availHeight });
  return Boolean(room && box && box.w <= room.width - 24 && box.h + 36 <= room.height - 24);
}

export function toWindow(device: string, bounds: Bounds, at = session) {
  keepUp(device, at);
  change(at, (now) => ({ ...without(now, device), windows: [...now.windows.filter((each) => each.device !== device), { device, ...bounds }] }));
}

// Active turn drivers (`holders`), by session and device the chat it only looks on (`looks`), and device names (`names`).
const holders = new Map<string, string>();
const looks = new Map<string, string>();
let looksRev = 0;
const lookKey = (session: string, device: string) => `${session}\n${device}`;
const names = new Map<string, string>();
// When each device's recording under way started (ms since 1970), as Rust last said.
const recordings = new Map<string, number>();
const heldListeners = new Set<() => void>();
const notifyHeld = () => {
  for (const listener of heldListeners) listener();
};

export function setHolder(key: string, holder: string | null | undefined) {
  if ((holders.get(key) ?? null) === (holder ?? null)) return;
  if (holder != null) holders.set(key, holder);
  else holders.delete(key);
  notifyHeld();
}

/** Rust's word: `session`'s view of `device` only looks on `chat`, whose agent works on it; none, it's free to use. */
export function setLooking(session: string, device: string, chat: string | null | undefined) {
  const key = lookKey(session, device);
  if ((looks.get(key) ?? null) === (chat || null)) return;
  if (chat) looks.set(key, chat);
  else looks.delete(key);
  looksRev++;
  notifyHeld();
}

// Devices with a Record or Stop pressed that Rust hasn't answered yet, by how many: shown so at once, Rust's word on
// them waiting.
const pressed = new Map<string, number>();

/** Record or Stop pressed on `device`: it shows recording since `since`, or not, till `settled`. */
export function expectRecording(device: string, since: number | null) {
  pressed.set(device, (pressed.get(device) ?? 0) + 1);
  showRecording(device, since);
}

/** Rust answered one of `device`'s Record or Stop: once all are, its word counts again. */
export function settled(device: string) {
  const left = (pressed.get(device) ?? 0) - 1;
  if (left > 0) pressed.set(device, left);
  else pressed.delete(device);
}

/** Rust's word: `device`'s recording under way started at `since`; none, it isn't recording. */
export function setRecording(device: string, since: number | null | undefined) {
  if (!pressed.has(device)) showRecording(device, since);
}

function showRecording(device: string, since: number | null | undefined) {
  if ((recordings.get(device) ?? null) === (since || null)) return;
  if (since) recordings.set(device, since);
  else recordings.delete(device);
  notifyHeld();
}

/** A view's state push: Rust's word on what `session` only looks on, and `device`'s recording under way. */
export function heardPush(session: string, device: string, push: { looking?: string | null; recording?: number | null }) {
  if ("looking" in push) setLooking(session, device, push.looking);
  if ("recording" in push) setRecording(device, push.recording);
}

export function useRecording(id: string | undefined): number | null {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? (recordings.get(id) ?? null) : null),
  );
}

export function heard(devices: { id: string; name: string; holder?: string | null; looking?: string | null; recording?: number | null }[], session?: string) {
  let changed = false;
  for (const each of devices) {
    if (names.get(each.id) !== each.name) {
      names.set(each.id, each.name);
      changed = true;
    }
    const h = each.holder ?? null;
    if ((holders.get(each.id) ?? null) !== h) {
      if (h != null) holders.set(each.id, h);
      else holders.delete(each.id);
      changed = true;
    }
  }
  if (changed) notifyHeld();
  for (const each of devices) setRecording(each.id, each.recording);
  if (session !== undefined) for (const each of devices) setLooking(session, each.id, each.looking);
}

export function useDeviceName(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? names.get(id) : undefined),
  );
}

export function useHolder(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? (holders.get(`live:${id}`) ?? holders.get(id)) || undefined : undefined),
  );
}

/** For each device, the chat whose agent works on it while `session`'s view of it only looks on (Rust's holder.rs `looking`). */
export function useLooks(session: string | undefined): (id: string | undefined) => string | undefined {
  useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => looksRev,
  );
  return (id) => (session && id ? looks.get(lookKey(session, id)) : undefined);
}

export const around = (at: { x: number; y: number }, width = 380, height = 820): Bounds => ({
  x: Math.round(at.x - width / 2),
  y: Math.round(at.y - 20),
  w: width,
  h: height,
});

export function swap(from: string, to: string, at = session) {
  keepUp(to, at);
  change(at, (now) => {
    const rest = without(now, to);
    if (!whereIs(rest, from)) return { ...rest, tabs: [...rest.tabs, to], active: to };
    const is = (each: { device: string }) => each.device === from;
    return {
      ...rest,
      tabs: rest.tabs.map((each) => (each === from ? to : each)),
      active: rest.active === from ? to : rest.active,
      pips: rest.pips.map((each) => (is(each) ? { ...each, device: to } : each)),
      windows: rest.windows.map((each) => (is(each) ? { ...each, device: to } : each)),
    };
  });
}
