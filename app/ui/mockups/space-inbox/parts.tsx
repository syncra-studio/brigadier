// Mockup only: a space's list drawn with the real sidebar's parts (lay, Group, Level, the folders, the row, ClearLine,
// SectionLabel), laid the ways the drawings compare: Projects as today, the space's chats by state as the Inbox slide
// lays them, a Needs you shelf over the groups, the live ones over the groups, and the view switch, the Quiet header's
// Clear, a group's Clear and the space menu's. Not the app.
import type { ReactNode } from "react";

import { cx } from "../../src/components/cx";
import { Kbd } from "../../src/components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { RowAction } from "../../src/components/row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Archive, Check, ChevronDown, Clock, DotsHorizontal, Pencil, Plus } from "../../src/icons";
import { ArrowDown, Pin, Tray } from "../../src/icons/sidebar";
import { keysOf, pressOf } from "../../src/shortcuts";
import type { DropZone } from "../../src/sidebar/drop";
import { FolderItem, Level } from "../../src/sidebar/folders";
import { Chevron, type Laid, LaidGroup, QuietRow } from "../../src/sidebar/groups";
import { HIDE_ON_HOVER, ProjectBadge, SessionRowItem, stepIn } from "../../src/sidebar/row";
import { lay } from "../../src/sidebar/slide";
import { ClearLine, finished, SectionLabel, type Space } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import { needsYou } from "../../../shared/rows";
import { project, SEEN } from "./data";

const noop = () => {};
const drop: DropZone = () => ({});
/** The view switch's key: free in shortcuts.json and Electron's menu roles (Ctrl+Shift+I opens the dev tools off macOS). */
export const VIEW_KEY = pressOf("CmdOrCtrl+Shift+J");

/** The real row; `badge` gives each the Inbox slide's space badge in place of its project's. `lit`: just moved, once. */
export function rowsOf(active: string | null, { badge, lit, swap }: { badge?: (each: SessionRow) => { name: string; icon?: string | null; colour?: number | null }; lit?: string; swap?: SessionRow } = {}) {
  return function row(given: SessionRow, badged: boolean, indent?: number) {
    const each = swap?.id === given.id ? swap : given;
    const item = <SessionRowItem key={each.id} row={each} project={each.project ? project(each.project) : undefined} active={each.id === active} badged={badged} indent={indent} badge={badge?.(each)} onOpen={noop} onRename={noop} />;
    return each.id === lit ? (
      <div key={each.id} className="rounded-row bg-fill-active">
        {item}
      </div>
    ) : (
      item
    );
  };
}
type RowFn = ReturnType<typeof rowsOf>;

/** The pinned, under New chat, as Slide draws them: chats, whole projects and folders. */
function PinnedList({ laid, space, active, row }: { laid: ReturnType<typeof lay>; space: string; active: string | null; row: RowFn }) {
  return (
    <ul className={cx("sidebar-drop flex shrink-0 flex-col gap-px", laid.pinned.length === 0 && "min-h-2")}>
      {laid.pinned.map((item) =>
        "row" in item ? (
          row(item.row, true)
        ) : "group" in item ? (
          <LaidGroup key={item.id} laid={item.group} className="not-first:mt-2 not-last:mb-2" space={space} active={active} row={row} drop={drop} />
        ) : (
          <FolderItem key={item.id} entry={item.folder} depth={0} space={space} project={item.folder.folder.project} active={active} row={row} drop={drop} zone={`f:${item.id}`} />
        ),
      )}
    </ul>
  );
}

