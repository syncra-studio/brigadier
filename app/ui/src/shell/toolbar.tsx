import { useState } from "react";

import { cx } from "../components/cx";
import { Kbd } from "../components/kbd";
import { TitlebarTips, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useViews } from "../device/views";
import { justStarted } from "../home/start";
import { Folder, Phone, Tasks } from "../icons";
import type { PanelView } from "../panel/memory";
import { keysOf } from "../shortcuts";
import { toggleSide, useSide } from "./right-panel";

const NAMES: Record<PanelView, string> = { device: "Device", files: "Files", summary: "Summary" };
const ICONS = { device: Phone, files: Folder, summary: Tasks };

/**
 * The row's end (direction A): one round capsule in the tab bar's own look, its views in order, the phone where
 * Simulators is installed and the chat is in a project (a dot while a device is open), the files in a project, then
 * the summary. A click shows that view at the side; on the lit one, hides it. Nothing here when there's nothing to show; the chat's "…" is on its
 * tab (chat-tab.tsx) [D200]. What the first message brings fades in; a session that has them shows them at once.
 */
export function Toolbar({ owner }: { owner: string }) {
  const [fresh] = useState(() => justStarted(owner));
  const { views, view } = useSide(owner);
  const devices = useViews().views;
  const running = devices.tabs.length + devices.pips.length + devices.windows.length > 0;
  if (views.length === 0) return null;
  // On every platform, on Windows just before the caption buttons [D60].
  return (
    <div data-summary-toggle className={cx("side-capsule app-no-drag flex shrink-0 items-center", fresh && "motion-safe:animate-fade-in")}>
      <TitlebarTips>
        {views.map((each) => {
          const Icon = ICONS[each];
          return (
            <Tooltip key={each}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={NAMES[each]}
                    aria-pressed={view === each}
                    aria-controls="right-panel-content"
                    onClick={() => toggleSide(owner, each, view)}
                    className="relative flex h-full min-w-8.5 cursor-pointer items-center justify-center rounded-capsule text-chat-title hover:bg-fill focus-visible:focus-ring aria-pressed:bg-fill-active svg:size-icon-md"
                  >
                    <Icon />
                    {each === "device" && running && <span aria-hidden className="absolute end-2 top-1.25 size-1.5 rounded-capsule bg-toggle-on" />}
                  </button>
                }
              />
              <TooltipContent side="bottom">
                {view === each ? `Hide ${NAMES[each].toLowerCase()}` : `Show ${NAMES[each].toLowerCase()}`}
                {each === view && <Kbd>{keysOf("right-panel")[0]}</Kbd>}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </TitlebarTips>
    </div>
  );
}
