import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { Listed } from "../../../shared/device";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemon } from "../daemon";
import { setPanelOpen, setPanelView } from "../panel/memory";
import { closeTab as closeMainTab, openTab, own, useTabs, useTabsRead } from "../shell/tab-store";

/*
 * Where device views live, per project (owner, 2026-12-06; D55 was app-wide): the Devices panel's tabs and the one in
 * front (D64), expanded or not, each picture in picture's corner and width, each window's bounds, each main-area tab's
 * session. Rust keeps each project's (crates/cli/src/sim/views.rs) and tells every window each change; a change shows
 * here at once. The main window shows its chat's project's, a device window its own (`?project=`). A device is in one place: the panel, its home, or a main-area tab, a PiP or a window; × on any of
 * those sends it home, the panel opening on it (D77, D78).
 */

export type Corner = "tl" | "tr" | "bl" | "br";
// `x`, `y`: where it was dropped, its top-left in the main window's pixels (D121); none while at its corner.
// `bubble`: shrunk to its screen in a circle, opened again by a click.
export type Pip = { device: string; corner: Corner; width: number; x?: number; y?: number; bubble?: boolean };
export type Bounds = { x: number; y: number; w: number; h: number };
export type DeviceWindow = Bounds & { device: string };
/** A device in a session's main-area tab; `owner` "" until the main window's shown session takes it. `open`: an agent's `sim show --in tab` for chat `owner`, opened once that chat shows. */
export type Main = { device: string; owner: string; open?: boolean };
export type Views = { tabs: string[]; active: string | null; expanded: boolean; pips: Pip[]; windows: DeviceWindow[]; mains: Main[] };
export type Where = "panel" | "tab" | "pip" | "window";

const PIP_WIDTH = 180;
let rev = -1;
let views: Views = { tabs: [], active: null, expanded: false, pips: [], windows: [], mains: [] };
let loaded = false;
// The project shown; "" for Chats.
let project = new URLSearchParams(location.search).get("project") ?? "";
// The main window's page, and the chat it shows, told to Rust so an agent's `sim show` can say whether its view is in sight:
// with no chat shown (Settings, Notes, Pull Requests), no device view is, so it's told as no main page.
let main = false;
let shows = "";
// `home`: the main window whatever its page (it opens every project's device windows), `visible`: not minimized or hidden.
const asked = () => ({ op: "sim_views", project, ...(main && { main: shows !== "", shows, home: true, visible: document.visibilityState === "visible" }) });
const listeners = new Set<() => void>();
// Projects an agent's `sim show --in panel` named while the main window showed another: Rust kept the placement, and the panel
// comes forward once the main window shows that project (its layout read in `setViewsProject`), if one is still in its panel.
const reveals = new Map<string, Set<string>>();
// Each device's count of agents' `sim show`s heard: a card reads its device afresh on each, as it may have booted or shut
// down since its last read, and a re-show changes no layout for it to notice.
const shownTimes = new Map<string, number>();

// The main window's: every project's windows and their rev, by project, as it keeps them all open whichever it shows (owner,
// 2026-12-07); none till Rust's first read, so a reloaded page closes none.
let every: Record<string, { rev: number; windows: DeviceWindow[] }> | undefined;
const everyListeners = new Set<() => void>();
function heardWindows(reply: Record<string, any>) {
  if (!main) return;
  const was = every;
  // A read's list: Rust sends it before any later change's push, so it holds every push heard before it.
  if (reply.every && typeof reply.every === "object") every = reply.every;
  const at = every?.[reply.project];
  if (every && typeof reply.project === "string" && typeof reply.rev === "number" && Array.isArray(reply.windows) && !(at && at.rev >= reply.rev))
    every = { ...every, [reply.project]: { rev: reply.rev, windows: reply.windows } };
  if (every !== was) for (const listener of everyListeners) listener();
}
/** Every project's device windows, by project: the main window's to keep open. */
export const useEveryWindow = () => useSyncExternalStore((listener) => (everyListeners.add(listener), () => void everyListeners.delete(listener)), () => every);
/** A device window moved (`bounds`) or closed, kept in its own project's layout, whichever project shows here. */
export function windowHeard(device: string, bounds?: Bounds) {
  const owner = Object.entries(every ?? {}).find(([, each]) => each.windows.some((window) => window.device === device))?.[0];
  if (owner === undefined || !every) return;
  // Closed: out of the list at once, so another project's push meanwhile doesn't open it again; Rust's push settles it.
  if (!bounds) {
    every = { ...every, [owner]: { ...every[owner], windows: every[owner].windows.filter((each) => each.device !== device) } };
    // Home to its project's panel: opened on it once that project shows, as for the one shown here (`land`'s `back`).
    if (owner !== project) reveals.set(owner, (reveals.get(owner) ?? new Set()).add(device));
    for (const listener of everyListeners) listener();
  }
  ask({ op: "sim_views", project: owner, window: device, ...(bounds && { bounds }) }, (reply) => {
    if (reply.ok) return;
    if (reply.error) showToast(String(reply.error), { tone: "error" });
    ask(asked(), (now) => land(now, false, true));
  });
}

