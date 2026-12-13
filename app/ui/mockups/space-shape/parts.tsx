// Mockup only: a space's list drawn with the real sidebar's parts (Group, Level, the folders, the row), laid three ways:
// today's, and with a "Chats" group above or below the projects, every group's rows a step in. And what the real parts
// can't show: the sidebar's column with its top swapped, the branch pill in its branch state, a New chat pill, the
// branch in the title bar and Search in the sidebar's strip. Not the app.
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { Kbd } from "../../src/components/kbd";
import { NavRow } from "../../src/components/nav";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { SidebarPanel } from "../../src/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Branch, Chat, ChatCompose, MagnifyingGlassSearch, Plus } from "../../src/icons";
import { SettingsSlider } from "../../src/icons/sidebar";
import { keysOf } from "../../src/shortcuts";
import { byLastSend } from "../../src/sidebar/drop";
import { type Entry, Level, nest, Rolled } from "../../src/sidebar/folders";
import { Chevron, Group, type Laid, layGroup, QuietRow } from "../../src/sidebar/groups";
import { HIDE_ON_HOVER, SessionRowItem } from "../../src/sidebar/row";
import { ClearLine } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import type { Project } from "../../../shared/rows";
import { FOLDERS, project, rowsInSpace, within } from "./data";

const noop = () => {};

/** The sidebar's column (AppSidebar's, as ../spaces/parts.tsx's Column): `top` where the pill is, the pins, the space's
 *  header and list, the foot. `next`: mid-swipe, the next space's slide coming in, the track two fifths along. */
export function Column({ top, pins, header, foot, children, next }: { top?: ReactNode; pins: ReactNode; header: ReactNode; foot: ReactNode; children: ReactNode; next?: { header: ReactNode; list: ReactNode } }) {
  const slide = (head: ReactNode, list: ReactNode) => (
    <div data-space-active className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4">
      {head}
      <div className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">{list}</div>
    </div>
  );
  return (
    <SidebarPanel>
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div className="sidebar-column col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5">
          {top}
          {pins}
          <div className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip">
            <div className="sidebar-slides flex min-w-0 flex-1">
              <div className={cx("flex h-full w-full", next && "-translate-x-2/5")}>
                {slide(header, children)}
                {next && slide(next.header, next.list)}
              </div>
            </div>
          </div>
          {foot}
        </div>
      </div>
    </SidebarPanel>
  );
}

/** Today's pill with a chat open on a branch (TopPill's markup; the real one needs Git's answer): the branch, Search, the chat's menu. */
export function BranchPill({ branch }: { branch: string }) {
  return (
    <div className="sidebar-pill">
      <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start focus-visible:focus-ring">
        <Branch className="size-icon-xs shrink-0 text-faint-foreground" />
        <span className="min-w-0 flex-1 truncate">{branch}</span>
      </button>
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-me-1">
        <MagnifyingGlassSearch />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Session" className="-me-1.5">
        <SettingsSlider />
      </TooltipIconButton>
    </div>
  );
}

/** The pill as the start: New chat and its ⌘N, in the space showing, with Search a small icon at its end. */
export function NewChatPill() {
  return (
    <div className="sidebar-pill pe-1.5 text-sm text-foreground hover:bg-fill-hover">
      <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start focus-visible:focus-ring">
        <ChatCompose className="size-icon-sm shrink-0" />
        <span className="min-w-0 flex-1 truncate">New chat</span>
        <Kbd>{keysOf("new-session")[0]}</Kbd>
      </button>
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} size="icon-xs" className="text-faint-foreground">
        <MagnifyingGlassSearch />
      </TooltipIconButton>
    </div>
  );
}

/** The open chat's branch in the title bar, quiet, right after its title; a click would open the branch menu. Put beside
 *  the real chat tab's title once it's drawn. */
export function TitleBranch({ branch }: { branch: string }) {
  const [spot, setSpot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const title = document.querySelector('[data-tab-id="chat"] .tab-title')?.closest("button");
      if (!title) return void (frame = requestAnimationFrame(look));
      const span = document.createElement("span");
      span.className = "contents";
      title.after(span);
      setSpot(span);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!spot) return null;
  return createPortal(
    <Tooltip>
      <TooltipTrigger render={<button type="button" className="app-no-drag ms-1.5 flex h-6 min-w-0 shrink cursor-pointer items-center gap-1 rounded-control px-1.5 text-xs text-faint-foreground hover:bg-fill hover:text-muted-foreground focus-visible:focus-ring" />}>
        <Branch className="size-icon-xs shrink-0" />
        <span className="max-w-40 truncate">{branch}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom">Branch</TooltipContent>
    </Tooltip>,
    spot,
  );
}

/** Search in the sidebar's strip after Back and Forward: the titlebar's own Search, which today only shows with the sidebar hidden. */
export function StripSearch() {
  useEffect(() => {
    document.documentElement.classList.add("strip-search");
    const timer = setInterval(() => document.querySelector(".titlebar-search")?.removeAttribute("inert"), 200);
    return () => clearInterval(timer);
  }, []);
  return null;
}

export type Layout = "today" | "first" | "last";

type ListProps = {
  space: string;
  projects: { id: string; open: boolean }[];
  active: string | null;
  layout: Layout;
  /** The Chats group open. */
  chatsOpen?: boolean;
  /** The quiet New chat row on top (gone where the pill starts chats). */
  newRow?: boolean;
  /** A chat left out, as if it weren't in the space. */
  skip?: string;
  /** A loose chat held over this project's chats, dimmed where it was lifted from. */
  drag?: { chat: string; over: string; held: ReactNode };
  /** The space's chats, if not the first round's. */
  rows?: SessionRow[];
  /** The pinned section, between New chat and the Clear line. */
  pinned?: ReactNode;
  /** Typed in a filter: only the chats whose title holds it, every group open, nothing else; `after` under them. */
  query?: string;
  after?: ReactNode;
};

