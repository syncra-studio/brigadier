import { useSyncExternalStore } from "react";

import { paneOf } from "../../../shared/splits";
import { leaveSplit } from "../splits/layout";
import { CHAT, isFolded, isHome, ownerAt, pageOf, type Tab, type Tabs } from "./tab-kinds";
import { closeTab, cutAfter, keepOnly, notify, rawOf, selectTab, subscribe, tabOrder } from "./tab-store";

/*
 * What a strip shows and whose tabs are in front: with a schedule's run in front in Scheduled, its chat's own beside it.
 * A tab standing in a pane of a split (splits/layout.ts) is out of its strip till it's put back; it stays its chat's, at
 * its place, and while Rust has it in front, its pane is the one in use.
 */

let moved: ReadonlySet<string> = new Set();
/** The tabs standing in a pane now, by their pane's id. */
export function setMoved(panes: string[]): void {
  if (panes.length === moved.size && panes.every((pane) => moved.has(pane))) return;
  moved = new Set(panes);
  notify();
}
export const isMoved = (owner: string, id: string): boolean => moved.has(paneOf(owner, id));

const views = new Map<string, { raw: Tabs; moved: ReadonlySet<string>; shown: Tabs; strip: Tabs }>();
function viewOf(owner: string) {
  const raw = rawOf(owner);
  const was = views.get(owner);
  if (was?.raw === raw && was.moved === moved) return was;
  const tabs = raw.tabs.filter((tab) => !isMoved(owner, tab.id));
  // With one in a pane in use, the strip keeps the front it had.
  const front = tabs.find((tab) => tab.id === was?.shown.active && !isFolded(raw, tab))?.id ?? CHAT;
  const shown = isMoved(owner, raw.active) ? { ...raw, active: front } : raw;
  const view = { raw, moved, shown, strip: tabs.length === raw.tabs.length ? shown : { ...shown, tabs } };
  views.set(owner, view);
  return view;
}
/** `owner`'s tabs, with the one in front in its strip. */
export const shownOf = (owner: string): Tabs => viewOf(owner).shown;
/** The same without those standing in a pane. */
export const inStrip = (owner: string): Tabs => viewOf(owner).strip;
export const useInStrip = (owner: string): Tabs => useSyncExternalStore(subscribe, () => inStrip(owner));

/** The schedule's run in front on page `owner`: its chat's own tabs show in the page's strip, beside it. */
export const runIn = (owner: string): Tab | undefined => {
  if (!pageOf(owner)) return undefined;
  const { tabs, active } = shownOf(owner);
  return tabs.find((tab) => tab.id === active && tab.kind === "run");
};
/** Whose tabs are in front in `owner`'s strip: the chat's of the run in front, else its own. */
export const frontOwner = (owner: string): string => runIn(owner)?.target ?? owner;
export const useFrontOwner = (owner: string): string => useSyncExternalStore(subscribe, () => frontOwner(owner));
/** Whose tab `id` of `owner`'s strip is. */
export const holderOf = (owner: string, id: string): string => (id === CHAT || shownOf(owner).tabs.some((tab) => tab.id === id) ? owner : frontOwner(owner));

const strips = new Map<string, { page: Tabs; chat: Tabs; strip: Tabs }>();
/** The tabs `owner`'s strip shows: its own, and after a run in front, those of the run's chat, which stay the chat's. */
export function stripOf(owner: string): Tabs {
  const page = inStrip(owner);
  const run = runIn(owner);
  if (!run) return page;
  const chat = inStrip(run.target ?? "");
  const was = strips.get(owner);
  if (was?.page === page && was.chat === chat) return was.strip;
  const strip = { tabs: page.tabs.toSpliced(page.tabs.indexOf(run) + 1, 0, ...chat.tabs), active: chat.active === CHAT ? run.id : chat.active, groups: chat.groups };
  strips.set(owner, { page, chat, strip });
  return strip;
}
export const useStrip = (owner: string): Tabs => useSyncExternalStore(subscribe, () => stripOf(owner));

/** Whose tabs are in front: the open chat's, a run's in Scheduled, the page's, else Home's. */
export const currentOwner = (): string => frontOwner(ownerAt(window.location.hash));
/** The chat in front, a run's in Scheduled too; null on Home, or a page's own. */
export const chatInFront = (): string | null => {
  const owner = currentOwner();
  return isHome(owner) ? null : owner;
};
const onFront = (listener: () => void) => {
  const off = subscribe(listener);
  window.addEventListener("hashchange", listener);
  return () => (off(), window.removeEventListener("hashchange", listener));
};
export const useChatInFront = (): string | null => useSyncExternalStore(onFront, chatInFront);

/** What closes in a strip with a run in front closes in both its page and the run's chat. */
export function closeOthers(owner: string, id: string): void {
  const [at, run] = [holderOf(owner, id), runIn(owner)];
  keepOnly(at, id);
  if (run?.target) at === owner ? keepOnly(run.target, CHAT) : keepOnly(owner, run.id);
}
export function closeRight(owner: string, id: string): void {
  const [at, run] = [holderOf(owner, id), runIn(owner)];
  const order = tabOrder(shownOf(owner));
  const before = run?.target && at === owner && order.indexOf(id) <= order.indexOf(run.id);
  cutAfter(at, id);
  if (run && at !== owner) cutAfter(owner, run.id);
  else if (before) keepOnly(run.target!, CHAT);
}

/** Place `to` in `owner`'s strip without what's `held`, as one among all of `at`'s own tabs without it. */
export function placeIn(owner: string, at: string, held: (tab: Tab) => boolean, to: number): number {
  const its = shownOf(at).tabs.filter((tab) => !held(tab));
  const before = stripOf(owner).tabs.filter((tab) => !held(tab)).slice(0, to).findLast((tab) => its.some((each) => each.id === tab.id));
  return its.findIndex((tab) => tab.id === before?.id) + 1;
}

/** Tab `id` is about to close: its pane goes, or with another in one, the strip's front becomes the strip's own next. */
export function clearPane(its: string, id: string): void {
  const { tabs, active } = inStrip(its);
  if (isMoved(its, id)) {
    if (rawOf(its).active === id) selectTab(its, active);
    leaveSplit(its, id);
  } else if (id !== CHAT && active === id && tabs.length < rawOf(its).tabs.length) {
    const at = tabs.findIndex((tab) => tab.id === id);
    const back = [CHAT, ...tabs.map((tab) => tab.id)].find((each) => each === tabs[at]?.opener);
    selectTab(its, back ?? (tabs[at + 1] ?? tabs[at - 1])?.id ?? CHAT);
  }
}

/** The strip's tabs `gone` close one by one, and those in a pane of a split stay; false: there are none, so Rust takes them all at once. */
export function closeEach(owner: string, id: string, gone: (tabs: Tab[]) => Tab[]): boolean {
  const { tabs, active } = inStrip(owner);
  if (tabs.length === rawOf(owner).tabs.length) return false;
  const closing = gone(tabs);
  if (closing.some((tab) => tab.id === active)) selectTab(owner, id);
  for (const tab of closing) closeTab(owner, tab.id);
  return true;
}
