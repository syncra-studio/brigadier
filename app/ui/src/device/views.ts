import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { Listed } from "../../../shared/device";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemon } from "../daemon";
import { setPanelOpen, setPanelView } from "../panel/memory";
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
export type Views = { tabs: string[]; active: string | null; expanded: boolean; pips: Pip[]; windows: DeviceWindow[] };
export type Where = "panel" | "pip" | "window";

const PIP_WIDTH = 180;
const EMPTY: Views = { tabs: [], active: null, expanded: false, pips: [], windows: [] };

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

/** A device window moved (`bounds`) or closed, kept in its own session's layout (`owner`). */
export function windowHeard(device: string, owner: string, bounds?: Bounds) {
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
  if (opensPanel && reply.show?.in === "panel" && reply.show.chat) setPanelView(reply.show.chat, "device");
  const owner = typeof reply.session === "string" ? reply.session : session;
  const cur = slotOf(owner);
  if (typeof reply.rev !== "number" || reply.rev < cur.rev || (reply.rev === cur.rev && !again)) return;
  const next: Views = {
    tabs: reply.tabs ?? [],
    active: reply.active ?? null,
    expanded: Boolean(reply.expanded),
    pips: reply.pips ?? [],
    windows: reply.windows ?? [],
  };
  const back =
    opensPanel &&
    reply.active &&
    cur.views.windows.some((each) => each.device === reply.active) &&
    !next.windows.some((each) => each.device === reply.active);
  if (back) revealReturned(owner, reply.active);
  if (opensPanel && owner === session && typeof reply.show?.device === "string" && reply.show.in !== "panel") {
    leavePanel(reply.show.device);
  }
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

export function useViews(): { views: Views; loaded: boolean; session: string } {
  return useSyncExternalStore(subscribe, read);
}

/** How many times an agent has shown `device` here: a card's cue to read it again. */
export const useShownTimes = (device: string | undefined) => useSyncExternalStore(subscribe, () => shownTimes.get(device ?? "") ?? 0);

/** Reads views on connect and listens for Rust layout and lease pushes. */
export function useViewsFromRust(opensPanel = false): void {
  const { daemon } = useDaemon();
  useEffect(() => {
    const heard = (frame: Record<string, any>) => {
      if (frame.sim === "views") land(frame, opensPanel);
      else if (frame.sim === "lease" && typeof frame.device === "string") setLease(frame.device, frame.lease ?? null);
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

/** Reads all real simulators and emulators on this machine (shared pool). */
export function useDeviceList(): [ListedDevices | undefined, () => void] {
  const [listed, setListed] = useState(lastList);
  const list = useCallback(
    () =>
      ask({ op: "sim_devices" }, (reply) => {
        const current: ListedDevices = reply.ok ? reply.devices : { error: String(reply.error) };
        setListed(current);
        if (reply.ok) {
          lastList = current;
          heard(reply.devices);
        }
      }),
    [],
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
export function useSessionDevices(owner: string) {
  const key = own(owner);
  const { views: now, loaded, session: at } = useViews();
  useLayoutEffect(() => {
    setViewsSession(key);
  }, [key]);
  useEffect(() => {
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
    if (!loaded || at !== key) return;
    const returned = returns.get(at);
    if (!returned) return;
    returns.delete(at);
    if (now.tabs.some((device) => returned.has(device))) setPanelView(key, "device");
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

export function toPanel(device: string) {
  change((now) => {
    const rest = without(now, device);
    return { ...rest, tabs: [...rest.tabs, device], active: device };
  });
  if (shows) setPanelView(shows, "device");
}

const leavePanel = (device: string) => {
  const cur = slotOf(session).views;
  if (shows && cur.tabs.length === 1 && cur.tabs[0] === device) setPanelOpen(shows, false);
};

export const showTab = (device: string) => change((now) => ({ ...now, active: device }));
export const closeTab = (device: string) => change((now) => without(now, device));
export const reorderTabs = (tabs: string[]) => change((now) => ({ ...now, tabs }));
export const setExpanded = (expanded: boolean) => change((now) => ({ ...now, expanded }));

export function toPip(device: string, corner: Corner = "tr") {
  leavePanel(device);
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
  const room = from?.closest(".device-pips")?.getBoundingClientRect();
  return Boolean(room && box && box.w <= room.width - 24 && box.h + 36 <= room.height - 24);
}

export function toWindow(device: string, bounds: Bounds) {
  leavePanel(device);
  change((now) => ({ ...without(now, device), windows: [...now.windows.filter((each) => each.device !== device), { device, ...bounds }] }));
}

// Active turn drivers (`holders`), sticky session leases (`leases`), and device names (`names`).
const holders = new Map<string, string>();
const leases = new Map<string, string>();
const names = new Map<string, string>();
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

export function setLease(device: string, lease: string | null | undefined) {
  const next = lease || null;
  if ((leases.get(device) ?? null) === next) return;
  if (next != null) leases.set(device, next);
  else leases.delete(device);
  notifyHeld();
}

export function heard(devices: { id: string; name: string; holder?: string | null; lease?: string | null }[]) {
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
    if ("lease" in each) {
      const l = each.lease || null;
      if ((leases.get(each.id) ?? null) !== l) {
        if (l != null) leases.set(each.id, l);
        else leases.delete(each.id);
        changed = true;
      }
    }
  }
  if (changed) notifyHeld();
}

export function useDeviceName(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? names.get(id) : undefined),
  );
}

export function useHeld(key: string | undefined): boolean {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (key ? Boolean(holders.get(`live:${key}`) ?? holders.has(key)) : false),
  );
}

export function useHolder(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? (holders.get(`live:${id}`) ?? holders.get(id)) || undefined : undefined),
  );
}

export function useLease(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? leases.get(id) : undefined),
  );
}

/** Explicitly switches a device's sticky lease to `targetSession`. */
export function claimLease(device: string, targetSession: string, after?: () => void) {
  ask({ op: "sim_lease", session: targetSession, device }, (reply) => {
    if (reply.ok) setLease(device, reply.lease ?? targetSession);
    else if (reply.error) showToast(String(reply.error), { tone: "error" });
    after?.();
  });
}

export const around = (at: { x: number; y: number }, width = 380, height = 820): Bounds => ({
  x: Math.round(at.x - width / 2),
  y: Math.round(at.y - 20),
  w: width,
  h: height,
});

export const swap = (from: string, to: string) =>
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
