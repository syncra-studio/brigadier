import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { Listed } from "../../../shared/device";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemonStatus } from "../daemon";
import { panelNow, setPanelDevice } from "../panel/memory";
import { own } from "../shell/tab-store";

/*
 * Where device views live, per session: the Devices panel's tabs and the one in front, expanded or not,
 * each picture in picture's corner and width, and each detached window's bounds. Rust keeps each session's
 * layout (crates/cli/src/sim/views.rs) and broadcasts every change; changes show here at once.
 * A device is in one place per session: the panel, a PiP, or a detached window.
 */

export type Corner = "tl" | "tr" | "bl" | "br";
export type Pip = { device: string; corner: Corner; width: number; x?: number; y?: number };
export type Bounds = { x: number; y: number; w: number; h: number };
export type DeviceWindow = Bounds & { device: string };
export type Where = "panel" | "pip" | "window";
/** Rust's word on which devices have their one live view in another chat, and where. */
export type Away = Record<string, { chat: string; in: Where }>;
export type Views = { tabs: string[]; active: string | null; expanded: boolean; pips: Pip[]; windows: DeviceWindow[]; away: Away };

const PIP_WIDTH = 180;
const EMPTY: Views = { tabs: [], active: null, expanded: false, pips: [], windows: [], away: {} };

type Slot = { rev: number; views: Views; loaded: boolean };
const bySession = new Map<string, Slot>();
const slotOf = (id: string): Slot => bySession.get(id) ?? { rev: -1, views: EMPTY, loaded: false };

// The session shown (chat id or `@home` draft key); detached windows read `?session=`.
let session = new URLSearchParams(location.search).get("session") ?? "";
let main = false;
let shows = "";

const asked = () => ({
  op: "sim_views",
  session,
  ...(main && { main: shows !== "", shows, home: true, visible: document.visibilityState === "visible" }),
});

const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

// Detached devices returned to a session's panel open it when that session shows.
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
    ask(asked(), (now) => land(now, false, true));
  });
}

function land(reply: Record<string, any>, opensPanel = false, again = false) {
  heardWindows(reply);
  if (opensPanel && reply.show?.in === "window" && typeof reply.show.device === "string") window.brigadier?.focusDeviceWindow(reply.show.device);
  if (opensPanel && reply.show?.in === "panel" && reply.show.chat) setPanelDevice(reply.show.chat, true);
  if (opensPanel && reply.show?.in === "closed" && reply.show.chat) setPanelDevice(reply.show.chat, false);
  const owner = typeof reply.session === "string" ? reply.session : session;
  const cur = slotOf(owner);
  if (typeof reply.rev !== "number" || reply.rev < cur.rev || (reply.rev === cur.rev && !again)) return;
  const next: Views = {
    tabs: reply.tabs ?? [],
    active: reply.active ?? null,
    expanded: Boolean(reply.expanded),
    pips: reply.pips ?? [],
    windows: reply.windows ?? [],
    away: reply.away ?? {},
  };
  const back =
    opensPanel &&
    reply.active &&
    cur.views.windows.some((each) => each.device === reply.active) &&
    !next.windows.some((each) => each.device === reply.active);
  if (back) revealReturned(owner, reply.active);
  bySession.set(owner, { rev: reply.rev, views: next, loaded: true });
  if (typeof reply.show?.device === "string") {
    shownTimes.set(reply.show.device, (shownTimes.get(reply.show.device) ?? 0) + 1);
  }
  if (owner === session) notify();
}

const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
let snapshot = { views: EMPTY, loaded: false, session };
const read = () => {
  const cur = slotOf(session);
  if (snapshot.views === cur.views && snapshot.loaded === cur.loaded && snapshot.session === session) return snapshot;
  return (snapshot = { views: cur.views, loaded: cur.loaded, session });
};

/** A session's device views now, outside React: what the focus tells its agent. */
export const viewsOf = (owner: string): Views => slotOf(own(owner)).views;

export function useViews(): { views: Views; loaded: boolean; session: string } {
  return useSyncExternalStore(subscribe, read);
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
    if (daemon) ask(asked(), (reply) => land(reply, false, true));
  }, [daemon, opensPanel]);
  useEffect(() => {
    if (!opensPanel || !daemon) return;
    const told = () => ask(asked(), (reply) => land(reply, false, true));
    document.addEventListener("visibilitychange", told);
    return () => document.removeEventListener("visibilitychange", told);
  }, [daemon, opensPanel]);
}

