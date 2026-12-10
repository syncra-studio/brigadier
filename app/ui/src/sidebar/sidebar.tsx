import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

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
export function useStored<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : (JSON.parse(saved) as T);
  });
  const update = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
        localStorage.setItem(key, JSON.stringify(resolved));
        return resolved;
      });
    },
    [key],
  );
  return [value, update];
}

const NO_ROWS: SessionRow[] = [];
const byLastSend = (a: SessionRow, b: SessionRow) => b.sent - a.sent || b.id.localeCompare(a.id);
const byActivity = (a: SessionRow, b: SessionRow) => (b.updated ?? b.sent) - (a.updated ?? a.sent) || byLastSend(a, b);
const LIST = "scroll-edge-fade edge-fade-sidebar scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pb-2";

function groupByProject(rows: SessionRow[] | undefined): Map<string, SessionRow[]> {
  const map = new Map<string, SessionRow[]>();
  if (!rows) return map;
  for (const row of rows) {
    if (row.project === null) continue;
    let bucket = map.get(row.project);
    if (!bucket) map.set(row.project, (bucket = []));
    bucket.push(row);
  }
  return map;
}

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
  const foldedSet = useMemo(() => new Set(folded), [folded]);
  const isOpen = (key: string) => !foldedSet.has(key);
  const setOpen = useCallback((key: string, open: boolean) => setFolded((prev) => (open ? prev.filter((each) => each !== key) : prev.includes(key) ? prev : [...prev, key])), [setFolded]);
  const toggleProject = useCallback((id: string) => setFolded((prev) => {
    const key = `project:${id}`;
    return prev.includes(key) ? prev.filter((each) => each !== key) : [...prev, key];
  }), [setFolded]);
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
  const pickedList = usePicked();
  const picks = useMemo(() => new Set(pickedList.map((each) => each.id)), [pickedList]);
  const projectOf = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  // By projects pins projects, not sessions [D808].
  const pinsSessions = grouping === "none";
  // Single memoized O(R log R + P log P) partition for sections, projects, and ordering.
  const { needs, working, pinned, rest, homeless, pinnedProjects, unpinnedProjects, restByProject, everyByProject, everyHomeless, sections, order } = useMemo(() => {
    const kept = shown?.filter(show.keeps);
    const bySort = sort === "activity" ? byActivity : byLastSend;
    // What needs you sits on top, out of its project or Recents; by sessions, what works sits at the foot, with
    // no snooze or settling [D79]. Each goes back to its place once its mark does.
    const needs = kept?.filter(needsYou).toSorted(bySort) ?? NO_ROWS;
    const working = pinsSessions && kept ? kept.filter((each) => each.mark === "working").toSorted(bySort) : NO_ROWS;
    const pulled = new Set([...needs, ...working].map((each) => each.id));
    const pinned = pinsSessions && kept ? kept.filter((each) => each.pinned && !pulled.has(each.id)).toSorted((a, b) => b.pinned! - a.pinned! || bySort(a, b)) : NO_ROWS;
    // The strip and a project's menu still go by every one.
    const everyChat = kept?.filter((each) => !(pinsSessions && each.pinned)).toSorted(bySort);
    const rest = everyChat?.filter((each) => !pulled.has(each.id));
    const homeless = rest?.filter(show.homeless) ?? NO_ROWS;
    const everyHomeless = everyChat?.filter(show.homeless) ?? NO_ROWS;
    const byName = projects.filter((project) => !show.hiddenProjects.has(project.id)).toSorted((a, b) => a.name.localeCompare(b.name));
    const pinnedProjects = byName.filter((project) => project.pinned).toSorted((a, b) => b.pinned! - a.pinned!);
    const unpinnedProjects = byName.filter((project) => !project.pinned);
    const restByProject = groupByProject(rest);
    const everyByProject = groupByProject(everyChat);
    // Each section's rows top to bottom, keyed by what folds them: the order a picked range and ⌥⌘A go by.
    const sections: [string[], SessionRow[]][] =
      grouping === "none"
        ? [
            [["needs"], needs],
            [["pinned"], pinned],
            [["open"], rest ?? NO_ROWS],
            [["working"], working],
          ]
        : [
            [["needs"], needs],
            ...pinnedProjects.map((project): [string[], SessionRow[]] => [["pinned", `project:${project.id}`], restByProject.get(project.id) ?? NO_ROWS]),
            ...unpinnedProjects.map((project): [string[], SessionRow[]] => [["projects", `project:${project.id}`], restByProject.get(project.id) ?? NO_ROWS]),
            [["none"], homeless],
          ];
    return { needs, working, pinned, rest, homeless, pinnedProjects, unpinnedProjects, restByProject, everyByProject, everyHomeless, sections, order: sections.flatMap(([, each]) => each) };
  }, [shown, show, sort, pinsSessions, grouping, projects]);
  // From every live session in it.
  const attentionIn = (project: string) => attentionOf(everyByProject.get(project) ?? NO_ROWS, active);
  // The open session's keys work even with its project left out by View.
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);

  // Unfolds what holds a row, then brings it into view.
  const reveal = useCallback((id: string) => {
    const keys = latestRef.current.sections.find(([, each]) => each.some((row) => row.id === id))?.[0] ?? [];
    if (keys.length > 0) setFolded((prev) => (keys.some((key) => prev.includes(key)) ? prev.filter((key) => !keys.includes(key)) : prev));
    requestAnimationFrame(() => list.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [setFolded]);
  const latestRef = useRef({ sections, order, active, activeRow, pinsSessions, onOpen, show });
  latestRef.current = { sections, order, active, activeRow, pinsSessions, onOpen, show };
  // Opening a session unfolds what holds its row, as the old app's openConversation did.
  useEffect(() => {
    if (activeRow) reveal(activeRow.id);
  }, [activeRow?.id, reveal]);
  // ⌥⌘A: the next session waiting on you below the open one, wrapping once [D185].
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const cur = latestRef.current;
      const nextNeedingYou = () => {
        const at = cur.order.findIndex((each) => each.id === cur.active);
        const next = [...cur.order.slice(at + 1), ...cur.order.slice(0, Math.max(at, 0))].find((each) => each.mark === "needs");
        if (!next) return;
        cur.onOpen(next.id);
        reveal(next.id);
      };
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        pin: cur.pinsSessions && cur.activeRow && (() => pin(cur.activeRow!, !cur.activeRow!.pinned)),
        rename: cur.activeRow && (() => setRenaming(cur.activeRow!)),
      }).find(([id]) => matches(event, id))?.[1];
      if (!action) return;
      event.preventDefault();
      action();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [reveal]);

  // The open chat's /rename opens its form [D54].
  useEffect(() => {
    const open = () => latestRef.current.activeRow && setRenaming(latestRef.current.activeRow);
    askRename.addEventListener("ask", open);
    return () => askRename.removeEventListener("ask", open);
  }, []);

  const handleRowClick = useCallback((event: MouseEvent, each: SessionRow) => {
    const cur = latestRef.current;
    clickRow(event, each, cur.order, cur.active, cur.onOpen);
  }, []);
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
      onClick={handleRowClick}
      onRename={setRenaming}
      {...layout}
    />
  );
  const listed = { active, offline, onOpen, onRename: setRenaming };
  const projectRow = (project: Project) => {
    const key = `project:${project.id}`;
    const chats = restByProject.get(project.id) ?? NO_ROWS;
    return (
      <ProjectRow key={project.id} project={project} open={isOpen(key)} onToggle={toggleProject} attention={attentionIn(project.id)} chats={everyByProject.get(project.id) ?? NO_ROWS}>
        {chats.map((each) => row(each, { indent: true }))}
      </ProjectRow>
    );
  };
  // Add project shows a project already added here: by projects, unfolded, in view [D165].
  useEffect(() => {
    setShowProject((id, group) => {
      if (group) setGrouping("project");
      const curShow = latestRef.current.show;
      curShow.setHiddenProjects([...curShow.hiddenProjects].filter((each) => each !== id));
      setFolded((prev) => prev.filter((key) => key !== "projects" && key !== "pinned"));
      requestAnimationFrame(() => document.querySelector(`[data-project-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }));
    });
  }, [setGrouping, setFolded]);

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
                    <ProjectSquare key={project.id} project={project} attention={attentionIn(project.id)} chats={everyByProject.get(project.id) ?? NO_ROWS} {...listed} />
                  ))}
              {!pinsSessions && !show.hideChats && <ChatsFlyout chats={everyHomeless} {...listed} />}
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
              <li>
                <NavRow aria-current={pulls ? "page" : undefined} onClick={() => (window.location.hash = "#pull-requests")}>
                  <PullRequestOpen />
                  Pull Requests
                </NavRow>
              </li>
              <li>
                <NavRow onClick={() => (window.location.hash = "#settings/plugins")}>
                  <Plugin />
                  Capabilities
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
                    <NavList>{working.map((each) => row(each, { badged: true }))}</NavList>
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
