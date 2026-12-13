// Mockup only: what a space's list holds that the real sidebar has no part for yet, drawn with the kit and the real row:
// folders of chats (open, closed with the open chat peeking out, being named, lit as a drop, with their hover list and
// menu), a project's group, a drag's insertion bar and what it holds, and a chat's menu with what's added to it. Not the app.
import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { cx } from "../../src/components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { Popover, PopoverContent } from "../../src/components/popover";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { ChatCompose, ChevronDown, DotsHorizontal, ExternalLink, Folder, FolderOpen, FolderPlus, Pencil, Plus, Search, Trash } from "../../src/icons";
import { RowMenuItems } from "../../src/sidebar/menu";
import { HIDE_ON_HOVER, ProjectBadge, SessionRowItem, SidebarMark } from "../../src/sidebar/row";
import type { SessionRow } from "../../src/sidebar/words";
import type { Project } from "../../../shared/rows";
import { ACTIVE, projectOf } from "./fake";

const noop = () => {};
export const badgeOf = (project: Project) => <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />;

/** A chat's row, the real one; `indent` in a folder, `badged` with its project's badge (a loose chat's: the Chat mark),
 *  `space` badged with the space it's in instead, as the Inbox shows; `menu` its right-click menu in place of the live
 *  one's; `dim` the row a drag lifted. */
export function Row({ row, badged = false, indent = false, space, menu, dim = false }: { row: SessionRow; badged?: boolean; indent?: boolean; space?: Project; menu?: ReactNode; dim?: boolean }) {
  const item = <SessionRowItem row={row} project={space ?? (row.project ? projectOf(row.project) : undefined)} active={row.id === ACTIVE} badged={badged || Boolean(space)} indent={indent} menu={menu} onOpen={noop} onRename={noop} />;
  return dim ? <div className="opacity-40">{item}</div> : item;
}

/** Opens the real right-click menu of the row `id`, once it's drawn, as a right-click at its middle would. */
export function RightClick({ id }: { id: string }) {
  useEffect(() => {
    const timer = setTimeout(() => {
      const row = document.querySelector(`[data-row-id="${id}"]`);
      if (!row) return;
      const box = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
    }, 700);
    return () => clearTimeout(timer);
  }, [id]);
  return null;
}

/** A chat's right-click menu: what's new first (New Folder, Open in New Window), then the real menu's items. */
export function ChatMenu({ row, first }: { row: SessionRow; first: ReactNode }) {
  return (
    <>
      {first}
      <DropdownMenuSeparator />
      <RowMenuItems row={row} project={row.project ? projectOf(row.project) : undefined} onRename={noop} />
    </>
  );
}

/** What's hidden in a closed folder or group, rolled into its row as one mark: what waits on you, else a spinner. */
function Rolled({ rows }: { rows: SessionRow[] }) {
  const hidden = rows.filter((each) => each.id !== ACTIVE);
  const top = ["needs", "amber", "working", "unread"].map((mark) => hidden.find((each) => each.mark === mark)).find(Boolean);
  return top ? <SidebarMark mark={top.mark} label={`${hidden.length} hidden`} row={top} /> : null;
}

/** Pointed at, a folder's or group's chevron: down open, right closed. */
function Chevron({ open }: { open: boolean }) {
  return <ChevronDown className={cx("size-icon-xs! text-faint-foreground opacity-0 transition-all group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 motion-reduce:transition-none", !open && "-rotate-90")} />;
}

