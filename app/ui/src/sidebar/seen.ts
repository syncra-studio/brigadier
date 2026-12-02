import { useEffect } from "react";

import { CHAT, useTabs, useTabsRead } from "../shell/tab-store";
import { seen } from "./actions";
import type { SessionRow } from "./words";

/**
 * The open session is read up to the end its row shows: on opening it, and each time a later end comes in
 * while it stays open (as the old app did) [D173], but only while its Chat tab is in front: behind a web page it
 * stays unread. Its row draws no dot meanwhile.
 */
export function useSeen(open: SessionRow | undefined): void {
  const id = open?.id;
  // Its mockup's news is seen in the mockup's tab, not here [mockup-rebuild D7].
  const finished = open?.finished ?? 0;
  // Before Rust answers, the tabs read as Chat in front; wait for its answer.
  const read = useTabsRead(id ?? "");
  const chatInFront = useTabs(id ?? "").active === CHAT;
  useEffect(() => {
    if (id && read && chatInFront) seen(id, finished);
  }, [id, finished, read, chatInFront]);
}
