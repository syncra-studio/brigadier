import { useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Kbd } from "../components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { newChat } from "../home/start";
import { ChatCompose, ExternalLink, FolderOpen, Plus, SettingsCog, StickyNote } from "../icons";
import { SquarePlus } from "../icons/note";
import { Clock } from "../icons/source";
import { newSchedule } from "../scheduled/route";
import { openAddProject } from "../projects/store";
import { newNote } from "../notes/route";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { UpdatePill } from "./update-pill";
import { useUpdates } from "./updates";
import { NewFolderItem } from "./folders";
import { spaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { type FootProps, FootSpaces } from "./foot-spaces";
import { newFolder } from "./spaces";
import type { Space as UserSpace } from "../../../shared/spaces";

/*
 * The sidebar's foot, one stationary row floating over the list's bottom: Settings on the left, the spaces
 * as centred icons, then + with what it makes. While there's an update, one pill floats above the row without
 * shifting it.
 */

/**
 * The foot's +: what you write first (a chat, a note, a window), then what makes the sidebar (a space, a project, a
 * folder, a live one); `space`: the one showing.
 */
function PlusMenu({ space, hidden, onNewSpace }: { space?: UserSpace; hidden: boolean; onNewSpace: () => void }) {
  const keys = (id: string) => <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>;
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
        className="w-56"
        finalFocus={() => document.getElementById("space-name") ?? !picked.current}
      >
        <DropdownMenuItem onClick={newChat}>
          <ChatCompose />
          New chat
          {keys("new-session")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => newNote()}>
          <StickyNote />
          New note
          {keys("new-note")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={newSchedule}>
          <Clock />
          New schedule
          {keys("new-schedule")}
        </DropdownMenuItem>
        {window.brigadier && (
          <DropdownMenuItem onClick={() => window.brigadier!.openWindow({ space: spaceHere() ?? undefined })}>
            <ExternalLink />
            New window
            {keys("new-window")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onNewSpace}>
          <SquarePlus />
          New space
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openAddProject("", space?.id)}>
          <FolderOpen />
          Add project…
          {keys("open-folder")}
        </DropdownMenuItem>
        {space && (
          <>
            <NewFolderItem onClick={() => void newFolder({ space: space.id, project: null, parent: null, place: Date.now() }, [])} />
            <LiveFolderItems space={space.id} />
          </>
        )}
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
      <PlusMenu space={space} hidden={fresh} onNewSpace={onNewSpace} />
    </div>
  );
}
