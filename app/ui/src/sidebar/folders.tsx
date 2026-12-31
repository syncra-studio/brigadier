import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow, view } from "../daemon";
import { newSession } from "../home/start";
import { ChatCompose, DotsHorizontal, FolderOpen, FolderPlus, Pencil, Pin, Search, Trash, Unpin } from "../icons";
import { store } from "../onboarding/api";
import { Count, Drawer, LiveIcon, useLive } from "./live";
import { FolderShape, InCard, LivePeek, usePeek } from "./live-parts";
import { type DropZone, FOLDER_DRAG, heldFolder, litFolder } from "./drop";
import { PinMenuItem } from "./pin-menu";
import { HIDE_ON_HOVER, PinAction, Rows, SidebarMark, stepIn } from "./row";
import { deleteFolder, editFolder, namingFolder, newFolder, openFolder, putInFolder, type Spaces } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";
import { type Entry as SharedEntry, type FolderEntry as SharedFolderEntry, nest, pluck, rolledMark, visible as shownOf } from "../../../shared/sidebar";

/*
 * Folders of chats, at the top of their space or in one another, as Arc's: open, their chats a step in; closed, only the open chat shows and
 * what's hidden rolls into one mark; rested on while closed, their chats beside them with a search. Rust keeps them
 * (shared/spaces.ts); these show them and ask for changes.
 */

/** A list's chat, or a folder with what's in it (`rows`: every chat inside, however deep). */
export type Entry = SharedEntry<SessionRow>;
export type FolderEntry = SharedFolderEntry<SessionRow>;
export { nest, pluck };

/** Pins a folder at `at` (its order among the pinned, high first), or with null unpins it. */
export const pinFolder = (folder: Folder, at: number | null) => editFolder(folder.id, { pinned: at });

export const visible = (entries: Entry[], active: string | null): SessionRow[] => shownOf(entries, active);

/** What's hidden in a closed folder or group, rolled into one mark: what waits on you first, else a spinner. */
export function Rolled({ rows, active }: { rows: SessionRow[]; active: string | null }) {
  const rolled = rolledMark(rows, active);
  return rolled ? <SidebarMark mark={rolled.top.mark} label={`${rolled.hidden} hidden`} row={rolled.top} /> : null;
}

export type LevelProps = {
  space: string;
  /** The group's project, null: the loose chats; or the one a folder is tied to, null: it takes any chat of its space. */
  project: string | null;
  active: string | null;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactElement;
  drop: DropZone;
  /** The list's own drop zone. */
  zone: string;
};

/** A group's chats, or (`parent`) what's in a folder: a drop zone of its own, `depth` steps in. In a folder of any project's chats each has its badge. */
export function Level({ entries, parent, depth, project, zone, ...props }: LevelProps & { entries: Entry[]; parent: Folder | null; depth: number }) {
  const { space, drop } = props;
  const any = parent !== null && project === null;
  const rows = entries.flatMap((each) => (each.row ? [each.row] : []));
  const takes = (row: SessionRow) => any || row.project === project;
  return (
    <ul {...drop(zone, rows, false, takes, { parent, entries, space })} data-indent={depth} className="sidebar-drop flex flex-col gap-px">
      <Rows>{entries.map((each) => (each.row ? props.row(each.row, any, depth) : <FolderItem key={each.folder.id} entry={each} depth={depth} {...props} />))}</Rows>
    </ul>
  );
}

/** A folder's row and what's in it; pinned, in the pinned section, its Unpin shows as a chat's does. */
export function FolderItem({ entry, depth, ...props }: Omit<LevelProps, "project" | "zone"> & { entry: FolderEntry; depth: number }) {
  const { folder, rows } = entry;
  const { active } = props;
  const naming = namingFolder.use() === folder.id;
  const lit = litFolder.use() === folder.id;
  const head = useRef<HTMLDivElement>(null);
  const { peek, onOpenChange, onPointerLeave, close, toggle } = usePeek(folder.open, () => openFolder(folder, !folder.open));
  // A live one is a card, its steps its own.
  const step = folder.live ? 0 : depth;
  const live = useLive(folder, rows, props.row, step + 1);
  const hasCount = live?.count != null && live.count !== 0 && live.count !== "";
  const menu = <FolderMenuItems folder={folder} entry={entry} live={live} />;
  const icon = folder.live ? <LiveIcon live={folder.live} /> : <FolderShape open={folder.open} />;
  // The open chat shows under its folder closed too.
  const kept = rows.find((each) => each.id === active);
  return (
    <li data-folder-id={folder.id} data-live={live ? "" : undefined} className={cx("flex flex-col", live && "live-card")}>
      <Popover open={peek && (!live || live.items.length > 0)} onOpenChange={onOpenChange}>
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
                      Object.assign(heldFolder, { id: folder.id, space: folder.space, project: folder.project, parent: folder.parent, place: folder.place, pinned: Boolean(folder.pinned) });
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
                depth={step}
                onDone={(name) => {
                  namingFolder.set(null);
                  if (name && name !== folder.name) void editFolder(folder.id, { name });
                }}
              />
            ) : (
              <Tooltip disabled={!live?.tip || (peek && live.items.length > 0)}>
                <TooltipTrigger
                  render={
                    <NavRow
                      aria-expanded={folder.open}
                      onClick={toggle}
                      {...stepIn(step)}
                      className={cx(folder.pinned ? "group-hover/row:pe-15 group-has-data-popup-open/row:pe-15" : "group-hover/row:pe-8 group-has-data-popup-open/row:pe-8", lit && "bg-fill-active")}
                    />
                  }
                >
                  {icon}
                  <span className={cx("min-w-0 flex-1 truncate", live && "font-semibold")}>{folder.name}</span>
                  {(!folder.open || hasCount) && (
                    <span className={cx("me-0.5 flex shrink-0 items-center gap-1 empty:hidden", HIDE_ON_HOVER)}>
                      {!folder.open && (live?.mark ?? <Rolled rows={rows} active={active} />)}
                      {hasCount && <Count>{live!.count!}</Count>}
                    </span>
                  )}
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={() => spacingPx() * 3}>
                  {live?.tip}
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
        {live ? (
          <LivePeek title={folder.name} anchor={head} onOpen={close}>
            {peek && live.items}
          </LivePeek>
        ) : (
          <Peek folder={folder} rows={rows} anchor={head} row={props.row} onOpen={close} />
        )}
      </Popover>
      <Drawer open={folder.open} under rest={kept && { id: kept.id, list: <ul className="flex flex-col gap-px">{props.row(kept, folder.project === null, step + 1)}</ul> }}>
        {live ? <ul className="flex flex-col"><InCard value>{live.items}</InCard></ul> : <Level entries={entry.entries} parent={folder} depth={depth + 1} project={folder.project} zone={`f:${folder.id}`} {...props} />}
      </Drawer>
    </li>
  );
}

