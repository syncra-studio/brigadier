import { useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Plus } from "../icons";
import { StatusButton } from "./foot-menus";
import { UpdatePill } from "./update-pill";
import { useUpdates } from "./updates";
import { type FootProps, FootSpaces } from "./foot-spaces";
import { NewItems } from "./space-menu";
import type { Space as UserSpace } from "../../../shared/spaces";

/*
 * The sidebar's foot, one stationary row floating over the list's bottom: Keep awake and Usage on the left, the spaces
 * as centred icons, then + with what it makes. While there's an update, one pill floats above the row without
 * shifting it.
 */

/** The foot's + and what it makes; `space`: the one showing. */
function PlusMenu({ space, hidden, onNewSpace }: { space?: UserSpace; hidden: boolean; onNewSpace: () => void }) {
  // A picked item keeps the focus it moved; only a dismissed menu hands it back to the +.
  const picked = useRef(false);
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next, { reason }) => {
        picked.current = !next && reason === "item-press";
        setOpen(next);
      }}
    >
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={<button type="button" aria-label="New" data-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined} aria-hidden={hidden || undefined} className="sidebar-foot-button sidebar-plus-btn aria-expanded:bg-fill-hover aria-expanded:text-foreground" />}
            />
          }
        >
          <Plus />
        </TooltipTrigger>
        <TooltipContent side="top">New</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="end"
        alignOffset={-6}
        className="w-60"
        finalFocus={() => document.getElementById("space-name") ?? !picked.current}
      >
        <NewItems space={space} onNewSpace={onNewSpace} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SidebarBottom({ onNewSpace, ...props }: FootProps & { onNewSpace: () => void }) {
  // The + is gone while a new space shows, its icon lit at the end in its place.
  const fresh = props.draft !== null && props.draft === props.current;
  const space = props.spaces.find((each) => each.id === props.current)?.space;
  const updates = useUpdates();
  const waiting = updates.app !== null || updates.tools.length > 0;
  return (
    <div data-float={waiting || undefined} className="sidebar-foot flex h-13.5 items-center pb-1">
      <UpdatePill updates={updates} />
      <StatusButton />
      <FootSpaces {...props} />
      <PlusMenu space={space} hidden={fresh} onNewSpace={onNewSpace} />
    </div>
  );
}
