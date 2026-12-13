import { type ReactNode, useEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useDaemon, view } from "../daemon";
import { newSession } from "../home/start";
import { ChatCompose, DotsHorizontal, Folder as FolderIcon, FolderOpen, FolderPlus, Pencil, Pin, Search, Trash, Unpin } from "../icons";
import { store } from "../onboarding/api";
import { LiveIcon, useLive } from "./live";
import { byLastSend, type DropZone, FOLDER_DRAG, heldFolder, litFolder, placeOf } from "./drop";
import { FOLDER, nextMove } from "./motion";
import { PinMenuItem } from "./pin-menu";
import { HIDE_ON_HOVER, PinAction, SidebarMark, stepIn } from "./row";
import { deleteFolder, editFolder, namingFolder, newFolder, putInFolder } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

/*
 * Folders of chats in a space's lists, as Arc's: open, their chats a step in; closed, only the open chat shows and
 * what's hidden rolls into one mark; rested on while closed, their chats beside them with a search. Rust keeps them
 * (shared/spaces.ts); these show them and ask for changes.
 */

/** A list's chat, or a folder with what's in it (`rows`: every chat inside, however deep). */
export type Entry = { row: SessionRow; folder?: undefined } | { folder: Folder; entries: Entry[]; rows: SessionRow[]; row?: undefined };

const keyOf = (entry: Entry) => (entry.row ? placeOf(entry.row) : entry.folder.place);
const deep = (entries: Entry[]): SessionRow[] => entries.flatMap((each) => (each.row ? [each.row] : each.rows));

/** `rows` of one list (`project`'s group in `space`, null: its loose list) with its folders, nested, each level newest first. */
export function nest(rows: SessionRow[], folders: Folder[], within: (row: SessionRow) => string | null, space: string, project: string | null): Entry[] {
  const here = folders.filter((each) => each.space === space && each.project === project);
  const ids = new Set(here.map((each) => each.id));
  const at = (id: string | null) => (id && ids.has(id) ? id : null);
  const level = (parent: string | null): Entry[] =>
    [
      ...here.filter((each) => at(each.parent) === parent).map((folder): Entry => {
        const entries = level(folder.id);
        return { folder, entries, rows: deep(entries).toSorted(byLastSend) };
      }),
      ...rows.filter((row) => at(within(row)) === parent).map((row): Entry => ({ row })),
    ].sort((a, b) => keyOf(b) - keyOf(a));
  return level(null);
}

export type FolderEntry = Extract<Entry, { folder: Folder }>;

/** `entries` without their pinned folders, however deep: those go to `out`, for the pinned section. */
export function pluck(entries: Entry[], out: FolderEntry[]): Entry[] {
  return entries.flatMap((each): Entry[] => {
    if (each.row) return [each];
    const inner = pluck(each.entries, out);
    const kept = { ...each, entries: inner, rows: deep(inner).toSorted(byLastSend) };
    if (!each.folder.pinned) return [kept];
    out.push(kept);
    return [];
  });
}

/** Pins a folder at `at` (its order among the pinned, high first), or with null unpins it. */
export const pinFolder = (folder: Folder, at: number | null) => editFolder(folder.id, { pinned: at });

/** The entry is, or holds, the chat `id`. */
export const holds = (entry: Entry, id: string | null) => (entry.row ? entry.row.id === id : entry.rows.some((each) => each.id === id));

/** The chats showing, top to bottom: an open folder's, and of a closed one only the open chat. */
export const visible = (entries: Entry[], active: string | null): SessionRow[] =>
  entries.flatMap((each) => (each.row ? [each.row] : each.folder.open ? visible(each.entries, active) : each.rows.filter((row) => row.id === active)));

/** What's hidden in a closed folder or group, rolled into one mark: what waits on you first, else a spinner. */
export function Rolled({ rows, active }: { rows: SessionRow[]; active: string | null }) {
  const hidden = rows.filter((each) => each.id !== active);
  const top = ["needs", "amber", "working", "unread"].map((mark) => hidden.find((each) => each.mark === mark)).find(Boolean);
  return top ? <SidebarMark mark={top.mark} label={`${hidden.length} hidden`} row={top} /> : null;
}

export type LevelProps = {
  space: string;
  /** The group's project; null: the loose list. */
  project: string | null;
  active: string | null;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode;
  drop: DropZone;
  /** The list's own drop zone, for its top level. */
  zone: string;
};

/** One level of a list, a drop zone of its own: its chats and folders, `depth` steps in (a group's top one, each folder one more). */
export function Level({ entries, parent, depth, className, ...props }: LevelProps & { entries: Entry[]; parent: Folder | null; depth: number; className?: string }) {
  const { project, space, drop } = props;
  const rows = entries.flatMap((each) => (each.row ? [each.row] : []));
  const takes = (row: SessionRow) => row.project === project;
  return (
    <ul {...drop(parent ? `f:${parent.id}` : props.zone, rows, false, takes, { parent, entries, space, project })} data-indent={depth || undefined} className={cx("sidebar-drop flex flex-col gap-px", className)}>
      {entries.map((each) => (each.row ? props.row(each.row, false, depth) : <FolderItem key={each.folder.id} entry={each} depth={depth} {...props} />))}
    </ul>
  );
}

