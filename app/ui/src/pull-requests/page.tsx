import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { useRow } from "../daemon";
import { HomeDraft } from "../home/home";
import { reviewTitle, setHomeDraft } from "../home/start";
import { HostOf } from "../landing/host";
import { LivePrTab } from "../landing/live";
import { ChatDock, type DockLook } from "../session/dock";
import { HOME, useTabs } from "../shell/tab-store";
import { leavePlace } from "../sidebar/in-place";
import { useStored } from "../sidebar/sidebar";
import { prInFront, prName } from "./route";

/* A PR on the Pull Requests page, in its card beside the list [D237]: the PR fills the card, its review chat floating over it. */

export function PrPage({ target, chat, children }: { target: string; chat: string | undefined; children: ReactNode }) {
  useTabsShownOnThread(chat, target);
  const row = useRow(chat);
  const kept = useStored<DockLook>("pullRequests.dock", "compact");
  return (
    <main className="page-card relative flex-1">
      {/* Read by the Pull Requests page's own owner, needing no checkout [D159]; Review and Fix ask in its review chat. */}
      <HostOf.Provider value="@">
        <LivePrTab owner={chat ?? HOME} target={target} />
      </HostOf.Provider>
      <ChatDock chat={chat} title={chat ? (row?.title ?? reviewTitle(target)) : `Reviewing ${prName(target)}`} kept={kept}>
        {children}
      </ChatDock>
    </main>
  );
}

/** The review chat's draft, before its first message: the composer alone, its send starting the chat here [D162 D198]. */
export function ReviewDraft({ review }: { review: string }) {
  // Its tabs its own, apart from Home's and a project's draft, which its start must not carry away [D162].
  // Home stays mounted under the sheet and the Library, so its draft comes back as they close.
  useLayoutEffect(() => {
    setHomeDraft({ review });
    return () => setHomeDraft({ review: undefined });
  }, [review]);
  return <HomeDraft review={review} />;
}

/** The page's tabs are its PRs [D237]: a file, attachment or link the review chat opens shows on the chat's own page, in its tabs. */
function useTabsShownOnThread(chat: string | undefined, target: string): void {
  const { tabs, active } = useTabs(chat ?? HOME);
  // Counted from when the page or its chat opened, so a tab left in front before stays put.
  const was = useRef({ chat, active });
  useEffect(() => {
    const before = was.current;
    was.current = { chat, active };
    const tab = tabs.find((each) => each.id === active);
    if (chat && before.chat === chat && active !== before.active && tab && tab.kind !== "pr" && prInFront() === target) (leavePlace(), (window.location.hash = `#thread/${encodeURIComponent(chat)}`));
  }, [chat, active]);
}
