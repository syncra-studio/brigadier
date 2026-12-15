import { Fragment, useState } from "react";

import { cx } from "../components/cx";
import { PillDivider } from "../components/composer/composer";
import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips } from "../components/tooltip";
import { useViews } from "../device/views";
import { justStarted } from "../home/start";
import { FolderOpen, Phone, Tasks } from "../icons";
import { ListBullets, Settings } from "../icons/sidebar";
import type { PanelView } from "../panel/memory";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { toggleSide, useSide } from "./right-panel";

/** Each side view's name and icon, which ⌘K lists too. */
export const VIEW_NAMES: Record<PanelView, string> = { device: "Device", files: "Files", plan: "Plan", summary: "Summary" };
export const VIEW_ICONS = { device: Phone, files: FolderOpen, plan: ListBullets, summary: Tasks };

/**
 * The row's end: plain icon buttons, the tab bar's own 28 square as its "+", in order: the phone where Simulators is
 * installed and the chat is in a project (a dot while a device is open), the summary, the plan where there is one,
 * then the files in a project, a line after the phone when more follows. The cards are on together; the device takes
 * the side alone, the cards unlit till it's off (right-panel.tsx toggleSide). The chat's "…" is on its tab
 * (chat-tab.tsx) [D200]. What the first message brings fades in; a session that has them shows them at once. Last,
 * always, the gear: Settings, as ⌘, opens it.
 */
export function Toolbar({ owner }: { owner: string }) {
  const [fresh] = useState(() => justStarted(owner));
  const { views, device, cards } = useSide(owner);
  const devices = useViews().views;
  const running = devices.tabs.length + devices.pips.length + devices.windows.length > 0;
  // On every platform, on Windows just before the caption buttons [D60].
  return (
    <TitlebarTips>
      {views.length > 0 && (
        <div data-summary-toggle className={cx("app-no-drag flex shrink-0 items-center gap-1", fresh && "motion-safe:animate-fade-in")}>
          {views.map((each, index) => {
            const Icon = VIEW_ICONS[each];
            const on = each === "device" ? device : cards.includes(each);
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
                  onClick={() => toggleSide(owner, each, { device, cards })}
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
