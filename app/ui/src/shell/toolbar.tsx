import { useState } from "react";

import { cx } from "../components/cx";
import { PillDivider } from "../components/composer/composer";
import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon";
import { justStarted } from "../home/start";
import { FolderOpen, Phone, Tasks } from "../icons";
import type { PanelView } from "../panel/memory";
import { useCardToggle, useHasSummary } from "./summary-pane";
import { CHAT, useTabs } from "./tab-store";

/** Each side view's and the summary's name and icon, which ⌘K lists too. */
export const VIEW_NAMES: Record<PanelView | "summary", string> = { device: "Device", files: "Files", summary: "Summary" };
export const VIEW_ICONS = { device: Phone, files: FolderOpen, summary: Tasks };

/** Toggle summary: shows and hides the summary and plan cards, or where they float, opens them over the chat [D132];
 *  disabled in its place while another tab is in front, its tip then hung on what holds it. */
function SummaryButton({ owner }: { owner: string }) {
  const { shown, toggle } = useCardToggle(owner);
  const onChat = useTabs(owner).active === CHAT;
  const failedPr = useRow(owner)?.prs?.prs.some((pr) => pr.state === "open" && pr.health === "failed");
  const tip = shown ? "Hide summary" : "Show summary";
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex" />}>
        <TooltipIconButton
          look="bar"
          tip={false}
          tooltip={tip}
          aria-label={VIEW_NAMES.summary}
          data-summary-toggle={owner}
          pressed={shown}
          dot={!shown && failedPr ? "bg-destructive" : undefined}
          disabled={!onChat}
          onClick={toggle}
        >
          <VIEW_ICONS.summary />
        </TooltipIconButton>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tip}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The row's end, after its "+": a line, then the summary once there's a session (none for New chat before its first
 * message, nor an archived one). The summary shows in the chat's own pane (summary-pane.tsx). The chat's "…" is on its
 * tab (chat-tab.tsx) [D200]. What the first message brings fades in; a session that has it shows it at once.
 */
export function Toolbar({ owner }: { owner: string }) {
  const [fresh] = useState(() => justStarted(owner));
  // On every platform, on Windows just before the caption buttons [D60].
  return (
    <TitlebarTips>
      {useHasSummary(owner) && (
        <div className={cx("app-no-drag flex shrink-0 items-center gap-1", fresh && "motion-safe:animate-fade-in")}>
          <PillDivider />
          <SummaryButton owner={owner} />
        </div>
      )}
    </TitlebarTips>
  );
}
