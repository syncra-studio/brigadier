import { useSyncExternalStore } from "react";

import { CHAT, isHome, ownerAt, pageOf, type Tab, type Tabs } from "./tab-kinds";
import { cutAfter, keepOnly, shownOf, subscribe, tabOrder } from "./tab-store";

/* What a strip shows and whose tabs are in front: with a schedule's run in front in Scheduled, its chat's own beside it. */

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
  const page = shownOf(owner);
  const run = runIn(owner);
  if (!run) return page;
  const chat = shownOf(run.target ?? "");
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

/** Place `to` among the strip's tabs `rest`, as one among those of `rest` that are `at`'s. */
export const placeIn = (at: string, rest: readonly Tab[], to: number): number => rest.slice(0, to).filter((tab) => shownOf(at).tabs.some((its) => its.id === tab.id)).length;
