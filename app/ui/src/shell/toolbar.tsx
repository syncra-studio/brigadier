import { Fragment, useState } from "react";

import { cx } from "../components/cx";
import { PillDivider } from "../components/composer/composer";
import { Kbd } from "../components/kbd";
import { TitlebarTips, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useViews } from "../device/views";
import { justStarted } from "../home/start";
import { Folder, Phone, Tasks } from "../icons";
import { ListBullets, Settings } from "../icons/sidebar";
import type { PanelView } from "../panel/memory";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { toggleSide, useSide } from "./right-panel";

const NAMES: Record<PanelView, string> = { device: "Device", files: "Files", plan: "Plan", summary: "Summary" };
const ICONS = { device: Phone, files: Folder, plan: ListBullets, summary: Tasks };

/**
 * The row's end (direction A): one round capsule in the tab bar's own look, its toggles in order, the phone where
 * Simulators is installed and the chat is in a project (a dot while a device is open), the summary, the plan where
 * there is one, then the files in a project, a line after the phone when more follows. The cards are on together; the
 * device takes the side alone, the cards unlit till it's off (right-panel.tsx toggleSide). No capsule when there's
 * nothing to show; the chat's "…" is on its tab (chat-tab.tsx) [D200]. What the first message brings fades in; a
 * session that has them shows them at once. Last, always, the gear in its own round capsule: Settings, as ⌘, opens it.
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
        <div data-summary-toggle className={cx("side-capsule app-no-drag flex shrink-0 items-center", fresh && "motion-safe:animate-fade-in")}>
          {views.map((each, index) => {
            const Icon = ICONS[each];
            const on = each === "device" ? device : cards.includes(each);
            return (
              <Fragment key={each}>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={NAMES[each]}
                        aria-pressed={on}
                        aria-controls="right-panel-content"
                        onClick={() => toggleSide(owner, each, { device, cards })}
                        className="relative flex h-full min-w-8.5 cursor-pointer items-center justify-center rounded-capsule text-chat-title hover:bg-fill focus-visible:focus-ring aria-pressed:bg-fill-active svg:size-icon-md"
                      >
                        <Icon />
                        {each === "device" && running && <span aria-hidden className="absolute end-2 top-1.25 size-1.5 rounded-capsule bg-toggle-on" />}
                      </button>
                    }
                  />
                  <TooltipContent side="bottom">
                    {on ? `Hide ${NAMES[each].toLowerCase()}` : `Show ${NAMES[each].toLowerCase()}`}
                    {on && <Kbd>{keysOf("right-panel")[0]}</Kbd>}
                  </TooltipContent>
                </Tooltip>
                {each === "device" && index < views.length - 1 && <PillDivider />}
              </Fragment>
            );
          })}
        </div>
      )}
      <div className="side-capsule app-no-drag flex shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger
            render={
              <button type="button" aria-label="Settings" onClick={() => openSettings("general")} className="flex aspect-square h-full cursor-pointer items-center justify-center rounded-capsule text-chat-title hover:bg-fill focus-visible:focus-ring svg:size-icon-md">
                <Settings />
              </button>
            }
          />
          <TooltipContent side="bottom">
            Settings
            <Kbd>{keysOf("settings")[0]}</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
    </TitlebarTips>
  );
}
