import { type DragEvent, useEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { newChat } from "../home/start";
import { ChatCompose, ExternalLink, FolderOpen, Plus, StickyNote } from "../icons";
import { SquarePlus } from "../icons/note";
import { Clock } from "../icons/source";
import { newSchedule } from "../scheduled/route";
import { useWaitingRuns } from "../scheduled/store";
import { openAddProject } from "../projects/store";
import { newId } from "../session/store";
import { HOME, openTab } from "../shell/tab-store";
import { Tray, TrayFilled } from "../icons/sidebar";
import { Stack } from "../icons/tab";
import { keysOf } from "../shortcuts";
import { FootButton, openLibrary } from "./library";
import { heldProject, PROJECT_DRAG } from "./drop";
import { heldLabel } from "./held";
import { held, ROW_DRAG } from "./row";
import { nameOf, type Space, SpaceBadge } from "./space";
import { useUpdatesWaiting } from "./updates";
import { NewFolderItem } from "./folders";
import { spaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { SpaceMenuItems } from "./space-menu";
import { newFolder } from "./spaces";
import type { Space as UserSpace } from "../../../shared/spaces";
import { attentionOf } from "../../../shared/rows";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";

/*
 * The sidebar's foot (oRRjI, erUtr, aE7YA): the Library, the Inbox and every space's icon, and + with what it makes.
 */

/** The Library: it comes in over the sidebar (RH2Xw); ⇧⌘L does the same. */
function LibraryButton() {
  const sidebar = useSidebar();
  const updates = useUpdatesWaiting();
  const waiting = useWaitingRuns().length > 0;
  return (
    <FootButton tip={["Library", waiting && SCHEDULE_WORDS.waits, updates && "Updates available"].filter(Boolean).join(" · ")} shortcut={keysOf("library")[0]} className="relative" onClick={() => openLibrary(sidebar)}>
      <Stack />
      {/* An update waits at the Library's foot, or a schedule's run for you: the spaces' blue dot. */}
      {(updates || waiting) && <span aria-hidden className="sidebar-space-dot" />}
    </FootButton>
  );
}

/** What a dragged space icon carries: its id, let go beside another to go there. */
const SPACE_DRAG = "application/x-brigadier-space";

type Drop = { id: string; as: "join" | "before" | "after" | "refused" };

/**
 * The Inbox, a tray counting what waits, then each space's icon, the one showing lit and the rest dimmed; a blue dot
 * where something waits on you (erUtr). A space drags to its place among them; a loose chat or a project let go on one
 * moves there, and a chat in a project is refused with its tip saying why. A new space's icon shows lit at the end.
 */
function SpaceIcons({ spaces, current, draft, active, onSpace, onOrder, onChat, onProject }: FootProps) {
  const [drop, setDrop] = useState<Drop | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [current]);
  const ids = spaces.flatMap((each) => (each.space ? [each.id] : []));
  const over = (each: Space) => (event: DragEvent<HTMLElement>) => {
    const types = event.dataTransfer.types;
    let as: Drop["as"];
    let label: string | null = null;
    if (types.includes(SPACE_DRAG)) {
      if (each.id === draft) return;
      const box = event.currentTarget.getBoundingClientRect();
      as = event.clientX < box.left + box.width / 2 ? "before" : "after";
    } else if (types.includes(PROJECT_DRAG) && heldProject.id) {
      if (heldProject.space === each.id) return;
      as = "join";
      label = `Move ${heldProject.name} to ${nameOf(each)}`;
    } else if (types.includes(ROW_DRAG)) {
      const row = onChat(held.id, null);
      if (!row || row.at === each.id) return;
      as = row.loose ? "join" : "refused";
      label = row.loose ? `Move to ${nameOf(each)}` : "It goes with its project";
    } else return;
    if (as !== "refused") event.preventDefault();
    heldLabel.set(label);
    if (drop?.id !== each.id || drop.as !== as) {
      if (as !== "refused") window.brigadier?.haptic("generic");
      setDrop({ id: each.id, as });
    }
  };
  const leave = () => {
    setDrop(null);
    heldLabel.set(null);
  };
  const dropped = (each: Space) => (event: DragEvent) => {
    leave();
    const moved = event.dataTransfer.getData(SPACE_DRAG);
    if (moved && moved !== each.id) {
      const rest = ids.filter((id) => id !== moved);
      const at = rest.indexOf(each.id) + (drop?.as === "after" ? 1 : 0);
      onOrder(rest.toSpliced(at, 0, moved));
    }
    const project = event.dataTransfer.getData(PROJECT_DRAG);
    if (project) onProject(project, each.id);
    const session = event.dataTransfer.getData(ROW_DRAG);
    if (session) onChat(session, each.id);
  };
  return (
    <div ref={strip} className="hide-scrollbar scroll-edge-fade-x flex h-7.5 min-w-0 items-center gap-0.75 overflow-x-auto motion-safe:scroll-smooth">
      {spaces.map((each) => {
        const pressed = each.id === current;
        const lit = drop?.id === each.id && drop.as !== "refused" ? drop.as : undefined;
        const waiting = pressed ? 0 : each.rows.filter((row) => attentionOf([row], active)).length;
        // The space's own drags: kept spaces only, a new one's icon waits to be kept.
        const own = each.space && each.id !== draft && {
          draggable: true,
          onDragStart: (event: DragEvent) => event.dataTransfer.setData(SPACE_DRAG, each.id),
        };
        return (
          // A kept space's icon right-clicked: its own menu, as the pill's. The Inbox and a new space have none.
          <ContextMenu key={each.id} disabled={!own} onOpenChange={(open) => open && setTip(null)}>
            {/* The one left closes after the next opens: it clears only its own tip. */}
            <Tooltip open={!drop && tip === each.id} onOpenChange={(open) => setTip((was) => (open ? each.id : was === each.id ? null : was))}>
              <TooltipTrigger
                render={
                  <ContextMenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label={nameOf(each)}
                        aria-pressed={pressed}
                        data-drop={lit}
                        data-space-icon={each.id}
                        className="sidebar-space-icon"
                        onClick={() => onSpace(each.id)}
                        {...(each.space && { onDragOver: over(each), onDragLeave: leave, onDrop: dropped(each) })}
                        {...own}
                      />
                    }
                  />
                }
              >
                {each.space ? <SpaceBadge space={each} size="size-4.25 text-badge" /> : pressed ? <TrayFilled className="size-4.25" /> : <Tray className="size-4.25" />}
                {waiting > 0 && (each.space ? <span aria-hidden className="sidebar-space-dot" /> : <span className="sidebar-space-count">{waiting > 9 ? "9+" : waiting}</span>)}
              </TooltipTrigger>
              <TooltipContent side="top">{nameOf(each)}</TooltipContent>
            </Tooltip>
            {each.space && (
              <ContextMenuContent side="top">
                <SpaceMenuItems space={each.space} only={spaces.length === 2} />
              </ContextMenuContent>
            )}
          </ContextMenu>
        );
      })}
    </div>
  );
}

