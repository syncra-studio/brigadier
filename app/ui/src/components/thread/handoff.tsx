import { useContext } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { Globe } from "../../icons";
import { selectTab, useTabs } from "../../shell/tab-store";
import type { Item } from "../../thread/item";
import { Button } from "../button";
import { StateDot } from "../state-dot";
import { LiveCard, QUIET, WaitingLine } from "./live-card";
import { LIVE_WORDS } from "../../../../shared/live-work";
import { handoffStatusWords } from "../../../../shared/thread-rows";

type Handoff = Extract<Item, { kind: "browser_handoff" }>;

/**
 * An agent's browser tab handed to the user, one card that changes in place: why, the site, and its state, with
 * Open tab while it waits; the user's note as they handed it back under it.
 */
export function HandoffRow({ item }: { item: Handoff }) {
  const session = useContext(SessionOfThread)?.id;
  const { tabs } = useTabs(session ?? "");
  const tabOpen = Boolean(session && tabs.some((tab) => tab.id === item.tab));
  const status = handoffStatusWords(item.status);
  const uses = LIVE_WORDS.usingBrowser(item.site || null);
  return (
    <LiveCard
      icon={<Globe />}
      title={item.reason || uses}
      using={uses}
      action={
        item.status === "waiting" && session && tabOpen && (
          <Button size="xs" onClick={() => selectTab(session, item.tab)}>
            {LIVE_WORDS.handoffTab}
          </Button>
        )
      }
    >
      {item.status === "waiting" ? (
        <WaitingLine />
      ) : (
        <span className={QUIET}>
          <StateDot tone={status.tone} />
          {status.words.charAt(0).toUpperCase() + status.words.slice(1)}
        </span>
      )}
      {item.status === "handed_back" && item.note && <span className="text-xs text-muted-foreground wrap-break-word">Note: “{item.note}”</span>}
    </LiveCard>
  );
}
