import { useContext } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { Globe } from "../../icons";
import { selectTab, useTabs } from "../../shell/tab-store";
import type { Item } from "../../thread/item";
import { cx } from "../cx";
import { StateDot } from "../state-dot";
import { StepIcon } from "./activity-row";

type Handoff = Extract<Item, { kind: "browser_handoff" }>;

/** Each state's words, in its tone. */
const STATUS: Record<Handoff["status"], { tone: string; words: string }> = {
  waiting: { tone: "text-warning", words: "waiting" },
  handed_back: { tone: "text-success", words: "handed back" },
  closed: { tone: "text-quiet-foreground", words: "tab closed" },
  ended: { tone: "text-quiet-foreground", words: "no longer waiting" },
};

/**
 * An agent's browser tab handed to the user, one step line that changes in place: the site, why, and its state, with
 * Open tab while it waits; the user's note as they handed it back under it, on the rule under the globe.
 */
export function HandoffRow({ item }: { item: Handoff }) {
  const session = useContext(SessionOfThread)?.id;
  const { tabs } = useTabs(session ?? "");
  const tabOpen = Boolean(session && tabs.some((tab) => tab.id === item.tab));
  const status = STATUS[item.status] ?? STATUS.ended;
  return (
    <div className="flex min-w-0 flex-col">
      <div role="status" className="flex min-h-5.25 w-full min-w-0 items-center gap-2 text-sm leading-5.25 text-row-foreground">
        <StepIcon icon={Globe} />
        <span className="min-w-0 truncate">
          {item.site && (
            <>
              <span className="font-medium text-foreground">{item.site}</span>
              {" · "}
            </>
          )}
          {item.reason}
        </span>
        <span className={cx("flex shrink-0 items-center gap-1.5", status.tone)}>
          <StateDot tone={item.status === "waiting" ? "needs" : item.status === "handed_back" ? "ready" : "off"} />
          {status.words}
        </span>
        {item.status === "waiting" && session && tabOpen && (
          <button type="button" className="ms-auto shrink-0 cursor-pointer rounded-control text-link hover:text-link-hover focus-visible:focus-ring" onClick={() => selectTab(session, item.tab)}>
            Open tab →
          </button>
        )}
      </div>
      {item.status === "handed_back" && item.note && <p className="ms-2 mt-1.5 border-s border-divider ps-3 text-xs text-muted-foreground wrap-break-word">Note: “{item.note}”</p>}
    </div>
  );
}