/** "Chats": the loose chats and their folders, a group built as a project's: the Chat mark where the badge goes, the
 *  name, the count, and pointed at, the chevron and + (a new chat with no project); no "…", as it has nothing to hold. */
function ChatsGroup({ laid, active, children }: { laid: Laid; active: string | null; children: ReactNode }) {
  const { rows, open, more } = laid;
  return (
    <section className="flex flex-col gap-px" data-group-id="chats">
      <div className="group/row relative">
        <NavRow aria-expanded={open} className="group-hover/row:pe-8 group-has-data-popup-open/row:pe-8 group-has-focus-visible/row:pe-8">
          <Chat aria-hidden className="size-icon-md shrink-0" />
          <span className="min-w-0 truncate text-xs font-semibold">Chats</span>
          <Chevron open={open} />
          <span className="flex-1" />
          <span className={cx("me-0.5 flex shrink-0 items-center gap-1", HIDE_ON_HOVER)}>
            <span className="text-2xs text-faint-foreground">{rows.length || ""}</span>
            {!open && <Rolled rows={rows} active={active} />}
          </span>
        </NavRow>
        <RowActionsSlot thread className="end-1">
          <Tooltip>
            <TooltipTrigger render={<RowAction thread aria-label="New chat" />}>
              <Plus />
            </TooltipTrigger>
            <TooltipContent side="bottom">New chat, no project</TooltipContent>
          </Tooltip>
        </RowActionsSlot>
      </div>
      {laid.entries.length > 0 && children}
      {more > 0 && <NavRow className="text-xs text-faint-foreground hover:text-foreground">{more} more</NavRow>}
    </section>
  );
}

/** The real row, `active` the chat open; the one a drag lifted dimmed. */
const rowOf = (active: string | null, lifted?: string) =>
  function row(each: SessionRow, badged: boolean, indent?: boolean) {
    const item = <SessionRowItem key={each.id} row={each} project={each.project ? project(each.project) : undefined} active={each.id === active} badged={badged} indent={indent} onOpen={noop} onRename={noop} />;
    return each.id === lifted ? (
      <div key={each.id} className="opacity-40">
        {item}
      </div>
    ) : (
      item
    );
  };

const CHATS = { id: "chats", name: "Chats" } as Project;

/** A space's list as Slide lays it (slide.tsx): New chat, the favourites over the Clear line, then today the loose chats
 *  unheaded and each project a group; or Chats as a group above (`first`) or below (`last`) the projects, every group's
 *  rows a step in to its name. A drop does nothing: the drawing's zones are inert. */
export function SpaceList({ space, projects, active, layout, chatsOpen = true, newRow = true, skip, drag, rows: given, pinned, query, after }: ListProps) {
  const find = query?.toLowerCase();
  const rows = (given ?? rowsInSpace(space)).filter((each) => each.id !== skip && !each.pinned && (!find || each.title.toLowerCase().includes(find))).toSorted(byLastSend);
  // Filtered, a folder shows only while it holds a match.
  const nested = (id: string | null): Entry[] => nest(rows.filter((each) => each.project === id), FOLDERS, within, space, id).filter((each) => !find || each.row || each.rows.length > 0);
  const loose = nested(null);
  const groups = projects
    .filter((each) => !find || rows.some((row) => row.project === each.id))
    .map((each) => layGroup(project(each.id), rows.filter((row) => row.project === each.id), nested(each.id), each.open || Boolean(find), active, []));
  const level = { space, active, row: rowOf(active, drag?.chat), drop: () => ({}) };
  const depth = layout === "today" ? 0 : 1;
  const laidChats = layGroup(CHATS, rows.filter((each) => !each.project), loose, chatsOpen, active, []);
  const chats = layout !== "today" && loose.length > 0 && (
    <ChatsGroup laid={laidChats} active={active}>
      <Level entries={laidChats.entries} parent={null} depth={1} project={null} zone="loose" {...level} />
    </ChatsGroup>
  );
  return (
    <>
      {newRow && !find && <QuietRow onClick={noop}>New chat</QuietRow>}
      {!find && <ul className="sidebar-drop flex min-h-2 shrink-0 flex-col gap-px">{pinned}</ul>}
      {!find && <ClearLine rows={rows} />}
      {layout === "today" && <Level entries={loose} parent={null} depth={0} project={null} zone="loose" className="min-h-2 shrink-0 pb-2" {...level} />}
      <div className={cx("flex flex-col gap-2 pb-2", depth > 0 && "step-in")}>
        {layout === "first" && chats}
        {groups.map((laid) => (
          <Group key={laid.project.id} laid={laid} space={space} active={active}>
            <div className="relative">
              <Level entries={laid.entries} parent={null} depth={depth} project={laid.project.id} zone={`g:${laid.project.id}`} {...level} />
              {drag?.over === laid.project.id && (
                <>
                  <span aria-hidden className="drop-anchor absolute start-0 top-1/2 h-0 w-3/4" />
                  {drag.held}
                </>
              )}
            </div>
          </Group>
        ))}
        {layout === "last" && chats}
        {!find && <QuietRow onClick={noop}>Add project</QuietRow>}
        {after}
      </div>
      <div aria-hidden className="min-h-8 flex-1" />
    </>
  );
}