/** A row's "…", its menu open when `open`. */
function More({ label, open, children }: { label: string; open: boolean; children: ReactNode }) {
  return (
    <DropdownMenu modal={false} open={open || undefined}>
      <DropdownMenuTrigger render={<RowAction thread aria-label={`${label} actions`} />}>
        <DotsHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a drag holds, lifted up and right of the pointer, clear of the target (marked drop-anchor) it would land on. */
export function Held({ children }: { children: ReactNode }) {
  return createPortal(<span className="row-held pointer-events-none fixed z-popup flex max-w-48 items-center gap-1.5 rounded-control bg-popover px-2 py-1 text-xs shadow-overlay">{children}</span>, document.body);
}

/** Where a dragged chat would land: the real drop line (sidebar-drop's), a step in when inside a folder; what's held beside. */
export function InsertBar({ indent = false, held }: { indent?: boolean; held?: ReactNode }) {
  return (
    <li aria-hidden className="relative h-0">
      <span className={cx("absolute -top-px end-2.5 h-0.5 rounded-capsule bg-link", indent ? "start-8" : "start-2.5", Boolean(held) && "drop-anchor")} />
      {held}
    </li>
  );
}

type FolderProps = {
  name: string;
  open: boolean;
  rows: SessionRow[];
  badged?: boolean;
  /** Just made: its name in a field, selected, to type over. */
  naming?: boolean;
  /** A chat held over its middle: it would drop in. */
  lit?: boolean;
  /** Rested on while closed: its chats in a list beside it. */
  peek?: boolean;
  menu?: ReactNode;
  menuOpen?: boolean;
  /** Drawn over its row: what a drag holds. */
  held?: ReactNode;
  /** Mid-drag, the drop line before its chat at `at`. */
  insert?: { at: number; bar: ReactNode };
  /** A live folder: its icon carries `mark`, its row a quiet `count`, `tip` shows on resting (here held open), and `items`
   *  are its own rows in place of `rows`'. */
  live?: { mark: ReactNode; count: number; tip?: string; items?: ReactNode };
};

/** A folder of chats: its icon and name; open, its chats under it a step in; closed, only the open chat peeks out, and
 *  what's hidden rolls into one mark on its row. */
export function FolderRow({ name, open, rows, badged = false, naming = false, lit = false, peek = false, menu, menuOpen = false, held, insert, live }: FolderProps) {
  const shown = open ? rows : rows.filter((each) => each.id === ACTIVE);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => void (naming && setTimeout(() => field.current?.select(), 300)), [naming]);
  const plain = open ? <FolderOpen className="text-muted-foreground" /> : <Folder className="text-muted-foreground" />;
  const icon = live ? <LiveIcon folder={plain} mark={live.mark} /> : plain;
  return (
    <li className="flex flex-col gap-px">
      <div ref={box} className="group/row relative">
        {naming ? (
          <div className="flex min-h-nav-row items-center gap-2 rounded-row bg-fill ps-2 pe-1.5 text-sm svg:size-icon-md svg:shrink-0">
            {icon}
            <input ref={field} defaultValue={name} spellCheck={false} aria-label="Name the folder" className="h-full min-w-0 flex-1 bg-transparent outline-none" />
          </div>
        ) : (
          <Tip words={live?.tip}>
            <NavRow aria-expanded={open} className={cx(Boolean(menu) && "group-hover/row:pe-8 group-has-data-popup-open/row:pe-8", lit && "drop-anchor bg-fill-active ring-2 ring-link ring-inset", live?.tip && "bg-fill")}>
              {icon}
              <span className="min-w-0 truncate">{name}</span>
              <Chevron open={open} />
              <span className="flex-1" />
              {(!open || Boolean(live?.count)) && (
                <span className={cx("me-0.5 flex shrink-0 items-center gap-1 empty:hidden", Boolean(menu) && HIDE_ON_HOVER)}>
                  {Boolean(live?.count) && <span className="text-2xs text-faint-foreground">{live!.count}</span>}
                  {!open && <Rolled rows={rows} />}
                </span>
              )}
            </NavRow>
          </Tip>
        )}
        {menu && (
          <RowActionsSlot thread className="end-1">
            <More label={name} open={menuOpen}>
              {menu}
            </More>
          </RowActionsSlot>
        )}
        {held}
      </div>
      {open && live?.items ? <ul className="flex flex-col gap-px">{live.items}</ul> : shown.length > 0 && (
        <ul className="flex flex-col gap-px">
          {shown.map((each, at) => (
            <span key={each.id} className="contents">
              {insert?.at === at && insert.bar}
              <Row row={each} badged={badged} indent />
            </span>
          ))}
        </ul>
      )}
      {peek && (
        <Popover open>
          <PopoverContent anchor={box} side="right" align="start" alignOffset={() => -spacingPx() * 1.5} sideOffset={() => spacingPx() * 4} padded={false} className="flex w-60 flex-col p-1.5">
            <div className="flex h-7.5 items-center gap-2 px-2">
              <Search className="size-icon-sm shrink-0 text-faint-foreground" />
              <input autoFocus placeholder={`Search ${name}…`} aria-label={`Search ${name}`} className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-faint-foreground" />
            </div>
            <span aria-hidden className="my-1 h-px bg-border" />
            <ul className="flex flex-col gap-px">
              {rows.map((each) => (
                <Row key={each.id} row={each} badged />
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
    </li>
  );
}

/** A live folder's icon: the folder, a corner cut away (mockup.css's live-cut), and its small mark (sized size-2.5) in the corner. */
function LiveIcon({ folder, mark }: { folder: ReactNode; mark: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      <span className="live-cut flex">{folder}</span>
      <span className="absolute -end-0.5 -bottom-0.5 flex text-muted-foreground">{mark}</span>
    </span>
  );
}

/** A tooltip held open on what it wraps, as resting on it shows; nothing when no `words`. */
function Tip({ words, children }: { words?: string; children: ReactNode }) {
  if (!words) return children;
  return (
    <Tooltip open>
      <TooltipTrigger render={<div className="flex" />}>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={() => spacingPx() * 3}>{words}</TooltipContent>
    </Tooltip>
  );
}

/** A folder's "…": its name, a chat or folder inside it, its chats in a window, and Delete, which keeps the chats. */
export function FolderMenuItems({ count }: { count: number }) {
  return (
    <>
      <DropdownMenuItem>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ChatCompose />
        New chat in folder
      </DropdownMenuItem>
      <DropdownMenuItem>
        <FolderPlus />
        New folder inside
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ExternalLink />
        Open all in new window
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <Trash />
        Delete folder
      </DropdownMenuItem>
      <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">Its {count} chats stay, moved up a level.</p>
    </>
  );
}

/** A project's group in a space: its header (badge, name, how many chats it holds, and pointed at, + and "…"), then its
 *  chats, ending in "N more" where some are left out; closed, only the open chat, and what's hidden rolled into one mark.
 *  `held`: being dragged, its header dimmed. */
export function Group({ project, rows, open, more = 0, menu, menuOpen = false, held = false, children }: { project: Project; rows: SessionRow[]; open: boolean; more?: number; menu?: ReactNode; menuOpen?: boolean; held?: boolean; children?: ReactNode }) {
  const peeking = !open && rows.find((each) => each.id === ACTIVE);
  return (
    <section className="flex flex-col gap-px">
      <div className={cx("group/row relative", held && "opacity-40")}>
        <NavRow aria-expanded={open} className="group-hover/row:pe-15 group-has-data-popup-open/row:pe-15 group-has-focus-visible/row:pe-15">
          {badgeOf(project)}
          <span className="min-w-0 truncate text-xs font-semibold">{project.name}</span>
          <Chevron open={open} />
          <span className="flex-1" />
          <span className={cx("me-0.5 flex shrink-0 items-center gap-1", HIDE_ON_HOVER)}>
            <span className="text-2xs text-faint-foreground">{rows.length}</span>
            {!open && <Rolled rows={rows} />}
          </span>
        </NavRow>
        <RowActionsSlot thread className="end-1">
          <Tooltip>
            <TooltipTrigger render={<RowAction thread aria-label={`New chat in ${project.name}`} />}>
              <Plus />
            </TooltipTrigger>
            <TooltipContent side="bottom">New chat in {project.name}</TooltipContent>
          </Tooltip>
          <More label={project.name} open={menuOpen}>
            {menu}
          </More>
        </RowActionsSlot>
      </div>
      {(open || peeking) && (
        <ul className="flex flex-col gap-px">
          {open ? children : <Row row={peeking as SessionRow} />}
          {open && more > 0 && (
            <li>
              <NavRow className="text-xs text-faint-foreground">{more} more</NavRow>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
