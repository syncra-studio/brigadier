// Mockup only: the second round, the sidebar's top as the space's own control, over the chats-first list. The pill
// holds the space (its badge, name and menu: the switcher and today's "…" and right-click in one), drawn on top above
// the tiles, under them in the header row's place, as a filter field, and (find) under the tiles with the filter on
// demand and Search in the strip. Each `-home` with no chat open, `-menu` its menu open, `-inbox` on the Inbox.
//   v=top, top-home, top-menu, top-inbox, top-one-menu, top-swipe
//   v=under, under-home, under-menu, under-inbox, under-swipe
//   v=filter, filter-home, filter-menu, filter-inbox, filter-typed, filter-none
//   v=find, find-home, find-menu, find-inbox, find-typed, find-swipe
import { type ReactNode, useRef } from "react";

import { TooltipIconButton } from "../../src/components/icon-button";
import { Kbd } from "../../src/components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger, MenuRow } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { ChatCompose, Check, ChevronDown, Filter, FolderPlus, MagnifyingGlassSearch, Pencil, Pin, Plus, SettingsSlider, Trash, X } from "../../src/icons";
import { SimpleSmile } from "../../src/icons/note";
import { keysOf } from "../../src/shortcuts";
import { QuietRow } from "../../src/sidebar/groups";
import { Pins } from "../../src/sidebar/pins";
import { ProjectBadge, SessionRowItem } from "../../src/sidebar/row";
import { lay } from "../../src/sidebar/slide";
import { ALL, nameOf, SectionLabel, type Space, SpaceBadge } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import { attentionOf, type Project } from "../../../shared/rows";
import { Foot, type FootIcon } from "../spaces/parts";
import { MAIN, PERSONAL, PINNED_CHAT, project, ROUND_TWO, spaceOfRow, WORK } from "./data";
import { Column, SpaceList } from "./parts";

const noop = () => {};
const params = new URLSearchParams(location.search);
const v = params.get("v") ?? "";
const [kind = "top", state = ""] = v.split(/-(.*)/);
const KINDS = ["top", "under", "filter", "find"];

export const TOP_CAPTIONS: Record<string, string> = {
  top: "A. The space pill on top, a chat open: Work's badge, name and menu; Search (⌘K) and the chat's menu at its end; no header row; the branch by the chat's title",
  "top-home": "A on Home: the space pill, Search; New chat stays the list's first row",
  "top-menu": "A's menu: jump to a space, the spaces, New space; then New chat, New folder, Add a project; rename, icon and colour; Delete",
  "top-inbox": "A on the Inbox: the pill says Inbox with its tray; its menu holds the spaces, New space and New chat",
  "top-one-menu": "A with one space: the Inbox is still the other, so the chevron and the list stay worth it",
  "top-swipe": "A mid-swipe from Work to Main: the pill and the tiles stay still while the lists slide; the pill still says Work over Main's list until it lands",
  under: "B. The same pill under the tiles, in the header row's place: the tiles above are every space's, the pill and its list are Work's",
  "under-home": "B on Home",
  "under-menu": "B's menu, the same as A's, opening under the tiles",
  "under-inbox": "B on the Inbox",
  "under-swipe": "B mid-swipe: the tiles stay still; Work's pill leaves with Work's list and Main's comes in with Main's. Honest: what slides is the space's",
  filter: "C. The pill a filter for the space: the badge switches spaces, typing narrows the list in place, the chat's menu at the end",
  "filter-home": "C on Home: Filter Work; nothing on the pill says Search, ⌘K stays the way to it",
  "filter-menu": "C's menu, from the badge: the same as A's",
  "filter-inbox": "C on the Inbox: Filter Inbox",
  "filter-typed": "C typed: “launch” keeps the matching chats in Chats, brigadier and website, every group open; Search everywhere at the end",
  "filter-none": "C with nothing matching: one line, and Search everywhere ⌘K with what was typed",
  find: "D. The pill under the tiles holds only the space: its menu, and Filter at its end; Search ⌘K moves to the strip, still with the tiles",
  "find-home": "D on Home: Search in the strip after Back and Forward, the tiles, then the space's pill and its list",
  "find-menu": "D's menu, the same as A's",
  "find-inbox": "D on the Inbox",
  "find-typed": "D's Filter pressed: the pill turns into C's field in place until Escape",
  "find-swipe": "D mid-swipe: the strip's Search and the tiles stay still, the space's pill slides with its list",
};

export const isTop = (view: string) => view in TOP_CAPTIONS;
const onInbox = state === "inbox";
const home = state === "home";
const menuOpen = state === "menu" || state === "one-menu";
const typed = state === "typed" ? "launch" : state === "none" ? "invoices 2024" : "";
const swipe = state === "swipe";
/** The chat showing: brigadier's running one, none on Home. */
export const topActive = isTop(v) && !home ? "s1" : null;
/** Search in the strip, the titlebar's own, only where the pill gives it up. */
export const topStripSearch = kind === "find";
export const topHere = (): Project => WORK;

