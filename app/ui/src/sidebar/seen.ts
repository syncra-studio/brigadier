import { useEffect, useSyncExternalStore } from "react";

import { CHAT, useTabs, useTabsRead } from "../shell/tab-store";
import { seen } from "./actions";
import type { SessionRow } from "./words";

const onFocus = (listener: () => void) => {
  addEventListener("focus", listener);
  addEventListener("blur", listener);
  return () => (removeEventListener("focus", listener), removeEventListener("blur", listener));
};

/** Reads chat `id` up to `finished`, and each later end, while it's `shown` in the window that has focus. */
export function useReadTo(id: string | undefined, finished: number, shown: boolean): void {
  const focused = useSyncExternalStore(onFocus, () => document.hasFocus());
  useEffect(() => {
    if (id && shown && focused) seen(id, finished);
  }, [id, finished, shown, focused]);
}

/**
 * The open session is read up to the end its row shows: on opening it, and each time a later end comes in
 * while it stays open (as the old app did) [D173], but only while its Chat tab is in front: behind a web page it
 * stays unread. Its row draws no dot meanwhile. Only in the window that has focus: one behind another, or a second
 * window, leaves it unread till it's looked at.
 */
export function useSeen(open: SessionRow | undefined): void {
  const id = open?.id;
  // Its mockup's news is seen in the mockup's tab, not here [mockup-rebuild D7].
  const finished = open?.finished ?? 0;
  // Before Rust answers, the tabs read as Chat in front; wait for its answer.
  const read = useTabsRead(id ?? "");
  const tabs = useTabs(id ?? "");
  const chatInFront = tabs.active === CHAT || tabs.tabs.find((tab) => tab.id === tabs.active)?.kind === "mockups";
  useReadTo(id, finished, read && chatInFront);
}