/** A folder's or a split's name in a field, selected to type over; Enter or leaving keeps it, Escape (null) leaves it as it was. */
export function NameField({ name, label, icon, depth = 0, onDone }: { name: string; label: string; icon: ReactNode; depth?: number; onDone: (name: string | null) => void }) {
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
    <div {...stepIn(depth)} className="flex min-h-nav-row items-center gap-2 rounded-row bg-fill ps-2 pe-1.5 text-sm svg:size-icon-md svg:shrink-0">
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

/** A closed folder's chats beside it, most recent first, with a search ready to type in. */
function Peek({ folder, rows, anchor, row, onOpen }: { folder: Folder; rows: SessionRow[]; anchor: React.RefObject<HTMLDivElement | null>; row: LevelProps["row"]; onOpen: () => void }) {
  const [query, setQuery] = useState("");
  const shown = rows.filter((each) => (each.title ?? "").toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <PopoverContent anchor={anchor} side="right" align="center" sideOffset={() => spacingPx() * 4} padded={false} className="flex max-h-96 w-60 flex-col p-1.5">
      <div className="flex h-7.5 shrink-0 items-center gap-2 px-2">
        <Search className="size-icon-sm shrink-0 text-faint-foreground" />
        <input autoFocus value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder={`Search ${folder.name}…`} aria-label={`Search ${folder.name}`} className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-faint-foreground" />
      </div>
      <span aria-hidden className="my-1 h-px shrink-0 bg-border" />
      <ul className="flex min-h-0 flex-col gap-px overflow-y-auto" onClickCapture={onOpen}>
        {shown.map((each) => row(each, true))}
      </ul>
    </PopoverContent>
  );
}

/** "New chat in folder": the next chat started in its project, or with none in its space, goes in it. */
const next = store<{ folder: string; space: string; project: string | null; known: Set<string> } | null>(null);

/** Puts the chat "New chat in folder" started in its folder once Rust lists it; opening another chat forgets it. */
export function useNewChatInFolder(active: string | null, ofRow: Spaces["ofRow"]) {
  const row = useRow(active ?? undefined);
  useEffect(() => {
    const want = next.get();
    if (!want || !active) return;
    if (want.known.has(active)) return next.set(null);
    if (!row || (want.project === null ? ofRow(row) !== want.space : row.project !== want.project)) return;
    next.set(null);
    void putInFolder(want.folder, [row.id]);
  }, [row, active, ofRow]);
}

/** A folder's ⋯ and right-click menu: Rename, New chat in folder, New folder inside, Delete folder (its chats stay). */
function FolderMenuItems({ folder, entry, live }: { folder: Folder; entry: FolderEntry; live: ReturnType<typeof useLive> }) {
  const count = entry.rows.length;
  return (
    <>
      {live?.menu && (
        <>
          {live.menu}
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onClick={() => void pinFolder(folder, folder.pinned ? null : Date.now())}>
        {folder.pinned ? <Unpin /> : <Pin />}
        {folder.pinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      {folder.live && <PinMenuItem place={{ kind: "folder", folder: folder.id, label: folder.name }} />}
      <DropdownMenuItem onClick={() => namingFolder.set(folder.id)}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      {!live && (
        <>
          <DropdownMenuItem
            onClick={() => {
              next.set({ folder: folder.id, space: folder.space, project: folder.project, known: new Set(view.rows?.map((each) => each.id)) });
              newSession(folder.project);
            }}
          >
            <ChatCompose />
            New chat in folder
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              if (!folder.open) openFolder(folder, true);
              void newFolder({ space: folder.space, project: folder.project, parent: folder.id, place: Date.now() }, []);
            }}
          >
            <FolderPlus />
            New folder inside
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => void deleteFolder(folder, entry.entries.flatMap((each) => (each.row ? [each.row.id] : [])))}>
        <Trash />
        {live ? "Remove folder" : "Delete folder"}
      </DropdownMenuItem>
      {live ? <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">{live.gone}</p> : count > 0 && <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">{count === 1 ? "Its chat stays" : `Its ${count} chats stay`}, moved up a level.</p>}
    </>
  );
}

/** New Folder, in a chat's right-click menu and the space's. */
export function NewFolderItem({ onClick }: { onClick: () => void }) {
  return (
    <DropdownMenuItem onClick={onClick}>
      <FolderPlus />
      New folder
    </DropdownMenuItem>
  );
}
