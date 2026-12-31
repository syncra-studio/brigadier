import { useEffect } from "react";

import { useSteadyRow } from "../daemon";
import type { SessionRow } from "../sidebar/words";
import { CloseAllDialog } from "./chat-tab";
import { useFocus } from "./focus";
import { closeFront } from "./page-place";
import { useTabKeys } from "./tab-keys";
import { CHAT, closeTab, HOME, isMoved, rawOf, useFrontOwner, useStrip } from "./tab-store";
import { tabsBlocked } from "./titlebar";

/** What the window does with the tabs in front, once however many strips it shows: the tab keys, ⌘W, and what the agent hears the user sees. */
export function WindowTabs({ owner, row }: { owner: string; row: SessionRow | undefined }) {
  // With a schedule's run in front, its chat.
  const front = useFrontOwner(owner);
  const run = useSteadyRow(front === owner ? undefined : front);
  useFocus(front);
  useTabKeys(owner, Boolean((run ?? row)?.archived));
  // ⌘W closes the tab in front, or leaves the session from its Chat tab, a page from its own (closeFront). Home's Chat tab has nothing to close, so main
  // closes the window.
  const closes = !(useStrip(owner).active === CHAT && owner === HOME);
  useEffect(() => window.brigadier?.closesTab(closes), [closes]);
  useEffect(() => () => window.brigadier?.closesTab(false), []);
  useEffect(
    () =>
      window.brigadier?.onMenu((command) => {
        if (command !== "close-tab" || tabsBlocked()) return;
        // A tab in its own pane of a split, when that's the one in use.
        const { active } = rawOf(owner);
        if (isMoved(owner, active)) closeTab(owner, active);
        else closeFront(owner, row);
      }),
    [owner, row],
  );
  return <CloseAllDialog />;
}
