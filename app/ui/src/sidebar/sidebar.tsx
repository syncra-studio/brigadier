import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { NavHeader, NavList, NavRow, NavSection } from "../components/nav";
import { RowAction } from "../components/row-action";
import { ScrollFade } from "../components/scroll-fade";
import { SidebarPanel } from "../components/sidebar";
import { Skeleton } from "../components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ComposeEditSquare, MagnifyingGlassSearch, Plugin, Plus, PullRequestOpen } from "../icons";
import { openSearch } from "../palette/palette";
import { clickRow, useArchiveKeys, useArchiveSplit, usePicked } from "../sessions/archive";
import { ArchivedSection, DeleteAsk } from "../sessions/archived";
import { openSettings } from "../settings/shell";
import { StickyNote } from "../icons/tab";
import { openNote } from "../notes/route";
import { FootArchived, StripFoot } from "./foot";
import { LabelAsk } from "./labels";
import { HomeMark } from "./strip";
import { type Project, useLeaving } from "../projects/projects";
import { newSession } from "../home/start";
import { openAddProject, setShowProject } from "../projects/store";
import { keysOf, matches } from "../shortcuts";
import { askRename, pin, rename, useShown } from "./actions";
import { ArchivedFlyout, attentionOf, ChatsFlyout, NoProjects, ProjectSquare, SessionSquare } from "./flyout";
import { RenameDialog } from "./menu";
import { ProjectAsk, ProjectRow } from "./project-row";
import { SessionRowItem, SidebarMark } from "./row";
import { type Grouping, type Sort, useShowFilter, ViewMenu, ViewTrigger } from "./view";
import type { SessionRow } from "./words";
import { needsYou } from "../../../shared/rows";
import { SIDEBAR_WORDS } from "../../../shared/words";

/*
 * The app's sidebar [D22–D33 D59–D66]: its name with View and ⌘K's search, New chat, then what View's Organize
 * sidebar picks [D806]. By projects: Pinned projects, Projects by name, each opening and closing its sessions under it
 * [D30], and Chats, the sessions in no project. By sessions: Pinned sessions, Recents, every live one with its project's
 * badge [D32], and Archived [D803]. Rows go by the user's last send, newest first, so a row never moves while it works; or,
 * picked in View, by anyone's last activity [D810]. Mode, order and folds are this window's view, kept in localStorage; a
 * pin is Rust's.
 */


/** A view choice kept across launches. */
export function useStored<T>(key: string, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : (JSON.parse(saved) as T);
  });
  return [
    value,
    (next) => {
      localStorage.setItem(key, JSON.stringify(next));
      setValue(next);
    },
  ];
}

const byLastSend = (a: SessionRow, b: SessionRow) => b.sent - a.sent || b.id.localeCompare(a.id);
const LIST = "scroll-edge-fade edge-fade-sidebar scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pb-2";