/** Rust's layout, if newer; `again` takes it at this page's rev too, over a change of this page's Rust didn't keep. */
function land(reply: Record<string, any>, opensPanel = false, again = false) {
  heardWindows(reply);
  // An agent's `sim show --in window`: that window brought forward, minimized or behind, whichever project shows here.
  if (opensPanel && reply.show?.in === "window" && typeof reply.show.device === "string") window.brigadier?.focusDeviceWindow(reply.show.device);
  if (typeof reply.project === "string" && reply.project !== project) {
    if (opensPanel && reply.show?.in === "panel") reveals.set(reply.project, (reveals.get(reply.project) ?? new Set()).add(String(reply.show.device)));
    return;
  }
  if (typeof reply.rev !== "number" || reply.rev < rev || (reply.rev === rev && !again)) return;
  rev = reply.rev;
  const named = reveals.get(project);
  reveals.delete(project);
  const deferred = [...(named ?? [])].some((device) => (reply.tabs ?? []).includes(device));
  if (typeof reply.show?.device === "string") shownTimes.set(reply.show.device, (shownTimes.get(reply.show.device) ?? 0) + 1);
  // Back to Brigadier from a device's window: the main window shows it in its panel (the window's own call can't).
  const back = opensPanel && reply.active && views.windows.some((each) => each.device === reply.active) && !(reply.windows ?? []).some((each: DeviceWindow) => each.device === reply.active);
  // An agent's `sim show --in panel`: the Devices panel in front of Files.
  if (back || deferred || (opensPanel && reply.show?.in === "panel")) setPanelView("device");
  // Its move of the panel's last device elsewhere leaves the chat the whole width, as the page's own move does.
  if (opensPanel && typeof reply.show?.device === "string" && reply.show.in !== "panel") leavePanel(reply.show.device);
  loaded = true;
  views = { tabs: reply.tabs ?? [], active: reply.active ?? null, expanded: Boolean(reply.expanded), pips: reply.pips ?? [], windows: reply.windows ?? [], mains: reply.mains ?? [] };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
let snapshot = { views, loaded, project };
const read = () => (snapshot.views === views && snapshot.loaded === loaded && snapshot.project === project ? snapshot : (snapshot = { views, loaded, project }));

export function useViews(): { views: Views; loaded: boolean; project: string } {
  return useSyncExternalStore(subscribe, read);
}

/** How many times an agent has shown `device` here: a card's cue to read it again. */
export const useShownTimes = (device: string | undefined) => useSyncExternalStore(subscribe, () => shownTimes.get(device ?? "") ?? 0);

/** Reads it on every connect and hears every window's change; the main window's panel `opensPanel` for a device sent back. */
export function useViewsFromRust(opensPanel = false): void {
  const { daemon } = useDaemon();
  useEffect(() => {
    const heard = (frame: Record<string, any>) => frame.sim === "views" && land(frame, opensPanel);
    simHandlers.add(heard);
    return () => void simHandlers.delete(heard);
  }, [opensPanel]);
  useEffect(() => {
    main ||= opensPanel;
    if (daemon) ask(asked(), (reply) => land(reply, false, true));
  }, [daemon, opensPanel]);
  // The main window minimized or brought back: told again, so `sim show` says whether its view can be seen.
  useEffect(() => {
    if (!opensPanel || !daemon) return;
    const told = () => ask(asked(), (reply) => land(reply, false, true));
    document.addEventListener("visibilitychange", told);
    return () => document.removeEventListener("visibilitychange", told);
  }, [daemon, opensPanel]);
}

/** The project whose devices this page shows. */
export const viewsProject = () => project;

type ListedDevices = Listed[] | { error: string };
type ProjectDevices = { project: string; devices: ListedDevices };
let lastList: ProjectDevices | undefined;

/** A picker reads its project's devices afresh, with the last good list ready while it loads. */
export function useDeviceList(): [ListedDevices | undefined, () => void] {
  const { project } = useViews();
  const [listed, setListed] = useState(lastList);
  const list = useCallback(
    () => ask({ op: "sim_devices", project }, (reply) => {
      if (project !== viewsProject()) return;
      const current = { project, devices: reply.ok ? reply.devices : { error: String(reply.error) } };
      setListed(current);
      if (reply.ok) {
        lastList = current;
        heard(reply.devices);
      }
    }),
    [project],
  );
  return [listed?.project === project ? listed.devices : undefined, list];
}

/** The main window shows `next`'s devices now: its layout read afresh, nothing of the last one's left. */
export function setViewsProject(next: string) {
  if (next === project) return;
  project = next;
  rev = -1;
  loaded = false;
  views = { tabs: [], active: null, expanded: false, pips: [], windows: [], mains: [] };
  for (const listener of listeners) listener();
  ask(asked(), (reply) => land(reply, false, true));
}

function change(next: (now: Views) => Views) {
  views = next(views);
  for (const listener of listeners) listener();
  const mine = project;
  ask({ op: "sim_views", project, set: views, base: rev }, (reply) => {
    // Another project shows now: this change was the last one's, and Rust has it or not.
    if (mine !== project) return;
    if (reply.ok) return land(reply);
    // Another window's change came first: done again on Rust's layout. Refused: Rust's layout shows again.
    land(reply, false, true);
    if (reply.stale) return change(next);
    showToast(String(reply.error), { tone: "error" });
    ask(asked(), (now) => land(now, false, true));
  });
}

/** The layout with `device` nowhere. */
const without = (now: Views, device: string): Views => {
  const tabs = now.tabs.filter((each) => each !== device);
  const at = now.tabs.indexOf(device);
  return {
    ...now,
    tabs,
    active: now.active === device ? (tabs[Math.max(0, at - 1)] ?? null) : now.active,
    pips: now.pips.filter((each) => each.device !== device),
    windows: now.windows.filter((each) => each.device !== device),
    mains: now.mains.filter((each) => each.device !== device),
  };
};

/** Where `device` is now, if anywhere. */
export const whereIs = (now: Views, device: string): Where | null =>
  now.windows.some((each) => each.device === device) ? "window" : now.pips.some((each) => each.device === device) ? "pip" : now.mains.some((each) => each.device === device) ? "tab" : now.tabs.includes(device) ? "panel" : null;

/** Home to the Devices panel, in front, the panel open on it (D78): Add, ×, Back to Brigadier, Show here. */
export function toPanel(device: string) {
  change((now) => {
    const rest = without(now, device);
    return { ...rest, tabs: [...rest.tabs, device], active: device };
  });
  setPanelView("device");
}

// The panel's last device leaving it leaves the chat the whole width (look 5).
const leavePanel = (device: string) => views.tabs.length === 1 && views.tabs[0] === device && setPanelOpen(false);

/** Into a main-area tab of the session the main window shows (D77). */
export function toMain(device: string) {
  leavePanel(device);
  change((now) => {
    const rest = without(now, device);
    return { ...rest, mains: [...rest.mains, { device, owner: "" }] };
  });
}

/**
 * A session's main-area device tabs follow the layout (D77): it takes a device sent to a tab from anywhere; one whose tab
 * was closed goes home to the panel; a tab whose device moved on closes.
 */
export function useMainDevices(owner: string, of: string | undefined) {
  const { views: now, loaded, project: at } = useViews();
  const { tabs } = useTabs(owner);
  const read = useTabsRead(owner);
  // The chat's project's devices show; `of` undefined while its row isn't known yet.
  useLayoutEffect(() => {
    if (of !== undefined) setViewsProject(of);
  }, [of]);
  // Rust hears which chat shows, read again with it. Home's tabs are its current draft's, so its devices are kept under that draft's key.
  const key = own(owner);
  useEffect(() => {
    if (shows !== key) {
      shows = key;
      if (main) ask(asked(), (reply) => land(reply, false, true));
    }
    // Left for a page with no chat: Rust hears none shows, unless the next chat already said it does.
    return () => {
      if (shows !== key) return;
      shows = "";
      if (main) ask(asked(), (reply) => land(reply, false, true));
    };
  }, [key]);
  useEffect(() => {
    if (!loaded || !read || of === undefined || at !== of) return;
    const shown = tabs.filter((tab) => tab.kind === "device" && tab.target);
    // Sent to a tab from anywhere, or by an agent's `sim show --in tab` to this chat.
    const taking = (each: Main) => each.owner === "" || (each.open === true && each.owner === key);
    const taken = now.mains.filter(taking);
    if (taken.length) {
      change((was) => ({ ...was, mains: was.mains.map((each) => (taking(each) ? { device: each.device, owner: key } : each)) }));
      for (const each of taken) openTab(owner, "device", each.device);
      return;
    }
    for (const each of now.mains) if (each.owner === key && !shown.some((tab) => tab.target === each.device)) toPanel(each.device);
    for (const tab of shown) if (!now.mains.some((each) => each.owner === key && each.device === tab.target)) closeMainTab(owner, tab.id);
  }, [loaded, read, tabs, now.mains, owner, key, of, at]);
}

/** Home's device tabs go with its other tabs to the session its first message makes (`start --carry-tabs`). */
export const carryMains = (from: string, to: string) =>
  views.mains.some((each) => each.owner === from) && change((now) => ({ ...now, mains: now.mains.map((each) => (each.owner === from ? { ...each, owner: to } : each)) }));

export const showTab = (device: string) => change((now) => ({ ...now, active: device }));
export const closeTab = (device: string) => change((now) => without(now, device));
export const reorderTabs = (tabs: string[]) => change((now) => ({ ...now, tabs }));
export const setExpanded = (expanded: boolean) => change((now) => ({ ...now, expanded }));

/** Floating in the main window. */
export function toPip(device: string, corner: Corner = "tr") {
  leavePanel(device);
  change((now) => ({ ...without(now, device), pips: [...now.pips.filter((each) => each.device !== device), { device, corner, width: PIP_WIDTH }] }));
}
export const placePip = (device: string, corner: Corner, width: number | undefined, at: { x: number; y: number }) =>
  change((now) => ({ ...now, pips: now.pips.map((each) => (each.device === device ? { ...each, corner, width: width === undefined ? each.width : Math.round(width), x: Math.round(at.x), y: Math.round(at.y) } : each)) }));
/** A PiP shrunk to a bubble or opened again, where it is. */
export const setBubble = (device: string, bubble: boolean) => change((now) => ({ ...now, pips: now.pips.map((each) => (each.device === device ? { ...each, bubble: bubble || undefined } : each)) }));

/** A PiP's width where it is: Point or Pixel accurate sizes it (zoom.ts). */
export const sizePip = (device: string, width: number) => change((now) => ({ ...now, pips: now.pips.map((each) => (each.device === device ? { ...each, width: Math.round(width) } : each)) }));
/** Whether a PiP whose body is `box` fits, with its bar, the chat's area holding `from`, as places.tsx keeps one (12px gaps, the 36px bar). */
export function pipFits(from: Element | null, box?: { w: number; h: number }) {
  const room = from?.closest(".device-pips")?.getBoundingClientRect();
  return Boolean(room && box && box.w <= room.width - 24 && box.h + 36 <= room.height - 24);
}

/** In a window of its own at `bounds` (D57). */
export function toWindow(device: string, bounds: Bounds) {
  leavePanel(device);
  change((now) => ({ ...without(now, device), windows: [...now.windows.filter((each) => each.device !== device), { device, ...bounds }] }));
}

// The session holding each device, as its watch or the device list last told; `tab:<owner>` is a session's own
// main-area Device tab (D75). A watch's `live:` word outranks the list's, "" its word that nobody does: a list read
// just before the release can't bring the holder back.
const holders = new Map<string, string>();
const heldListeners = new Set<() => void>();
export function setHolder(key: string, holder: string | null | undefined) {
  if ((holders.get(key) ?? null) === (holder ?? null)) return;
  if (holder != null) holders.set(key, holder);
  else holders.delete(key);
  for (const listener of heldListeners) listener();
}
const names = new Map<string, string>();
/** A device list's word on each device: who holds it, its name. */
export function heard(devices: { id: string; name: string; holder?: string | null }[]) {
  for (const each of devices) {
    if (names.get(each.id) !== each.name) (names.set(each.id, each.name), heldListeners.forEach((listener) => listener()));
    setHolder(each.id, each.holder);
  }
}
/** A device's name, once a list told it: a main-area tab's title (D77). */
export function useDeviceName(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? names.get(id) : undefined),
  );
}
/** Whether an agent holds or drives the device (or a session's main-area device, `tab:<owner>`). */
export function useHeld(key: string | undefined): boolean {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (key ? Boolean(holders.get(`live:${key}`) ?? holders.has(key)) : false),
  );
}

/** The session holding or driving the device, if any: its tab's title says what that one is doing. */
export function useHolder(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => (heldListeners.add(listener), () => void heldListeners.delete(listener)),
    () => (id ? (holders.get(`live:${id}`) ?? holders.get(id)) || undefined : undefined),
  );
}

/** A new window's bounds: `width`×`height`, centred on the screen point `at` (main clamps it to its display). */
export const around = (at: { x: number; y: number }, width = 380, height = 820): Bounds => ({ x: Math.round(at.x - width / 2), y: Math.round(at.y - 20), w: width, h: height });

/** The picker in a panel tab: another device takes this one's tab, in front. */
/** `to` takes `from`'s place, wherever that is, leaving its own (D77); a main-area tab's session opens it afresh. */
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
      mains: rest.mains.map((each) => (is(each) ? { device: to, owner: "" } : each)),
    };
  });
