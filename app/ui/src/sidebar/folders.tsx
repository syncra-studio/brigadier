import { type ReactElement, type ReactNode, useEffect, useRef } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { Popover, PopoverTrigger } from "../components/popover";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DotsHorizontal, FolderOpen, Pencil, Pin, Trash, Unpin } from "../icons";
import { Count, Drawer, LiveIcon, useLive } from "./live";
import { InCard, LivePeek, usePeek } from "./live-parts";
import { type DropZone, FOLDER_DRAG, heldFolder } from "./drop";
import { PinMenuItem } from "./pin-menu";
import { HIDE_ON_HOVER, PinAction, SidebarMark } from "./row";
import { deleteFolder, editFolder, foldLive, namingFolder } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";
import { type FolderEntry as SharedFolderEntry, rolledMark } from "../../../shared/sidebar";

/*
 * The live folders kept at the top of their space, as Arc's: each a card, open with what fills it (live.tsx); closed, only
 * the open chat shows and what's hidden rolls into one mark; rested on while closed, its rows beside it. Rust keeps them
 * (shared/spaces.ts); these show them and ask for changes.
 */

/** A folder with the chats in it. */
export type FolderEntry = SharedFolderEntry<SessionRow>;

/** Pins a folder at `at` (its order among the pinned, high first), or with null unpins it. */
export const pinFolder = (folder: Folder, at: number | null) => editFolder(folder.id, { pinned: at });

/** What's hidden in a closed folder or group, rolled into one mark: what waits on you first, else a spinner. */
export function Rolled({ rows, active }: { rows: SessionRow[]; active: string | null }) {
  const rolled = rolledMark(rows, active);
  return rolled ? <SidebarMark mark={rolled.top.mark} label={`${rolled.hidden} hidden`} row={rolled.top} /> : null;
}

export type LevelProps = {
  space: string;
  active: string | null;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactElement;
  drop: DropZone;
};

/** A folder's row and what's in it; pinned, in the pinned section, its Unpin shows as a chat's does. */
export function FolderItem({ entry, active, row }: LevelProps & { entry: FolderEntry }) {
  const { folder, rows } = entry;
  const naming = namingFolder.use() === folder.id;
  const head = useRef<HTMLDivElement>(null);
  const { peek, onOpenChange, onPointerLeave, close, toggle } = usePeek(folder.open, () => foldLive(folder.id, !folder.open));
  const live = useLive(folder, rows, row, 1);
  const hasCount = live.count != null && live.count !== 0 && live.count !== "";
  const menu = <FolderMenuItems folder={folder} rows={rows} live={live} />;
  // The open chat shows under its folder closed too.
  const kept = rows.find((each) => each.id === active);
  return (
    <li data-folder-id={folder.id} className="live-card flex flex-col">
      <Popover open={peek && live.items.length > 0} onOpenChange={onOpenChange}>
        <ContextMenu>
          <ContextMenuTrigger
            render={
              <PopoverTrigger
                openOnHover
                delay={400}
                nativeButton={false}
                render={
                  <div
                    ref={head}
                    data-folder-head
                    data-flip={`f:${folder.id}`}
                    draggable={!naming}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(FOLDER_DRAG, folder.id);
                      Object.assign(heldFolder, { id: folder.id, space: folder.space, project: folder.project, pinned: Boolean(folder.pinned) });
                    }}
                    onPointerLeave={onPointerLeave}
                    className="group/row relative"
                  />
                }
              />
            }
          >
            {naming ? (
              <NameField
                name={folder.name}
                label="Name the folder"
                icon={<FolderOpen className="text-muted-foreground" />}
                onDone={(name) => {
                  namingFolder.set(null);
                  if (name && name !== folder.name) void editFolder(folder.id, { name });
                }}
              />
            ) : (
              <Tooltip disabled={!live.tip || (peek && live.items.length > 0)}>
                <TooltipTrigger
                  render={
                    <NavRow
                      aria-expanded={folder.open}
                      onClick={toggle}
                      className={folder.pinned ? "group-hover/row:pe-15 group-has-data-popup-open/row:pe-15" : "group-hover/row:pe-8 group-has-data-popup-open/row:pe-8"}
                    />
                  }
                >
                  <LiveIcon live={folder.live} />
                  <span className="min-w-0 flex-1 truncate font-semibold">{folder.name}</span>
                  {(!folder.open || hasCount) && (
                    <span className={cx("me-0.5 flex shrink-0 items-center gap-1 empty:hidden", HIDE_ON_HOVER)}>
                      {!folder.open && (live.mark ?? <Rolled rows={rows} active={active} />)}
                      {hasCount && <Count>{live.count!}</Count>}
                    </span>
                  )}
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={() => spacingPx() * 3}>
                  {live.tip}
                </TooltipContent>
              </Tooltip>
            )}
            {!naming && (
              <RowActionsSlot thread className="end-1">
                {folder.pinned && <PinAction pinned onClick={() => void pinFolder(folder, null)} />}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<RowAction thread aria-label={`${folder.name} actions`} />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
                </DropdownMenu>
              </RowActionsSlot>
            )}
          </ContextMenuTrigger>
          <ContextMenuContent>{menu}</ContextMenuContent>
        </ContextMenu>
        <LivePeek title={folder.name} anchor={head} onOpen={close}>
          {peek && live.items}
        </LivePeek>
      </Popover>
      <Drawer open={folder.open} under rest={kept && { id: kept.id, list: <ul className="flex flex-col gap-px">{row(kept, folder.project === null, 1)}</ul> }}>
        <ul className="flex flex-col">
          <InCard value>{live.items}</InCard>
        </ul>
      </Drawer>
    </li>
  );
}

/** A folder's or a split's name in a field, selected to type over; Enter or leaving keeps it, Escape (null) leaves it as it was. */
export function NameField({ name, label, icon, onDone }: { name: string; label: string; icon: ReactNode; onDone: (name: string | null) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    // After the menu that asked has given focus back.
    const timer = setTimeout(() => {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    }, 50);
    return () => clearTimeout(timer);
  }, []);
  const done = (name: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(name);
  };
  return (
    <div className="flex min-h-nav-row items-center gap-2 rounded-row bg-fill ps-2 pe-1.5 text-sm svg:size-icon-md svg:shrink-0">
      {icon}
      <input
        ref={field}
        defaultValue={name}
        spellCheck={false}
        aria-label={label}
        className="h-full min-w-0 flex-1 bg-transparent outline-none"
        onKeyDown={(event) => {
          if (event.key === "Enter") done(event.currentTarget.value.trim());
          else if (event.key === "Escape") done(null);
        }}
        onBlur={(event) => done(event.currentTarget.value.trim())}
      />
    </div>
  );
}

/** A folder's ⋯ and right-click menu: what fills it has its own first, then Pin, Add to favorites, Rename and Remove (its chats stay). */
function FolderMenuItems({ folder, rows, live }: { folder: Folder; rows: SessionRow[]; live: ReturnType<typeof useLive> }) {
  return (
    <>
      {live.menu && (
        <>
          {live.menu}
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onClick={() => void pinFolder(folder, folder.pinned ? null : Date.now())}>
        {folder.pinned ? <Unpin /> : <Pin />}
        {folder.pinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      <PinMenuItem place={{ kind: "folder", folder: folder.id, label: folder.name }} />
      <DropdownMenuItem onClick={() => namingFolder.set(folder.id)}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => void deleteFolder(folder.id, rows.map((each) => each.id))}>
        <Trash />
        Remove folder
      </DropdownMenuItem>
      <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">{live.gone}</p>
    </>
  );
}