export function AppSidebar({
  rows,
  projects,
  active,
  offline,
  onOpen,
  onNewSession,
  onNewChat,
  rail,
  nav,
  pulls = false,
}: {
  /** undefined until the first list arrives. */
  rows: SessionRow[] | undefined;
  /** Oldest first: a project's place here picks its badge's colour. */
  projects: Project[];
  /** The open session's id. */
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onNewSession: () => void;
  /** The New chat button: the draft last open. */
  onNewChat: () => void;
  /** The strip, given its squares and lists, which only the sidebar has the rows for. */
  rail?: (squares: ReactNode) => ReactNode;
  /** Settings' or Notes' nav, shown in place of the sessions [D225]. */
  nav?: ReactNode;
  /** On the Pull Requests page: its row is lit. */
  pulls?: boolean;
}) {
  const [grouping, setGrouping] = useStored<Grouping>("sidebar.grouping", "project");
  const [sort, setSort] = useStored<Sort>("sidebar.sort", "sent");
  const [folded, setFolded] = useStored<string[]>("sidebar.folded", []);
  const [renaming, setRenaming] = useState<SessionRow | null>(null);
  // The last nav stays drawn while it fades out, then goes.
  const lastNav = useRef(nav);
  if (nav) lastNav.current = nav;
  const [navGone, setNavGone] = useState(!nav);
  if (nav && navGone) setNavGone(false);
  const list = useRef<HTMLDivElement>(null);
  const previousRows = useRef(rows);
  useEffect(() => {
    // Deleting the open conversation returned Home in the old app.
    if (active && rows && previousRows.current?.some((row) => row.id === active) && !rows.some((row) => row.id === active)) onNewSession();
    previousRows.current = rows;
  }, [rows, active, onNewSession]);
  const isOpen = (key: string) => !folded.includes(key);
  const setOpen = (key: string, open: boolean) => setFolded(open ? folded.filter((each) => each !== key) : [...folded, key]);
  // Archived rows dock below the list; the rest are the live ones [D198].
  // A worker is its parent's, in its Workers tab, not a row of its own [D3012].
  // A project's leaving takes its sessions with it, never into Chats.
  const leaving = useLeaving();
  const sessions = useMemo(
    () => rows?.filter((row) => !(row as { worker?: unknown }).worker && !(row as { noteChat?: boolean }).noteChat && !(row.project && leaving.has(row.project))),
    [rows, leaving],
  );
  const { live: shown, archived } = useArchiveSplit(useShown(sessions));
  const show = useShowFilter(projects);
  const kept = shown?.filter(show.keeps);
  const picks = new Set(usePicked().map((each) => each.id));
  const projectOf = new Map(projects.map((project) => [project.id, project]));
  // Pinned rows sit in Pinned only, the latest pin first; the rest by last send, or by last activity [D185, D655].
  const bySort = sort === "activity" ? (a: SessionRow, b: SessionRow) => (b.updated ?? b.sent) - (a.updated ?? a.sent) || byLastSend(a, b) : byLastSend;
  // By projects pins projects, not sessions [D808].
  const pinsSessions = grouping === "none";
  // What needs you sits on top, out of its project or Recents; by sessions, what works sits dimmed at the foot, with
  // no snooze or settling [D79]. Each goes back to its place once its mark does.
  const needs = kept?.filter(needsYou).toSorted(bySort) ?? [];
  const working = (pinsSessions && kept?.filter((each) => each.mark === "working").toSorted(bySort)) || [];
  const pulled = new Set([...needs, ...working].map((each) => each.id));
  const pinned = (pinsSessions && kept?.filter((each) => each.pinned && !pulled.has(each.id)).toSorted((a, b) => b.pinned! - a.pinned! || bySort(a, b))) || [];
  // The strip and a project's menu still go by every one.
  const everyChat = kept?.filter((each) => !(pinsSessions && each.pinned)).toSorted(bySort);
  const rest = everyChat?.filter((each) => !pulled.has(each.id));
  const homeless = rest?.filter(show.homeless) ?? [];
  const byName = projects.filter((project) => !show.hiddenProjects.has(project.id)).toSorted((a, b) => a.name.localeCompare(b.name));
  const pinnedProjects = byName.filter((project) => project.pinned).toSorted((a, b) => b.pinned! - a.pinned!);
  const unpinnedProjects = byName.filter((project) => !project.pinned);
  const chatsIn = (project: string, from = rest) => from?.filter((each) => each.project === project) ?? [];
  // From every live session in it.
  const attentionIn = (project: string) => attentionOf(chatsIn(project, everyChat), active);
  // Each section's rows top to bottom, keyed by what folds them: the order a picked range and ⌥⌘A go by.
  const sections: [string[], SessionRow[]][] =
    grouping === "none"
      ? [
          [["needs"], needs],
          [["pinned"], pinned],
          [["open"], rest ?? []],
          [["working"], working],
        ]
      : [
          [["needs"], needs],
          ...pinnedProjects.map((project): [string[], SessionRow[]] => [["pinned", `project:${project.id}`], chatsIn(project.id)]),
          ...unpinnedProjects.map((project): [string[], SessionRow[]] => [["projects", `project:${project.id}`], chatsIn(project.id)]),
          [["none"], homeless],
        ];
  const order = sections.flatMap(([, each]) => each);
  // The open session's keys work even with its project left out by View.
  const activeRow = shown?.find((each) => each.id === active);
  useArchiveKeys(shown ?? [], active, onNewSession);

  // Unfolds what holds a row, then brings it into view.
  const reveal = (id: string) => {
    const keys = sections.find(([, each]) => each.some((row) => row.id === id))?.[0] ?? [];
    if (keys.some((key) => !isOpen(key))) setFolded(folded.filter((key) => !keys.includes(key)));
    requestAnimationFrame(() => list.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  // Opening a session unfolds what holds its row, as the old app's openConversation did.
  useEffect(() => {
    if (activeRow) reveal(activeRow.id);
  }, [activeRow?.id]);
  // ⌥⌘A: the next session waiting on you below the open one, wrapping once [D185].
  const nextNeedingYou = () => {
    const at = order.findIndex((each) => each.id === active);
    const next = [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))].find((each) => each.mark === "needs");
    if (!next) return;
    onOpen(next.id);
    reveal(next.id);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        pin: pinsSessions && activeRow && (() => pin(activeRow, !activeRow.pinned)),
        rename: activeRow && (() => setRenaming(activeRow)),
      }).find(([id]) => matches(event, id))?.[1];
      if (!action) return;
      event.preventDefault();
      action();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  });

  // The open chat's /rename opens its form [D54].
  useEffect(() => {
    const open = () => activeRow && setRenaming(activeRow);
    askRename.addEventListener("ask", open);
    return () => askRename.removeEventListener("ask", open);
  });

  const row = (each: SessionRow, layout?: { badged?: boolean; indent?: boolean }) => (
    <SessionRowItem
      key={each.id}
      row={each}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={each.id === active}
      canPin={pinsSessions}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(each.id)}
      onClick={(event) => clickRow(event, each, order, active, onOpen)}
      onRename={setRenaming}
      {...layout}
    />
  );
  const listed = { active, offline, onOpen, onRename: setRenaming };
  const projectRow = (project: Project) => {
    const key = `project:${project.id}`;
    const chats = chatsIn(project.id);
    return (
      <ProjectRow key={project.id} project={project} open={isOpen(key)} onToggle={() => setOpen(key, !isOpen(key))} attention={attentionIn(project.id)} chats={chatsIn(project.id, everyChat)}>
        {chats.map((each) => row(each, { indent: true }))}
      </ProjectRow>
    );
  };
  // Add project shows a project already added here: by projects, unfolded, in view [D165].
  useEffect(() => {
    setShowProject((id, group) => {
      if (group) setGrouping("project");
      show.setHiddenProjects([...show.hiddenProjects].filter((each) => each !== id));
      setFolded(folded.filter((key) => key !== "projects" && key !== "pinned"));
      requestAnimationFrame(() => document.querySelector(`[data-project-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }));
    });
  });

  return (
    <SidebarPanel
      rail={
        <FootArchived.Provider value={pinsSessions && archived.length > 0 && <ArchivedFlyout archived={archived} {...listed} />}>
          {rail?.(
            <>
              {pinsSessions
                ? order.map((each) => (
                    <SessionSquare
                      key={each.id}
                      row={each}
                      project={each.project === null ? undefined : projectOf.get(each.project)}
                      active={each.id === active}
                      attention={attentionOf([each], active)}
                      onOpen={onOpen}
                      onRename={setRenaming}
                    />
                  ))
                : [...pinnedProjects, ...unpinnedProjects].map((project) => (
                    <ProjectSquare key={project.id} project={project} attention={attentionIn(project.id)} chats={chatsIn(project.id, everyChat)} {...listed} />
                  ))}
              {!pinsSessions && !show.hideChats && <ChatsFlyout chats={everyChat?.filter(show.homeless) ?? []} {...listed} />}
            </>,
          )}
        </FootArchived.Provider>
      }
    >
      {/* The sessions and a page's nav share the one panel and crossfade: its column, width and edge stay [D225]. */}
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div inert={Boolean(nav)} className={cx("col-start-1 row-start-1 flex min-h-0 flex-col transition-opacity duration-200", Boolean(nav) && "opacity-0")}>
          {/* The header under the titlebar row: the mark (Home) and the name, no chevron, then ⌘K's search [D22 D23 D24 D59 D226]. */}
          <NavHeader
            start={<HomeMark />}
            title="Brigadier"
            actions={
              <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} look="head" side="bottom" onClick={openSearch}>
                <MagnifyingGlassSearch />
              </TooltipIconButton>
            }
          />
          {/* View sits on the Projects or Recents header, before its + [phone-polish D51]. */}
          <ViewMenu grouping={grouping} onGrouping={setGrouping} sort={sort} onSort={setSort} projects={projects} rows={shown ?? []} show={show}>
            <div ref={list} className={LIST}>
            {/* New chat, the first row [D25], never lit: Home isn't a place in the list. */}
            <NavList>
              <li>
                <NavRow onClick={onNewChat}>
                  <ComposeEditSquare />
                  New chat
                </NavRow>
              </li>
              <li>
                <NavRow onClick={() => openNote()}>
                  <StickyNote />
                  Notes
                </NavRow>
              </li>
              {/* The strip's pages, rows here once it folded into the sidebar [D226]. */}
              <li>
                <NavRow onClick={() => openSettings("plugins")}>
                  <Plugin />
                  Plugins
                </NavRow>
              </li>
              <li>
                <NavRow aria-current={pulls ? "page" : undefined} onClick={() => (window.location.hash = "#pull-requests")}>
                  <PullRequestOpen />
                  Pull Requests
                </NavRow>
              </li>
            </NavList>
            {rest === undefined ? (
              <Loading />
            ) : (
              <>
                {needs.length > 0 && (
                  <NavSection title={`${SIDEBAR_WORDS.needsYou} · ${needs.length}`} open={isOpen("needs")} onOpenChange={(open) => setOpen("needs", open)}>
                    <NavList>{needs.map((each) => row(each, { badged: true }))}</NavList>
                  </NavSection>
                )}
                {(pinned.length > 0 || (!pinsSessions && pinnedProjects.length > 0)) && (
                  <NavSection title={SIDEBAR_WORDS.pinned} open={isOpen("pinned")} onOpenChange={(open) => setOpen("pinned", open)}>
                    <NavList>{pinsSessions ? pinned.map((each) => row(each, { badged: true })) : pinnedProjects.map(projectRow)}</NavList>
                  </NavSection>
                )}
                {grouping === "none" ? (
                  <NavSection
                    title="Recents"
                    open={isOpen("open")}
                    onOpenChange={(open) => setOpen("open", open)}
                    steadyEnd={!isOpen("open") && attentionOf(rest, active) && <SidebarMark mark="unread" label={SIDEBAR_WORDS.attention} />}
                    steadyActions={!show.all}
                    actions={
                      <>
                        <ViewTrigger projects={projects} show={show} />
                        <Tooltip>
                          <TooltipTrigger render={<RowAction header aria-label="New session" onClick={onNewSession} />}>
                            <Plus />
                          </TooltipTrigger>
                          <TooltipContent side="bottom">New session</TooltipContent>
                        </Tooltip>
                      </>
                    }
                  >
                    <NavList>
                      {rest.map((each) => row(each, { badged: true }))}
                      {needs.length + pinned.length + working.length === 0 && rest.length === 0 && (!show.all || archived?.length === 0) && <EmptyState as="li" title={show.all ? "Sessions you start appear here." : "Nothing here with this view."} />}
                    </NavList>
                  </NavSection>
                ) : (
                  <NavSection
                    title={SIDEBAR_WORDS.projects}
                    open={isOpen("projects")}
                    onOpenChange={(open) => setOpen("projects", open)}
                    steadyActions={!show.all}
                    actions={
                      <>
                        <ViewTrigger projects={projects} show={show} />
                        <Tooltip>
                          <TooltipTrigger render={<RowAction header aria-label="Add project" onClick={() => openAddProject()} />}>
                            <Plus />
                          </TooltipTrigger>
                          <TooltipContent side="bottom">Add project</TooltipContent>
                        </Tooltip>
                      </>
                    }
                  >
                    <NavList>
                      {unpinnedProjects.map(projectRow)}
                      {projects.length === 0 && <EmptyState as="li" title={<NoProjects onAdd={() => openAddProject()} />} />}
                    </NavList>
                  </NavSection>
                )}
                {working.length > 0 && (
                  <NavSection title={`${SIDEBAR_WORDS.working} · ${working.length}`} open={isOpen("working")} onOpenChange={(open) => setOpen("working", open)}>
                    <NavList className="opacity-row-disabled">{working.map((each) => row(each, { badged: true }))}</NavList>
                  </NavSection>
                )}
                {/* Sessions with no project; shown while ticked in View, empty or not [D224, D655, D812]. */}
                {grouping === "project" && !show.hideChats && (
                  <NavSection
                    title={SIDEBAR_WORDS.chats}
                    open={isOpen("none")}
                    onOpenChange={(open) => setOpen("none", open)}
                    actions={
                      <Tooltip>
                        <TooltipTrigger render={<RowAction header aria-label="New chat" onClick={() => newSession(null)} />}>
                          <Plus />
                        </TooltipTrigger>
                        <TooltipContent side="bottom">New chat</TooltipContent>
                      </Tooltip>
                    }
                  >
                    {/* Ten rows at most; more scroll inside, faded at an end while there is more that way, as a project's five. */}
                    <div className="scroll-fade-scope relative">
                      <div className="project-chats chats-rows-10 scroll-fade-source hide-scrollbar">
                        <NavList>
                          {homeless.map((each) => row(each))}
                          {homeless.length === 0 && <EmptyState as="li" title={SIDEBAR_WORDS.noChatsYet} />}
                        </NavList>
                      </div>
                      <ScrollFade side="top" surface="sidebar" whileMore />
                      <ScrollFade surface="sidebar" whileMore />
                    </div>
                  </NavSection>
                )}
              </>
            )}
            </div>
          </ViewMenu>
          {pinsSessions && <ArchivedSection rows={archived} projects={projects} active={active} offline={offline} onOpen={onOpen} />}
        </div>
        {!navGone && (
          <div
            inert={!nav}
            className={cx("col-start-1 row-start-1 flex min-h-0 animate-fade-in flex-col transition-opacity duration-200", !nav && "opacity-0")}
            onTransitionEnd={(event) => event.target === event.currentTarget && !nav && setNavGone(true)}
          >
            {nav ?? lastNav.current}
          </div>
        )}
      </div>
      {/* The strip's foot as one row, so it never moves [D226 D227]; Settings' nav goes without it [D326]. */}
      {!nav && <StripFoot row />}
      <DeleteAsk />
      <LabelAsk />
      <ProjectAsk />
      <RenameDialog row={renaming} onClose={() => setRenaming(null)} onRename={(title, branch) => renaming && rename(renaming, title, branch)} />
    </SidebarPanel>
  );
}

/** Rows to come, until the first list arrives. */
function Loading() {
  return (
    <div role="status" aria-label="Loading sessions" className="flex flex-col gap-1 px-2 pt-7">
      {[0, 1, 2].map((each) => (
        <Skeleton key={each} className="h-6" />
      ))}
    </div>
  );
}
