import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { newChat } from "../home/start";
import { ChatCompose, ExternalLink, FolderOpen, Plus, Settings, StickyNote } from "../icons";
import { SquarePlus } from "../icons/note";
import { Clock } from "../icons/source";
import { newSchedule } from "../scheduled/route";
import { openAddProject } from "../projects/store";
import { newNote } from "../notes/route";
import { openSettings } from "../settings/shell";
import { keysOf } from "../shortcuts";
import { AwakeButton, UsageButton } from "./foot-menus";
import { ITEM_MS, UpdatePills, useUpdates } from "./updates";
import { NewFolderItem } from "./folders";
import { spaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { type FootProps, SpaceDots } from "./space-dots";
import { newFolder } from "./spaces";
import type { Space as UserSpace } from "../../../shared/spaces";

/*
 * The sidebar's foot, one row: Settings, Keep awake and Usage as icon buttons, the spaces as dots in the room left, then
 * + with what it makes. While an update waits its pill takes that room, and the dots glide up to float just above the row.
 */

/**
 * The foot's +: what you write first (a chat, a note, a window), then what makes the sidebar (a space, a project, a
 * folder, a live one).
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
        <DropdownMenuItem onClick={newNote}>
          <StickyNote />
          New note
          {keys("new-note")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={newSchedule}>
          <Clock />
          New schedule…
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
  // The + is gone while a new space shows, its dot lit at the end in its place.
  const fresh = props.draft !== null && props.draft === props.current;
  const space = props.spaces.find((each) => each.id === props.current)?.space;
  const updates = useUpdates();
  // Up at once as a pill comes; back once the last one has shrunk away.
  const waiting = updates.app !== null || updates.tools.length > 0;
  const [float, setFloat] = useState(waiting);
  useEffect(() => {
    if (waiting) return setFloat(true);
    const timer = setTimeout(() => setFloat(false), ITEM_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const row = useSqueeze();
  return (
    <div data-float={float || undefined} className="sidebar-foot -mx-2 -my-2.5 flex h-12.5 shrink-0 items-center">
      <SpaceDots {...props} float={float} />
      <div ref={row} className="sidebar-foot-row flex min-w-0 flex-1 items-center gap-1">
        <FootButton tip="Settings" shortcut={keysOf("settings")[0]} onClick={() => openSettings()}>
          <Settings />
        </FootButton>
        <AwakeButton />
        <UsageButton />
        <UpdatePills updates={updates} />
        <span className="sidebar-foot-room min-w-0 flex-1" />
        <PlusMenu space={space} hidden={fresh} onNewSpace={onNewSpace} />
      </div>
    </div>
  );
}

/**
 * What gives as the row narrows, a step at a time, the first that fits: 1 the four icon buttons narrow (32 to 26), 2 the
 * update pills' marks (each keeps one glyph), 3 the two update pills become one.
 */
function useSqueeze() {
  const row = useRef<HTMLDivElement>(null);
  const fit = () => {
    const el = row.current;
    if (!el) return;
    for (let level = 0; level <= 3; level++) {
      el.dataset.squeeze = String(level);
      if (el.scrollWidth <= el.clientWidth) return;
    }
  };
  useLayoutEffect(fit);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    el.addEventListener("transitionend", fit);
    return () => {
      watch.disconnect();
      el.removeEventListener("transitionend", fit);
    };
  }, []);
  return row;
}

/** A foot button, the strip's size, with its tip; pressed, it gives a little (sidebar-foot-button). */
function FootButton({ tip, shortcut, ...props }: ComponentProps<"button"> & { tip: string; shortcut?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className="sidebar-foot-button" {...props} />} />
      <TooltipContent side="top">
        {tip}
        {shortcut && <span className="ms-2 text-faint-foreground">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
