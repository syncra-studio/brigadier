import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Kbd } from "../components/kbd";
import { SettingsCog } from "../icons";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { StatusButton } from "./foot-menus";
import { UpdatePill } from "./update-pill";
import { useUpdates } from "./updates";
import { type FootProps, FootSpaces } from "./foot-spaces";

/*
 * The sidebar's foot, one stationary row floating over the list's bottom: Settings on the left, the spaces
 * as centred icons, then Keep awake and Usage. While there's an update, one pill floats above the row without
 * shifting it.
 */

export function SidebarBottom(props: FootProps) {
  const updates = useUpdates();
  const waiting = updates.app !== null || updates.tools.length > 0;
  return (
    <div data-float={waiting || undefined} className="sidebar-foot flex h-13.5 items-center pb-1">
      <UpdatePill updates={updates} />
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label="Settings" className="sidebar-foot-button" onClick={() => openSettings("general")} />}>
          <SettingsCog />
        </TooltipTrigger>
        <TooltipContent side="top" align="start">
          Settings
          <Kbd>{keysOf("settings")[0]}</Kbd>
        </TooltipContent>
      </Tooltip>
      <FootSpaces {...props} />
      <StatusButton />
    </div>
  );
}