export const viewsSession = () => session;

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
  ask(asked(), (reply) => land(reply, false, true));
}

/** Keeps the main window's active session synced with Rust's per-session device views. */
export function useSessionDevices(owner: string | null) {
  const key = owner === null ? null : own(owner);
  const { views: now, loaded, session: at } = useViews();
  useLayoutEffect(() => {
    if (key !== null) setViewsSession(key);
  }, [key]);
  useEffect(() => {
    if (key === null) return;
    if (shows !== key) {
      shows = key;
      if (main) ask(asked(), (reply) => land(reply, false, true));
    }
    return () => {
      if (shows !== key) return;
      shows = "";
      if (main) ask(asked(), (reply) => land(reply, false, true));
    };
  }, [key]);
  useEffect(() => {
    if (!loaded || key === null || at !== key) return;
    const returned = returns.get(at);
    if (!returned) return;
    returns.delete(at);
    if (now.tabs.some((device) => returned.has(device))) setPanelDevice(key, true);
  }, [loaded, at, key, now.tabs]);
}

/** Carries Home draft's open device views into the session created from it. */
export function carryViews(from: string, to: string) {
  const cur = bySession.get(from);
  if (!cur || (cur.views.tabs.length === 0 && cur.views.pips.length === 0 && cur.views.windows.length === 0)) return;
  bySession.set(to, { rev: 1, views: cur.views, loaded: true });
  bySession.set(from, { rev: cur.rev + 1, views: EMPTY, loaded: true });
  if (session === from || session === to) notify();
}

function change(next: (now: Views) => Views) {
  const mine = session;
  const cur = slotOf(mine);
  const updated = next(cur.views);
  bySession.set(mine, { rev: cur.rev, views: updated, loaded: true });
  notify();
  ask({ op: "sim_views", session: mine, set: updated, base: cur.rev }, (reply) => {
    if (reply.ok) return land(reply);
    land(reply, false, true);
    if (reply.stale && mine === session) return change(next);
    if (reply.error) showToast(String(reply.error), { tone: "error" });
    if (mine === session) ask(asked(), (now) => land(now, false, true));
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
export const keepUp = (device: string) => ask({ op: "sim_views", session, theirs: device });

export function toPanel(device: string) {
  keepUp(device);
  change((now) => {
    const rest = without(now, device);
    return { ...rest, tabs: [...rest.tabs, device], active: device };
  });
  if (shows) setPanelDevice(shows, true);
}

/** This chat's view of `device` becomes its one live view; the other chat's says so. */
export function bringBack(device: string) {
  keepUp(device);
  ask({ op: "sim_views", session, claim: device }, (reply) => land(reply, false, true));
}

export const closeTab = (device: string) => change((now) => without(now, device));
export const setExpanded = (expanded: boolean) => change((now) => ({ ...now, expanded }));

export function toPip(device: string, corner: Corner = "tr") {
  // Out of a shut panel it comes by itself (live-card.tsx), not by the user.
  const panel = panelNow(session);
  if (whereIs(slotOf(session).views, device) !== "panel" || (panel.open && panel.device)) keepUp(device);
  change((now) => ({ ...without(now, device), pips: [...now.pips.filter((each) => each.device !== device), { device, corner, width: PIP_WIDTH }] }));
}
export const placePip = (device: string, corner: Corner, width: number, at: { x: number; y: number }) =>
  change((now) => ({
    ...now,
    pips: now.pips.map((each) =>
      each.device === device ? { ...each, corner, width: Math.round(width), x: Math.round(at.x), y: Math.round(at.y) } : each,
    ),
  }));

export const sizePip = (device: string, width: number) =>
  change((now) => ({ ...now, pips: now.pips.map((each) => (each.device === device ? { ...each, width: Math.round(width) } : each)) }));

export function pipFits(from: Element | null, box?: { w: number; h: number }) {
  // A PiP is a window of its own: it fits the screen.
  const room = from && (from.closest(".device-pips")?.getBoundingClientRect() ?? { width: screen.availWidth, height: screen.availHeight });
  return Boolean(room && box && box.w <= room.width - 24 && box.h + 36 <= room.height - 24);
}

export function toWindow(device: string, bounds: Bounds) {
  keepUp(device);
  change((now) => ({ ...without(now, device), windows: [...now.windows.filter((each) => each.device !== device), { device, ...bounds }] }));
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

export function swap(from: string, to: string) {
  keepUp(to);
  change((now) => {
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
