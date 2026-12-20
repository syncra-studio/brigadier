// How long the agent's browser calls wait for a page to load and settle, and what a tab or window has loaded.
import { useSyncExternalStore } from "react";

import { driveTab, selectTab, setTabProfile } from "../shell/tab-store";
import { agentDrive, agentQuiet, agentRequests } from "./hands";
import { agentPage } from "./layer";
import { browserPage, closeBrowserPage } from "./pages";
import { isWindow, tabOf, windowOf } from "./windows";

/** How long a page load may take before the agent hears the page as it is then. */
const LOAD_WAIT_MS = 20_000;
/** Time for input to reach the page and its navigation or requests to reach main. */
export const START_MS = 45;
/** Time for common input debounces when no request or navigation has started yet. */
const DELAYED_START_MS = 325;
const REQUEST_MS = 5000;
const QUIET_MS = 1000;

/** Whether the user is typing in an input of the app, which a tab coming to the front would interrupt. */
export const typing = (focused = document.activeElement) => focused instanceof HTMLElement && (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.isContentEditable);
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What's loaded in a tab, or in a window its page opened. */
export const shownPage = (id: string): { url: string; title: string; loading: boolean; ready?: boolean } | undefined => {
  const opened = windowOf(id);
  return opened ? { ...opened, ready: true } : browserPage(id);
};

/** Waits for the tab's page to finish loading, `LOAD_WAIT_MS` at most. */
export async function loaded(tab: string, deadline = Date.now() + LOAD_WAIT_MS): Promise<void> {
  while (Date.now() < deadline) {
    const shown = shownPage(tab);
    if (!shown) throw new Error("The tab closed.");
    if (shown.ready && !shown.loading) return;
    await wait(100);
  }
}

/** After an action, follow its loads and requests before reading a quiet document. */
export async function settled(tab: string, since: number, allowDelayed = false): Promise<string> {
  const left = () => isWindow(tab) && !windowOf(tab) ? tabOf(tab) : tab;
  const startUntil = allowDelayed && left() === tab ? Date.now() + DELAYED_START_MS : 0;
  // Start watching the DOM while the action's requests and navigation have time to reach main.
  const first = agentPage(left());
  let quiet = agentQuiet(first.guest, QUIET_MS, startUntil);
  await wait(START_MS);
  const until = Date.now() + REQUEST_MS;
  const deadline = Date.now() + LOAD_WAIT_MS;
  const requests = agentRequests(left(), since, until, startUntil);
  let reuseQuiet = !await (startUntil ? Promise.race([requests, quiet.then(() => false)]) : requests);
  while (Date.now() < deadline) {
    const id = left();
    await loaded(id, deadline);
    if (left() !== id) continue;
    const { guest, generation } = agentPage(id);
    if (!reuseQuiet || guest !== first.guest || generation !== first.generation) {
      quiet = agentQuiet(guest, Math.min(QUIET_MS, deadline - Date.now()));
    }
    reuseQuiet = false;
    if (!await quiet) await wait(START_MS);
    // A fetch can start during the quiet window. Its response can in turn move the page.
    const waited = await agentRequests(left(), since, until);
    if (!waited && left() === id && shownPage(id)?.loading === false && agentPage(id).generation === generation) return id;
  }
  return left();
}

/**
 * The pages a worker opened (hub.rs's `hidden`), each by its agent and lead: no tab in any strip until it asks for the
 * user, stops at a sign-in or the user watches it (promoteUnseen). They close with its turn; a restart loses them.
 * `url` is a tab's target for it (its open's), `profile` the profile it opened on.
 */
type Unseen = { driver: string; owner: string; url: string; profile?: string };
const unseen = new Map<string, Unseen>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
export const unseenBy = (id: string): string | undefined => unseen.get(id)?.driver;
export const unseenOf = (driver: string): string[] => [...unseen].filter(([, by]) => by.driver === driver).map(([id]) => id);
export const unseenProfile = (id: string): string | undefined => unseen.get(id)?.profile;
export function addUnseen(id: string, entry: Unseen): void {
  unseen.set(id, entry);
  changed();
}
/** Driver `driver`'s latest offscreen page, for its Watch button. */
export const useUnseenFor = (driver: string): string | null => useSyncExternalStore(subscribe, () => unseenOf(driver).at(-1) ?? null);

/**
 * A worker's offscreen page becomes a tab of its lead's, the same live page on the same partition, still its agent's to
 * drive. Its other pages, as its popups, come with it: an agent with a tab has all its pages as tabs (agent.ts's `shown`).
 */
export function promoteUnseen(id: string, select: boolean): void {
  const entry = unseen.get(id);
  if (!entry) return;
  for (const other of unseenOf(entry.driver)) if (other !== id) promote(other, false);
  promote(id, select);
}

function promote(id: string, select: boolean): void {
  const entry = unseen.get(id);
  if (!entry) return;
  unseen.delete(id);
  changed();
  // A tab's target is a web address of 8192 bytes at most (tabs.rs's URL_MAX).
  const live = browserPage(id)?.url ?? "";
  driveTab(entry.owner, id, /^https?:/i.test(live) && live.length <= 8192 ? live : entry.url, entry.driver);
  if (entry.profile) setTabProfile(entry.owner, id, entry.profile);
  agentDrive(id, true).catch((error: unknown) => console.error("changing an agent's hold of a tab failed", error));
  if (select) selectTab(entry.owner, id);
}

/** Watch: the worker's offscreen pages become tabs, its latest in front, for the user to watch or take over. */
export function watchUnseen(driver: string): void {
  const latest = unseenOf(driver).at(-1);
  if (latest) promoteUnseen(latest, true);
}

export function closeUnseen(id: string): void {
  unseen.delete(id);
  changed();
  closeBrowserPage(id);
}