/** A project group pointed at, with Clear before its + and "…": how many it would clear in its tip, or asking in place. */
function ClearingGroup({ laid, space, active, row, asking }: { laid: Laid; space: string; active: string | null; row: RowFn; asking: boolean }) {
  const done = laid.rows.filter(finished).length;
  const name = laid.project!.name;
  return (
    <section className="flex flex-col gap-px" data-group-id={laid.key}>
      {asking ? (
        <div role="group" aria-label={`Clear ${name}'s finished chats`} className="flex min-h-nav-row items-center gap-1 rounded-row bg-fill ps-2 pe-1.5 text-2xs text-muted-foreground">
          <ProjectBadge id={laid.project!.id} name={name} colour={laid.project!.colour} />
          <span className="ms-1 min-w-0 flex-1 truncate">Clear {done} finished?</span>
          <button type="button" className="sidebar-clear-answer">
            Cancel
          </button>
          <button type="button" className="sidebar-clear-answer text-foreground">
            Clear
          </button>
        </div>
      ) : (
        <div className="relative">
          <NavRow aria-expanded className="bg-fill pe-22">
            <ProjectBadge id={laid.project!.id} name={name} colour={laid.project!.colour} />
            <span className="min-w-0 truncate text-xs font-semibold">{name}</span>
            <ChevronDown className="size-icon-xs! text-faint-foreground" />
          </NavRow>
          <div className="absolute inset-y-0 end-1 flex items-center gap-1.5">
            <Tooltip open>
              <TooltipTrigger render={<RowAction thread aria-label={`Clear ${done} finished`} />}>
                <ArrowDown />
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Clear {done} finished
              </TooltipContent>
            </Tooltip>
            <RowAction thread aria-label={`New chat in ${name}`}>
              <Plus />
            </RowAction>
            <RowAction thread aria-label={`${name} actions`}>
              <DotsHorizontal />
            </RowAction>
          </div>
        </div>
      )}
      <Level entries={laid.entries} parent={null} depth={1} project={laid.project!.id} zone={`g:${laid.key}`} space={space} active={active} row={row} drop={drop} />
      {laid.more > 0 && (
        <NavRow className="text-xs text-faint-foreground hover:text-foreground" {...stepIn(1)}>
          {laid.more} more
        </NavRow>
      )}
    </section>
  );
}

/** The groups, Chats first, then Add project; `clearing`: that group pointed at with its Clear, or (`asking`) asking. */
function GroupList({ groups, space, active, row, clearing, asking = false }: { groups: Laid[]; space: string; active: string | null; row: RowFn; clearing?: string; asking?: boolean }) {
  return (
    <div className="sidebar-drop flex flex-col gap-2 pb-2">
      {groups.map((laid) =>
        laid.key === clearing ? <ClearingGroup key={laid.key} laid={laid} space={space} active={active} row={row} asking={asking} /> : <LaidGroup key={laid.key} laid={laid} space={space} active={active} row={row} drop={drop} />,
      )}
      <QuietRow onClick={noop}>Add project</QuietRow>
    </div>
  );
}

/**
 * The Projects view, Slide's own: New chat, the pinned, `line` (today's Clear line, the view switch, a hairline), `shelf`
 * over the groups, then the groups. `rest`: only these chats in the groups (the live ones taken up over them).
 */
export function ProjectsList({ space, active, line, shelf, rest, clearing, asking }: { space: Space; active: string | null; line: ReactNode; shelf?: ReactNode; rest?: (each: SessionRow) => boolean; clearing?: string; asking?: boolean }) {
  const row = rowsOf(active);
  const laid = lay(space, active, [], SEEN);
  const groups = rest ? lay({ ...space, rows: space.rows.filter((each) => each.pinned || rest(each)) }, active, [], SEEN).groups : laid.groups;
  return (
    <>
      <QuietRow onClick={noop}>New chat</QuietRow>
      <PinnedList laid={laid} space={space.id} active={active} row={row} />
      {line}
      {shelf}
      <GroupList groups={groups} space={space.id} active={active} row={row} clearing={clearing} asking={asking} />
      <div aria-hidden className="min-h-8 flex-1" />
    </>
  );
}

export { ClearLine };

