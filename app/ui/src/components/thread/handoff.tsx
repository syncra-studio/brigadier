import { useContext } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { Globe } from "../../icons";
import { selectTab, toOwnTabs, useTabs } from "../../shell/tab-store";
import type { Item } from "../../thread/item";
import { LIVE_WORDS } from "../../../../shared/live-work";
import { handoffStatusWords } from "../../../../shared/thread-rows";
import { cx } from "../cx";
import { ROW } from "./activity-row";

type Handoff = Extract<Item, { kind: "browser_handoff" }>;

/**
 * An agent's browser tab handed to the user, one line that changes in place: why, the site, and its state, with
 * Open tab while it waits; the user's note as they handed it back under it.
 */
export function HandoffRow({ item }: { item: Handoff }) {
  const session = useContext(SessionOfThread)?.id;
  const { tabs } = useTabs(session ?? "");
  const { words, tone } = handoffStatusWords(item.status);
  const waits = item.status === "waiting";
  return (
    <div role="status" className="flex min-w-0 flex-col">
      <div className={ROW}>
        <Globe aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          {item.reason || LIVE_WORDS.usingBrowser(null)}
          <span className="text-row-object">
            {item.site && ` · ${item.site}`} · <span className={cx(tone === "needs" && "text-warning")}>{words}</span>
          </span>
        </span>
        {waits && session && tabs.some((tab) => tab.id === item.tab) && (
          <button type="button" onClick={() => (selectTab(session, item.tab), toOwnTabs(session))} className="shrink-0 cursor-pointer rounded-control text-strip-foreground hover:text-foreground focus-visible:focus-ring">
            {LIVE_WORDS.handoffTab}
          </button>
        )}
      </div>
      {item.status === "handed_back" && item.note && <span className="ms-6 text-xs text-muted-foreground wrap-break-word">Note: “{item.note}”</span>}
    </div>
  );
}