const spaceOf = (each: Project): Space => ({ id: each.id, project: each, rows: ROUND_TWO.filter((row) => spaceOfRow(row) === each.id) });
const INBOX: Space = { id: ALL, rows: ROUND_TWO };
const SPACES: Space[] = state === "one-menu" ? [INBOX, spaceOf(WORK)] : [INBOX, spaceOf(MAIN), spaceOf(WORK), spaceOf(PERSONAL)];
const here = onInbox ? INBOX : spaceOf(WORK);
const name = nameOf(here);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const PROJECTS_IN: Record<string, { id: string; open: boolean }[]> = {
  work: [
    { id: "brigadier", open: true },
    { id: "website", open: true },
  ],
  main: [
    { id: "mobile", open: true },
    { id: "docs", open: true },
    { id: "dotfiles", open: false },
  ],
};
const holds = (each: Space) => (each.project ? `${plural((PROJECTS_IN[each.id] ?? []).length + (each.id === "work" ? 1 : 0), "project")} · ${plural(each.rows.filter((row) => !row.project).length, "chat")}` : "");

/** The space menu: today's switcher (its field, the spaces, New space), then today's "…" and right-click in one. */
function SpaceMenu() {
  const ctrl = keysOf("show-space")[0]!;
  return (
    <>
      <input placeholder="Jump to a space" aria-label="Jump to a space" className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground" />
      <DropdownMenuSeparator />
      {SPACES.map((each, at) => (
        <DropdownMenuItem key={each.id}>
          <MenuRow
            icon={<SpaceBadge space={each} />}
            title={<span className={each.id === here.id ? "font-semibold" : undefined}>{nameOf(each)}</span>}
            detail={holds(each)}
            hint={each.id === here.id ? <Check className="size-icon-xs" /> : <span className="text-2xs text-quiet-foreground">{ctrl.replace("1–9", String(at + 1))}</span>}
          />
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem>
        <Plus />
        New space
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem>
        <ChatCompose />
        New chat
        <DropdownMenuShortcut>{keysOf("new-session")[0]}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {here.project && (
        <>
          <DropdownMenuItem>
            <FolderPlus />
            New folder
          </DropdownMenuItem>
          <DropdownMenuItem>
            <FolderPlus />
            Add a project…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem>
            <Pencil />
            Rename space
          </DropdownMenuItem>
          <DropdownMenuItem>
            <SimpleSmile />
            Change icon and colour
          </DropdownMenuItem>
          {SPACES.length > 2 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive">
                <Trash />
                Delete space…
              </DropdownMenuItem>
            </>
          )}
        </>
      )}
    </>
  );
}

/** The chat's own menu, the slider the pill has today with a chat open (TopPill's "Session": its row's menu). */
const ChatMenu = () =>
  topActive ? (
    <TooltipIconButton tooltip="Session" className="-me-1.5">
      <SettingsSlider />
    </TooltipIconButton>
  ) : null;

/** The space pill: the badge, the name and a chevron open the space menu; at its end Search (A, B) or Filter (D). */
function SpacePill() {
  const pill = useRef<HTMLDivElement>(null);
  return (
    <div ref={pill} className="sidebar-pill ps-1 pe-1.5">
      <DropdownMenu modal={false} open={menuOpen || undefined}>
        <DropdownMenuTrigger className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-capsule ps-2 pe-1 text-start hover:bg-fill-hover focus-visible:focus-ring aria-expanded:bg-fill-hover">
          <SpaceBadge space={here} />
          <span className="min-w-0 truncate font-semibold">{name}</span>
          <ChevronDown className="size-icon-xs shrink-0 text-faint-foreground" />
          <span className="flex-1" />
        </DropdownMenuTrigger>
        <DropdownMenuContent anchor={pill} align="start" className="w-67">
          <SpaceMenu />
        </DropdownMenuContent>
      </DropdownMenu>
      {kind === "find" ? (
        <TooltipIconButton tooltip={`Filter ${name}`}>
          <Filter />
        </TooltipIconButton>
      ) : (
        <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-me-1">
          <MagnifyingGlassSearch />
        </TooltipIconButton>
      )}
      {kind !== "find" && <ChatMenu />}
    </div>
  );
}

/** C's pill: the badge switches spaces, the field filters the list below, the chat's menu at its end. */
function FilterPill() {
  const pill = useRef<HTMLDivElement>(null);
  return (
    <div ref={pill} className="sidebar-pill ps-1 pe-1.5 focus-within:bg-fill-hover">
      <DropdownMenu modal={false} open={menuOpen || undefined}>
        <DropdownMenuTrigger aria-label="Spaces" className="flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-capsule ps-2 pe-1 hover:bg-fill-hover focus-visible:focus-ring aria-expanded:bg-fill-hover">
          <SpaceBadge space={here} />
          <ChevronDown className="size-3 text-faint-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent anchor={pill} align="start" className="w-67">
          <SpaceMenu />
        </DropdownMenuContent>
      </DropdownMenu>
      <input value={typed} readOnly placeholder={`Filter ${name}`} aria-label={`Filter ${name}`} className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-faint-foreground" />
      {typed ? (
        <TooltipIconButton tooltip="Clear" size="icon-xs" className="text-faint-foreground">
          <X />
        </TooltipIconButton>
      ) : (
        kind !== "find" && <ChatMenu />
      )}
    </div>
  );
}

/** Under a filter's matches, or in their place: Search everywhere, carrying what was typed, opening the commander. */
function SearchEverywhere({ none }: { none: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      {none && <p role="status" className="px-2.5 pt-1 text-2xs text-faint-foreground">Nothing in {name} matches “{typed}”.</p>}
      <NavRow className="group/new text-faint-foreground hover:text-foreground">
        <MagnifyingGlassSearch />
        <span className="min-w-0 flex-1 truncate">Search everywhere</span>
        <Kbd>{keysOf("search")[0]}</Kbd>
      </NavRow>
    </div>
  );
}

/** The pinned section to come (pinned chats, folders and projects over the Clear line), one chat and one project. */
function Pinned() {
  const site = project("website");
  const relay = project("relay");
  const pin = <Pin aria-hidden className="size-icon-xs shrink-0 text-faint-foreground" />;
  return (
    <>
      <NavRow className="pe-2.5">
        <ProjectBadge id={site.id} name={site.name} icon={site.icon} colour={site.colour} />
        <span className="min-w-0 flex-1 truncate">{PINNED_CHAT.title}</span>
        {pin}
      </NavRow>
      <NavRow className="pe-2.5">
        <ProjectBadge id={relay.id} name={relay.name} icon={relay.icon} colour={relay.colour} />
        <span className="min-w-0 truncate text-xs font-semibold">{relay.name}</span>
        <span className="text-2xs text-faint-foreground">2</span>
        <span className="flex-1" />
        {pin}
      </NavRow>
    </>
  );
}

/** A space's list, chats first, with the pinned section; or, typed, only what matches. */
function List({ space }: { space: Space }) {
  const none = typed !== "" && state === "none";
  return (
    <SpaceList
      space={space.id}
      rows={space.rows}
      projects={PROJECTS_IN[space.id] ?? []}
      active={topActive}
      layout="first"
      pinned={space.id === "work" && <Pinned />}
      query={typed || undefined}
      after={typed && <SearchEverywhere none={none} />}
    />
  );
}

/** The Inbox's list as Slide lays it: by what needs you, each chat badged with its space, then New chat. */
function InboxList() {
  const { favourites, sections } = lay(INBOX, topActive, [], undefined as never);
  const badge = (each: SessionRow) => [MAIN, WORK, PERSONAL].find((space) => space.id === spaceOfRow(each));
  return (
    <>
      <ul className="flex flex-col gap-px">
        {favourites.map((each) => (
          <SessionRowItem key={each.id} row={each} badge={badge(each)} project={undefined} active={false} badged onOpen={noop} onRename={noop} />
        ))}
      </ul>
      {sections.map(([title, items]) => items.length > 0 && (
        <section key={title}>
          <SectionLabel>{title}</SectionLabel>
          <ul className="flex flex-col gap-px">
            {items.map((each) => (
              <SessionRowItem key={each.id} row={each} badge={badge(each)} project={undefined} active={each.id === topActive} badged onOpen={noop} onRename={noop} />
            ))}
          </ul>
        </section>
      ))}
      <QuietRow onClick={noop}>New chat</QuietRow>
    </>
  );
}

const foot: FootIcon[] = SPACES.map((space) => {
  const pressed = space.id === here.id;
  return space.project ? { space, pressed, dot: !pressed && attentionOf(space.rows, topActive ?? "") } : { space, pressed, count: ROUND_TWO.filter((each) => each.id !== topActive && attentionOf([each], topActive ?? "")).length };
});

/** The sidebar of a round-two view. */
export function TopSidebar() {
  if (!KINDS.includes(kind)) return null;
  const pill = kind === "filter" || state === "typed" || state === "none" ? <FilterPill /> : <SpacePill />;
  const onTop = kind === "top" || kind === "filter";
  const list: ReactNode = onInbox ? <InboxList /> : <List space={here} />;
  // Mid-swipe, Main comes in from the right: with its own pill where the pill slides, under A's still one.
  const main = spaceOf(MAIN);
  const next = swipe ? { header: onTop ? null : <MainPill />, list: <List space={main} /> } : undefined;
  return (
    <Column top={onTop ? pill : null} pins={<Pins active={topActive} rows={ROUND_TWO} />} header={onTop ? null : pill} foot={<Foot icons={foot} />} next={next}>
      {list}
    </Column>
  );
}

/** Main's pill, coming in mid-swipe. */
function MainPill() {
  const main = spaceOf(MAIN);
  return (
    <div className="sidebar-pill ps-1 pe-1.5">
      <span className="flex h-7 min-w-0 flex-1 items-center gap-2 ps-2 pe-1">
        <SpaceBadge space={main} />
        <span className="min-w-0 truncate font-semibold">{nameOf(main)}</span>
        <ChevronDown className="size-icon-xs shrink-0 text-faint-foreground" />
      </span>
      <TooltipIconButton tooltip={kind === "find" ? "Filter Main" : "Search"}>{kind === "find" ? <Filter /> : <MagnifyingGlassSearch />}</TooltipIconButton>
    </div>
  );
}
