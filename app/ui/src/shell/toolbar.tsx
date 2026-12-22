import { Fragment, useState } from "react";

import { cx } from "../components/cx";
import { PillDivider } from "../components/composer/composer";
import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon";
import { useViews } from "../device/views";
import { justStarted } from "../home/start";
import { FolderOpen, Phone, Tasks } from "../icons";
import { Settings } from "../icons/sidebar";
import type { PanelView } from "../panel/memory";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { toggleSide, useSide } from "./right-panel";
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
          data-summary-toggle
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
 * The row's end: plain icon buttons, the tab bar's own 28 square as its "+", in order: the phone where Simulators is
 * installed and the chat is in a project (a dot while a device is open), the summary once there's a session (none for
 * New chat before its first message, nor an archived one), then the files in a project, a line after the phone when
 * more follows. The summary shows in the chat's own pane (summary-pane.tsx); the device and the files take turns at the
 * side (right-panel.tsx toggleSide). The chat's "…" is on its tab (chat-tab.tsx) [D200]. What the first message brings
 * fades in; a session that has them shows them at once. Last, always, the gear: Settings, as ⌘, opens it.
 */
export function Toolbar({ owner }: { owner: string }) {
  const [fresh] = useState(() => justStarted(owner));
  const side = useSide(owner);
  const summary = useHasSummary(owner);
  const views = [...side.views.filter((view) => view === "device"), ...(summary ? (["summary"] as const) : []), ...side.views.filter((view) => view === "files")];
  const devices = useViews().views;
  const running = devices.tabs.length + devices.pips.length + devices.windows.length > 0;
  // On every platform, on Windows just before the caption buttons [D60].
  return (
    <TitlebarTips>
      {views.length > 0 && (
        <div className={cx("app-no-drag flex shrink-0 items-center gap-1", fresh && "motion-safe:animate-fade-in")}>
          {views.map((each, index) => {
            if (each === "summary") return <SummaryButton key={each} owner={owner} />;
            const Icon = VIEW_ICONS[each];
            const on = side[each];
            return (
              <Fragment key={each}>
                <TooltipIconButton
                  look="bar"
                  tooltip={on ? `Hide ${VIEW_NAMES[each].toLowerCase()}` : `Show ${VIEW_NAMES[each].toLowerCase()}`}
                  shortcut={on ? keysOf("right-panel")[0] : undefined}
                  aria-label={VIEW_NAMES[each]}
                  aria-controls="right-panel-content"
                  pressed={on}
                  dot={each === "device" && running ? "bg-toggle-on" : undefined}
                  onClick={() => toggleSide(owner, each, side)}
                >
                  <Icon />
                </TooltipIconButton>
                {each === "device" && index < views.length - 1 && <PillDivider />}
              </Fragment>
            );
          })}
        </div>
      )}
      <TooltipIconButton look="bar" tooltip="Settings" shortcut={keysOf("settings")[0]} className="app-no-drag" onClick={() => openSettings("general")}>
        <Settings />
      </TooltipIconButton>
    </TitlebarTips>
  );
}