/** Where the pinned end: a plain hairline, the Clear line's without its Clear. */
export function Hairline() {
  return (
    <div aria-hidden className="my-2.5 flex h-4 shrink-0 items-center px-2.5">
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The switch between a space's two views, on the line under the pinned: Projects or Inbox, the one showing filled; a
 *  dot on Inbox while something there needs you. `tip`: its tooltip showing, with its key. */
export function ViewSwitch({ view, dot = false, tip = false }: { view: "projects" | "inbox"; dot?: boolean; tip?: boolean }) {
  const tab = (name: string, on: boolean, end?: ReactNode) => (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      className={cx("flex h-5 cursor-pointer items-center gap-1 rounded-sm px-1.5 text-2xs transition-colors focus-visible:focus-ring", on ? "bg-fill text-foreground" : "text-faint-foreground hover:bg-fill-hover hover:text-foreground")}
    >
      {name}
      {end}
    </button>
  );
  const inbox = tab("Inbox", view === "inbox", dot && view !== "inbox" && <span aria-hidden className="size-1.5 rounded-capsule bg-link" />);
  return (
    <div className="my-2 flex h-5 shrink-0 items-center gap-2 ps-2.5 pe-0.5">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <div role="tablist" aria-label="Show the space" className="flex items-center gap-0.5">
        {tab("Projects", view === "projects")}
        {tip ? (
          <Tooltip open>
            <TooltipTrigger render={<span className="flex" />}>{inbox}</TooltipTrigger>
            <TooltipContent side="bottom">
              By what needs you
              <Kbd>{VIEW_KEY}</Kbd>
            </TooltipContent>
          </Tooltip>
        ) : (
          inbox
        )}
      </div>
    </div>
  );
}

/** A section's name as the Inbox slide's, with its count; `end` at its end. `closed`: folded, its chevron right. */
function StateHeader({ title, count, end, closed }: { title: string; count: number; end?: ReactNode; closed?: boolean }) {
  return (
    <div className="flex min-h-6 items-end pe-1.5">
      <SectionLabel>
        <span className="flex items-center gap-1">
          {title}
          <span className="font-normal tracking-normal">{count}</span>
          {closed !== undefined && <ChevronDown className={cx("size-3 text-faint-foreground", closed && "-rotate-90")} />}
        </span>
      </SectionLabel>
      <span className="flex-1" />
      {end}
    </div>
  );
}

export type ClearState = "rest" | "hover" | "ask";

/** Quiet's Clear, at its header's end: the Clear line's, saying how many on hover and asking in its place first. */
function QuietClear({ rows, state }: { rows: SessionRow[]; state: ClearState }) {
  const done = rows.filter(finished);
  return (
    <button type="button" aria-keyshortcuts={keysOf("clear")[0]} className={cx("sidebar-clear group/clear mb-0.5 h-4", state === "hover" && "text-foreground!")}>
      <ArrowDown className={cx("size-3", state === "hover" && "translate-y-0.5")} />
      <span>Clear</span>
      <span className={cx("sidebar-clear-more", state === "hover" && "max-w-20! opacity-100!")}>{done.length} finished</span>
    </button>
  );
}

/** Quiet's header asking in its place, as the Clear line asks today. */
function QuietAsk({ rows }: { rows: SessionRow[] }) {
  return (
    <div role="group" aria-label="Clear finished chats" className="mt-1.5 flex h-5 shrink-0 animate-fade-in items-center gap-1 ps-2.5 pe-1.5 text-2xs text-muted-foreground motion-reduce:animate-none">
      <span className="min-w-0 flex-1 truncate">Clear {rows.filter(finished).length} finished?</span>
      <button type="button" className="sidebar-clear-answer">
        Cancel
      </button>
      <button type="button" className="sidebar-clear-answer text-foreground">
        Clear
      </button>
    </div>
  );
}

/** A row with a menu open beside it, as right-click opens it. */
function WithMenu({ children, menu }: { children: ReactNode; menu: ReactNode }) {
  return (
    <div className="relative rounded-row bg-fill-hover">
      {children}
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger render={<span aria-hidden className="pointer-events-none absolute end-3 top-1/2 size-px" />} />
        <DropdownMenuContent side="right" align="start" sideOffset={8}>
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The row's menu with the one-key triage: U marks it unread, E archives it and goes to the next. */
function TriageMenu({ snooze = false }: { snooze?: boolean }) {
  return (
    <>
      <DropdownMenuItem>
        <Pin />
        Pin
        <DropdownMenuShortcut>{keysOf("pin")[1]}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem>
        <span aria-hidden className="flex size-icon-md items-center justify-center">
          <span className="size-1.5 rounded-capsule bg-link" />
        </span>
        Mark unread
        <DropdownMenuShortcut>U</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem>
        <Pencil />
        Rename
        <DropdownMenuShortcut>{keysOf("rename")[0]}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {snooze && (
        <DropdownMenuSub open>
          <DropdownMenuSubTrigger>
            <Clock />
            Snooze
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem>For an hour</DropdownMenuItem>
            <DropdownMenuItem>Until tonight</DropdownMenuItem>
            <DropdownMenuItem>Until tomorrow</DropdownMenuItem>
            <DropdownMenuItem>Until Monday</DropdownMenuItem>
            <DropdownMenuSeparator />
            <p className="max-w-52 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">It comes back sooner if the chat says something new.</p>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem>
        <Archive />
        Archive and next
        <DropdownMenuShortcut>E</DropdownMenuShortcut>
      </DropdownMenuItem>
      <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">U and E work on the row the keyboard is on.</p>
    </>
  );
}

/** How many of Quiet show before "N more", as a group's five. */
const QUIET_FIRST = 6;

export type StateProps = {
  space: Space;
  active: string | null;
  /** Quiet's Clear at rest, pointed at, or asking. */
  clear?: ClearState;
  /** A chat that just changed: `as` it is now. `held`, kept in its old place while the pointer is in the list; else moved, lit once. */
  changed?: { as: SessionRow; held: boolean };
  /** The row whose menu shows the one-key triage, with Snooze when `snooze`. */
  menu?: string;
  snooze?: boolean;
  /** Nothing needs you and nothing runs: All caught up. */
  caughtUp?: boolean;
  /** The view switch's tooltip showing. */
  tip?: boolean;
};

/** The space by state: the Inbox slide's `lay` on the space's own chats. New chat, the pinned, the switch, then Needs you,
 *  Working and Quiet, each row with its project's badge, a folder's chats alone; Clear on Quiet's header. */
export function StateList({ space, active, clear = "rest", changed, menu, snooze = false, caughtUp = false, tip = false }: StateProps) {
  const now = changed && !changed.held ? space.rows.map((each) => (each.id === changed.as.id ? changed.as : each)) : space.rows;
  const rows = caughtUp ? now.filter((each) => !needsYou(each) && each.mark !== "working").map((each) => (each.mark === "unread" ? { ...each, mark: null } : each)) : now;
  const laid = lay({ id: "all", rows }, active, [], SEEN);
  const row = rowsOf(active, { lit: changed && !changed.held ? changed.as.id : undefined, swap: changed?.held ? changed.as : undefined });
  const [needs, working, quiet] = laid.sections.map(([, items]) => items) as [SessionRow[], SessionRow[], SessionRow[]];
  const shown = quiet.slice(0, QUIET_FIRST);
  const item = (each: SessionRow) => (each.id === menu ? <WithMenu key={each.id} menu={<TriageMenu snooze={snooze} />}>{row(each, true)}</WithMenu> : row(each, true));
  return (
    <>
      <QuietRow onClick={noop}>New chat</QuietRow>
      <ul className="sidebar-drop flex shrink-0 flex-col gap-px">{laid.pinned.map((each) => "row" in each && row(each.row, true))}</ul>
      <ViewSwitch view="inbox" tip={tip} />
      <div className="flex flex-col gap-2 pb-2">
        {caughtUp && (
          <div role="status" className="flex items-center gap-2 px-2.5 py-2 text-xs text-faint-foreground">
            <Check className="size-icon-sm shrink-0" />
            <span>All caught up. Nothing needs you, nothing is running.</span>
          </div>
        )}
        {needs.length > 0 && (
          <section>
            <StateHeader title="Needs you" count={needs.length} />
            <ul className="flex flex-col gap-px">{needs.map(item)}</ul>
          </section>
        )}
        {working.length > 0 && (
          <section>
            <StateHeader title="Working" count={working.length} />
            <ul className="flex flex-col gap-px">{working.map(item)}</ul>
          </section>
        )}
        {quiet.length > 0 && (
          <section>
            {clear === "ask" ? <QuietAsk rows={quiet} /> : <StateHeader title="Quiet" count={quiet.length} end={<QuietClear rows={quiet} state={clear} />} />}
            <ul className="flex flex-col gap-px">{shown.map(item)}</ul>
            {quiet.length > shown.length && <NavRow className="text-xs text-faint-foreground hover:text-foreground">{quiet.length - shown.length} more</NavRow>}
          </section>
        )}
        {snooze && (
          <section>
            <StateHeader title="Snoozed" count={2} closed />
          </section>
        )}
      </div>
      <div aria-hidden className="min-h-8 flex-1" />
    </>
  );
}

/** C's shelf: what needs you, over the groups, only while there is any; each row with its project's badge. Its chats stay
 *  in their groups too, as they are: the groups never shift. */
export function Shelf({ space, active }: { space: Space; active: string | null }) {
  const row = rowsOf(active);
  const needs = space.rows.filter((each) => !each.pinned && needsYou(each));
  if (needs.length === 0) return null;
  return (
    <section className="flex flex-col gap-px pb-2" data-group-id="needs">
      <div className="group/row relative">
        <NavRow aria-expanded>
          <Tray aria-hidden className="size-icon-md shrink-0 text-link" />
          <span className="min-w-0 truncate text-xs font-semibold">Needs you</span>
          <Chevron open />
          <span className="flex-1" />
          <span className={cx("me-0.5 text-2xs text-faint-foreground", HIDE_ON_HOVER)}>{needs.length}</span>
        </NavRow>
      </div>
      <ul className="flex flex-col gap-px">{needs.map((each) => row(each, true))}</ul>
    </section>
  );
}

/** D's top: Needs you and Working over the line, as the Inbox slide's sections; the groups under it keep the rest. */
export function LiveOnTop({ space, active }: { space: Space; active: string | null }) {
  const row = rowsOf(active);
  const live = space.rows.filter((each) => !each.pinned);
  const needs = live.filter(needsYou);
  const working = live.filter((each) => each.mark === "working");
  return (
    <div className="flex flex-col gap-2 pt-1">
      {needs.length > 0 && (
        <section>
          <StateHeader title="Needs you" count={needs.length} />
          <ul className="flex flex-col gap-px">{needs.map((each) => row(each, true))}</ul>
        </section>
      )}
      {working.length > 0 && (
        <section>
          <StateHeader title="Working" count={working.length} />
          <ul className="flex flex-col gap-px">{working.map((each) => row(each, true))}</ul>
        </section>
      )}
    </div>
  );
}
/** What D keeps in the groups: the chats that are neither waiting on you nor running. */
export const settled = (each: SessionRow) => !needsYou(each) && each.mark !== "working";

/** The space's "…" with Clear finished in it, under Add a project, how many it would clear at its end. */
export function SpaceMenuWithClear({ count }: { count: number }) {
  return (
    <>
      <DropdownMenuItem>
        <Plus />
        Add a project…
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ArrowDown />
        Clear {count} finished
        <DropdownMenuShortcut>{keysOf("clear")[0]}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem>
        <Pencil />
        Rename space
      </DropdownMenuItem>
      <DropdownMenuItem>Change icon and colour</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">Delete space…</DropdownMenuItem>
    </>
  );
}

/** The Inbox slide as it is today (Slide's `!each.space` branch): the pinned, then Needs you, Working and Quiet, each row
 *  badged with its space, then New chat. */
export function InboxSlide({ space, active, badge }: { space: Space; active: string | null; badge: (each: SessionRow) => { name: string; icon?: string | null; colour?: number | null } }) {
  const laid = lay(space, active, [], SEEN);
  const row = rowsOf(active, { badge });
  return (
    <>
      {laid.pinned.length > 0 && <ul className="sidebar-drop flex flex-col gap-px">{laid.pinned.map((item) => "row" in item && row(item.row, true))}</ul>}
      {laid.sections.map(
        ([title, items]) =>
          items.length > 0 && (
            <section key={title}>
              <SectionLabel>{title}</SectionLabel>
              <ul className="sidebar-drop flex flex-col gap-px">{items.map((item) => row(item, true))}</ul>
            </section>
          ),
      )}
      <QuietRow onClick={noop}>New chat</QuietRow>
    </>
  );
}
