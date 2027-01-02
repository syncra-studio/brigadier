import { useSyncExternalStore } from "react";

import { paneOf } from "../../../shared/splits";
import { leaveSplit } from "../splits/layout";
import { CHAT, isHome, ownerAt, runAt, type Tab, type Tabs } from "./tab-kinds";
import { closeTab, notify, rawOf, selectTab, subscribe, tabOrder } from "./tab-store";

/*
 * What a strip shows and whose tabs are in front.
 * A tab standing in a pane of a split (splits/layout.ts) is joined with its chat: first in its strip, out of the others'
 * order till it's taken out. While Rust has it in front, its pane is the one in use.
 */

let moved: readonly string[] = [];
/** The tabs standing in a pane now, by their pane's id, in the order they stand. */
export function setMoved(panes: string[]): void {
  if (panes.join() === moved.join()) return;
  moved = panes;
  notify();
}
export const isMoved = (owner: string, id: string): boolean => moved.includes(paneOf(owner, id));

const views = new Map<string, { raw: Tabs; moved: readonly string[]; shown: Tabs; plain: Tabs; strip: Tabs }>();
function viewOf(owner: string) {
  const raw = rawOf(owner);
  const was = views.get(owner);
  if (was?.raw === raw && was.moved === moved) return was;
  const joined = moved.flatMap((pane) => raw.tabs.find((tab) => paneOf(owner, tab.id) === pane) ?? []);
  const shown = isMoved(owner, raw.active) ? { ...raw, active: CHAT } : raw;
  const tabs = raw.tabs.filter((tab) => !joined.includes(tab));
  const view = { raw, moved, shown, plain: joined.length ? { ...shown, tabs } : raw, strip: joined.length ? { ...raw, tabs: [...joined, ...tabs] } : raw };
  views.set(owner, view);
  return view;
}
/** `owner`'s tabs, the chat itself in front while one joined with it is in use. */
export const shownOf = (owner: string): Tabs => viewOf(owner).shown;
/** The same without those joined. */
export const inStrip = (owner: string): Tabs => viewOf(owner).plain;
export const useInStrip = (owner: string): Tabs => useSyncExternalStore(subscribe, () => inStrip(owner));

/** The tabs `owner`'s strip shows, those joined with the chat first. */
/** What `owner`'s bar shows: in Scheduled its chat is alone, so without those joined, which stand in its split. */
export const stripOf = (owner: string): Tabs => (runAt(window.location.hash) === owner ? inStrip(owner) : viewOf(owner).strip);
export const useStrip = (owner: string): Tabs => useSyncExternalStore(subscribe, () => stripOf(owner));

/** Whose tabs are in front: the open chat's, a schedule's in Scheduled too, else Home's, or a page's stand-in. */
export const currentOwner = (): string => ownerAt(window.location.hash);
/** The chat in front, a schedule's in Scheduled too; null on Home or a page. */
export const chatInFront = (): string | null => {
  const owner = currentOwner();
  return isHome(owner) ? null : owner;
};
const onFront = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};
export const useChatInFront = (): string | null => useSyncExternalStore(onFront, chatInFront);

/** Place `to` in `owner`'s strip, those joined with the chat aside, without what's `held`, as one among all its tabs without it. */
export function placeIn(owner: string, held: (tab: Tab) => boolean, to: number): number {
  const its = shownOf(owner).tabs.filter((tab) => !held(tab));
  const before = stripOf(owner).tabs.filter((tab) => !held(tab) && !isMoved(owner, tab.id)).slice(0, to).at(-1);
  return its.findIndex((tab) => tab.id === before?.id) + 1;
}

/** Tab `id` is about to close: its pane goes, or in front beside joined ones, the next in its strip's own order comes. */
export function clearPane(its: string, id: string): void {
  const { tabs, active } = inStrip(its);
  const all = rawOf(its);
  if (isMoved(its, id)) {
    if (all.active === id) selectTab(its, CHAT);
    leaveSplit(its, id);
  } else if (id !== CHAT && active === id && tabs.length < all.tabs.length) {
    const at = tabs.findIndex((tab) => tab.id === id);
    const back = tabOrder(all).find((each) => each === tabs[at]?.opener);
    selectTab(its, back ?? (tabs[at + 1] ?? tabs[at - 1])?.id ?? CHAT);
  }
}

/** With some joined, the strip's tabs `gone` close one by one, so their panes go too; false: there are none, so Rust takes them all at once. */
export function closeEach(owner: string, id: string, gone: (tabs: Tab[]) => Tab[]): boolean {
  const { tabs, active } = stripOf(owner);
  if (tabs === rawOf(owner).tabs) return false;
  const closing = gone(tabs);
  if (closing.some((tab) => tab.id === active)) selectTab(owner, id);
  for (const tab of closing) closeTab(owner, tab.id);
  return true;
}