type FootProps = {
  /** The Inbox, the user's spaces, and a new one at the end while it shows. */
  spaces: Space[];
  current: string;
  /** A new space's id while it shows, not kept yet. */
  draft: string | null;
  active: string | null;
  onSpace: (id: string) => void;
  onOrder: (ids: string[]) => void;
  /** A chat let go on a space (`to`); with none, only asks where it is and whether it may move alone. */
  onChat: (session: string, to: string | null) => { at: string; loose: boolean } | undefined;
  onProject: (project: string, to: string) => void;
};

/**
 * The foot's +: what you write first (a chat, a note, a window), then what makes the sidebar (a space, a project, a
 * folder, a live one). A folder needs a space: not on the Inbox.
 */
function PlusMenu({ space, active, hidden, onNewSpace }: { space?: UserSpace; active: string | null; hidden: boolean; onNewSpace: () => void }) {
  const keys = (id: string) => <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>;
  // A picked item keeps the focus it moved; only a dismissed menu hands it back to the +.
  const picked = useRef(false);
  return (
    <DropdownMenu modal={false} onOpenChange={(open, { reason }) => (picked.current = !open && reason === "item-press")}>
      <Tooltip>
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
        <DropdownMenuItem onClick={() => openTab(active ?? HOME, "note", newId())}>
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
  // Gone while a new space shows, its icon lit at the end in its place.
  const fresh = props.draft !== null && props.draft === props.current;
  const space = props.spaces.find((each) => each.id === props.current)?.space;
  return (
    // The Library and + out at the sidebar's edges, the spaces centred between them.
    <div className="-mx-2 flex h-7.5 shrink-0 items-center">
      <LibraryButton />
      <span className="min-w-2.5 flex-1" />
      <SpaceIcons {...props} />
      <span className="min-w-2.5 flex-1" />
      <PlusMenu space={space} active={props.active} hidden={fresh} onNewSpace={onNewSpace} />
    </div>
  );
}
