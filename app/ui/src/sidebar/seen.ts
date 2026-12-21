import { useEffect, useSyncExternalStore } from "react";

import { CHAT, useTabs, useTabsRead } from "../shell/tab-store";
import { keptUnread, seen } from "./actions";
import type { SessionRow } from "./words";

const onFocus = (listener: () => void) => {
  addEventListener("focus", listener);
  addEventListener("blur", listener);
  return () => (removeEventListener("focus", listener), removeEventListener("blur", listener));
};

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
  const focused = useSyncExternalStore(onFocus, () => document.hasFocus());
  useEffect(() => {
    keptUnread.set(null);
  }, [id]);
  useEffect(() => {
    if (id && keptUnread.get() !== id && read && chatInFront && focused) seen(id, finished);
  }, [id, finished, read, chatInFront, focused]);
}
