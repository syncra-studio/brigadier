import { useSyncExternalStore } from "react";

import { agentPage, find as findIn } from "./layer";

/**
 * Each Browser tab's find bar: open or not, what it looks for, and what its page found. It
 * lasts while the tab does, so switching tabs and back finds it as it was.
 */

type FindState = {
  open: boolean;
  query: string;
  /** The page has the text; its match `current` (from 1, 0 unknown) of `total` is selected. */
  found: boolean;
  current: number;
  total: number;
  /** The query's first answer hasn't come back yet. */
  searching: boolean;
};

const NO_FIND: FindState = { open: false, query: "", found: false, current: 0, total: 0, searching: false };

const tabs = new Map<string, FindState>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useBrowserFind = (id: string): FindState => useSyncExternalStore(subscribe, () => tabs.get(id) ?? NO_FIND);

function patch(id: string, change: Partial<FindState>): void {
  tabs.set(id, { ...(tabs.get(id) ?? NO_FIND), ...change });
  for (const listener of listeners) listener();
}

export function findState(id: string): FindState {
  return tabs.get(id) ?? NO_FIND;
}

/** The layer throws for a tab with no page: that's a search that found nothing. */
const find = (...args: Parameters<typeof findIn>) => Promise.resolve().then(() => findIn(...args));

/** Puts the page's selection at its start, so a new search finds the selected match again. */
async function searchFromSelection(id: string): Promise<void> {
  const { element } = agentPage(id);
  // The call would wait for the load, and the bar looks again after it.
  if (element && !element.isLoading()) await element.executeJavaScript("getSelection().isCollapsed || getSelection().collapseToStart()");
}

/** The latest search asked of each tab: an older one's answer, come late, is dropped. */
const asked = new Map<string, number>();

/**
 * Looks for `query` in the tab's page: `"type"` as it is typed (the match selected stays while it
 * still matches), `"reopen"` from the match the bar left selected, `"next"` and `"previous"` from the match selected on.
 */
export async function findInPage(id: string, query: string, step: "type" | "reopen" | "next" | "previous"): Promise<void> {
  const turn = (asked.get(id) ?? 0) + 1;
  asked.set(id, turn);
  if (!query) {
    patch(id, { query, found: false, current: 0, total: 0, searching: false });
    await find(id, "", "type").catch(() => {});
    return;
  }
  patch(id, step === "type" ? { query, searching: true } : { query });
  try {
    if (step === "reopen") {
      await searchFromSelection(id).catch(() => {});
      if (asked.get(id) !== turn) return;
    }
    const found = await find(id, query, step === "reopen" ? "type" : step);
    if (asked.get(id) !== turn) return;
    patch(id, { ...found, searching: false });
  } catch {
    if (asked.get(id) !== turn) return;
    patch(id, { found: false, current: 0, total: 0, searching: false });
  }
}

/** The tab whose find bar just opened: only then does it take the keyboard as it shows. */
let opened = "";
export function takeOpened(id: string): boolean {
  const just = opened === id;
  if (just) opened = "";
  return just;
}

export function openFind(id: string): void {
  if (!findState(id).open) opened = id;
  patch(id, { open: true });
}

/** Closes the tab's find bar; its match stays selected in the page, and the query stays for the next time. */
export function closeFind(id: string): void {
  asked.set(id, (asked.get(id) ?? 0) + 1);
  patch(id, { open: false, found: false, current: 0, total: 0, searching: true });
  find(id, "", "close").catch(() => {});
}

/** The tab closed: its find bar goes with it. */
export function forgetFind(id: string): void {
  asked.delete(id);
  tabs.delete(id);
  for (const listener of listeners) listener();
}

/** What the find bar says of its search: "3 of 12", "No results", or nothing yet. */
export function findLabel({ query, found, current, total, searching }: FindState): string {
  if (!query || searching) return "";
  if (!found) return "No results";
  if (total === 0) return "Found";
  return `${Math.max(1, current)} of ${total >= 1000 ? "1000+" : total}`;
}