/** A folder's row and what's in it; pinned, in the pinned section, its Unpin shows as a chat's does. */
export function FolderItem({ entry, depth, ...props }: LevelProps & { entry: FolderEntry; depth: number }) {
  const { folder, rows } = entry;
  const { active } = props;
  const naming = namingFolder.use() === folder.id;
  const lit = litFolder.use() === folder.id;
  const [peek, setPeek] = useState(false);
  // Clicked closed, it doesn't peek till the pointer leaves and comes back.
  const quiet = useRef(false);
  const head = useRef<HTMLDivElement>(null);
  const toggle = () => {
    nextMove.how = folder.open ? (rows.some((each) => each.id === active) ? FOLDER.closeOnOpenChat() : FOLDER.close()) : FOLDER.open();
    quiet.current = folder.open;
    setPeek(false);
    void editFolder(folder.id, { open: !folder.open });
  };
  const live = useLive(folder, rows, props.row, depth + 1);
  const menu = <FolderMenuItems folder={folder} entry={entry} live={live} />;
  const icon = folder.live ? <LiveIcon live={folder.live} open={folder.open} /> : folder.open ? <FolderOpen className="text-muted-foreground" /> : <FolderIcon className="text-muted-foreground" />;
  const closedRow = !folder.open && rows.find((each) => each.id === active);
  return (
    <li data-folder-id={folder.id} data-live={live ? "" : undefined} className="flex flex-col gap-px">
      <Popover open={peek && !folder.open && !live} onOpenChange={(next, details) => (next && (details.reason !== "trigger-hover" || folder.open || quiet.current) ? details.cancel() : setPeek(next))}>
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
                      Object.assign(heldFolder, { id: folder.id, space: folder.space, project: folder.project, place: folder.place, pinned: Boolean(folder.pinned) });
                    }}
                    onPointerLeave={() => (quiet.current = false)}
                    className="group/row relative"
                  />
                }
              />
            }
          >
            {naming ? (
              <NameField folder={folder} depth={depth} />
            ) : (
              <Tooltip disabled={!live?.tip}>
                <TooltipTrigger
                  render={
                    <NavRow
                      aria-expanded={folder.open}
                      onClick={(event) => {
                        // Not to the popover: a click there would count as opening it and keep hover from ever doing so.
                        event.stopPropagation();
                        toggle();
                      }}
                      {...stepIn(depth)}
                      className={cx(folder.pinned ? "group-hover/row:pe-15 group-has-data-popup-open/row:pe-15" : "group-hover/row:pe-8 group-has-data-popup-open/row:pe-8", lit && "bg-fill-active ring-2 ring-link ring-inset")}
                    />
                  }
                >
                  {icon}
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  {(!folder.open || Boolean(live?.count)) && (
                    <span className={cx("me-0.5 flex shrink-0 items-center gap-1 empty:hidden", HIDE_ON_HOVER)}>
                      {Boolean(live?.count) && <span className="text-2xs text-faint-foreground">{live!.count}</span>}
                      {!folder.open && <Rolled rows={rows} active={active} />}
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
        <Peek folder={folder} rows={rows} anchor={head} row={props.row} onOpen={() => setPeek(false)} />
      </Popover>
      {folder.open && live ? (
        <ul className="flex flex-col gap-px">{live.items}</ul>
      ) : folder.open ? (
        <Level entries={entry.entries} parent={folder} depth={depth + 1} {...props} />
      ) : (
        closedRow && <ul className="flex flex-col gap-px">{props.row(closedRow, false, depth + 1)}</ul>
      )}
    </li>
  );
}

/** A folder's name in a field, selected to type over; Enter or leaving keeps it, Escape leaves it as it was. */
function NameField({ folder, depth }: { folder: Folder; depth: number }) {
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
    namingFolder.set(null);
    if (name && name !== folder.name) void editFolder(folder.id, { name });
  };
  return (
    <div {...stepIn(depth)} className="flex min-h-nav-row items-center gap-2 rounded-row bg-fill ps-2 pe-1.5 text-sm svg:size-icon-md svg:shrink-0">
      <FolderOpen className="text-muted-foreground" />
      <input
        ref={field}
        defaultValue={folder.name}
        spellCheck={false}
        aria-label="Name the folder"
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

/** "New chat in folder": the next chat started in its project goes in it. */
const next = store<{ folder: string; project: string | null; known: Set<string> } | null>(null);

/** Puts the chat "New chat in folder" started in its folder once Rust lists it; opening another chat forgets it. */
export function useNewChatInFolder(active: string | null) {
  const { rows } = useDaemon();
  useEffect(() => {
    const want = next.get();
    if (!want || !active) return;
    if (want.known.has(active)) return next.set(null);
    const made = rows?.find((each) => each.id === active && each.project === want.project);
    if (!made) return;
    next.set(null);
    void putInFolder(want.folder, [made.id]);
  }, [rows, active]);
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
      <PinMenuItem place={{ kind: "folder", folder: folder.id, label: folder.name }} />
      <DropdownMenuItem onClick={() => namingFolder.set(folder.id)}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      {!live && (
        <>
          <DropdownMenuItem
            onClick={() => {
              next.set({ folder: folder.id, project: folder.project, known: new Set(view.rows?.map((each) => each.id)) });
              newSession(folder.project);
            }}
          >
            <ChatCompose />
            New chat in folder
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              if (!folder.open) void editFolder(folder.id, { open: true });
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
