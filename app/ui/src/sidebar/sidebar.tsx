import { type DragEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { NavList, NavRow } from "../components/nav";
import { SidebarPanel } from "../components/sidebar";
import { Skeleton } from "../components/skeleton";
import { newChat, newSession } from "../home/start";
import { Plus } from "../icons";
import { type Project, useLeaving } from "../projects/projects";
import { clickRow, useArchiveKeys, useArchiveSplit, usePicked, archiveRows } from "../sessions/archive";
import { DeleteAsk } from "../sessions/archived";
import { HOME } from "../shell/tab-store";
import { matches } from "../shortcuts";
import { askRename, pin, rename, useShown } from "./actions";
import { SidebarBottom } from "./bottom";
import { attentionOf, ChatsFlyout, ProjectSquare } from "./flyout";
import { LabelAsk } from "./labels";
import { RenameDialog } from "./menu";
import { ProjectAsk } from "./project-row";
import { ROW_DRAG, SessionRowItem, tintOf, TAGS } from "./row";
import { ALL, ClearLine, EmptySpace, finished, type Page, SectionLabel, type Space, SpaceHeader, Tiles, TopPill } from "./space";
import { useSpaceSwipe } from "./swipe";
import type { SessionRow } from "./words";
import { needsYou } from "../../../shared/rows";

/*
 * The app's sidebar (oRRjI, fn0j4): the top pill, the four tiles, then one space's sessions under its header: All, by
 * what needs you, what works and the rest; or one project, its favourites (pinned) over the Clear line, then the rest by
 * your last send and New session. The foot has the Library, every space's icon and +. Two fingers across the list, ⌃1–9
 * or a foot icon change the space; the open project tints the window (frame-ground). Pins are Rust's; the space, width
 * and fold are this window's, kept in localStorage.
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
const byPin = (a: SessionRow, b: SessionRow) => b.pinned! - a.pinned! || byLastSend(a, b);
// The tile colours' tokens by place (TAGS), the window's tint while a swipe goes by.
const TINTS = TAGS.map((each) => `--color-${each.slice(3)}`);

export function AppSidebar({
  rows,
  projects,
  active,
  space,
  onSpace,
  page,
  offline,
  onOpen,
  onNewSession,
  rail,
  nav,
}: {
  /** undefined until the first list arrives. */
  rows: SessionRow[] | undefined;
  /** Oldest first, the foot's order. */
  projects: Project[];
  /** The open session's id. */
  active: string | null;
  /** The space showing: ALL or a project's id. */
  space: string;
  onSpace: (space: string) => void;
  /** The page a tile opens, showing: its tile lit and no row. */
  page: Page | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onNewSession: () => void;
  /** The strip, given its squares and lists, which only the sidebar has the rows for. */
  rail?: (squares: ReactNode) => ReactNode;
  /** Settings' or Notes' nav, shown in place of the sessions [D225]. */
  nav?: ReactNode;
}) {
  const [renaming, setRenaming] = useState<SessionRow | null>(null);
  const [drop, setDrop] = useState<"pin" | "unpin" | null>(null);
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
  // A worker is its parent's, in its Workers tab, not a row of its own [D3012]; a project's leaving takes its sessions.
  const leaving = useLeaving();
  const sessions = useMemo(
    () => rows?.filter((row) => !(row as { worker?: unknown }).worker && !(row as { noteChat?: boolean }).noteChat && !(row.project && leaving.has(row.project))),
    [rows, leaving],
  );
  const { live: shown } = useArchiveSplit(useShown(sessions));
  const pickedList = usePicked();
  const picks = useMemo(() => new Set(pickedList.map((each) => each.id)), [pickedList]);
  const projectOf = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  // Every space, All first then the projects oldest first: the foot's icons, the switcher's rows and ⌃1–9.
  const spaces = useMemo<Space[]>(() => {
    const all = shown ?? NO_ROWS;
    const live = projects.filter((project) => !leaving.has(project.id));
    return [{ id: ALL, rows: all }, ...live.map((project) => ({ id: project.id, project, rows: all.filter((row) => row.project === project.id) }))];
  }, [shown, projects, leaving]);
  const at = Math.max(spaces.findIndex((each) => each.id === space), 0);
  const current = spaces[at]!;
  const { sections, favourites, order } = useMemo(() => {
    const rows = current.rows.toSorted(byLastSend);
    if (!current.project) {
      const needs = rows.filter(needsYou);
      const working = rows.filter((row) => row.mark === "working");
      const quiet = rows.filter((row) => !needsYou(row) && row.mark !== "working");
      const sections: [string, SessionRow[]][] = [
        ["Needs you", needs],
        ["Working", working],
        ["Quiet", quiet],
      ];
      return { sections, favourites: NO_ROWS, order: [...needs, ...working, ...quiet] };
    }
    const favourites = rows.filter((row) => row.pinned).toSorted(byPin);
    const rest = rows.filter((row) => !row.pinned);
    return { sections: [["", rest]] as [string, SessionRow[]][], favourites, order: [...favourites, ...rest] };
  }, [current]);
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);
  const goSpace = useCallback((index: number) => spaces[index] && onSpace(spaces[index].id), [spaces, onSpace]);
  const tintAt = useCallback(
    (index: number) => {
      const project = spaces[index]?.project;
      return getComputedStyle(document.documentElement).getPropertyValue(project ? TINTS[tintOf(project)]! : "--color-ground-graphite");
    },
    [spaces],
  );
  useSpaceSwipe(list, at, spaces.length, goSpace, tintAt);

  const latestRef = useRef({ order, active, activeRow, onOpen, current, spaces });
  latestRef.current = { order, active, activeRow, onOpen, current, spaces };
  const reveal = useCallback((id: string) => requestAnimationFrame(() => list.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" })), []);
  useEffect(() => {
    if (activeRow) reveal(activeRow.id);
  }, [activeRow?.id, reveal]);
  // The sidebar's keys, each checked against the rest first (shortcuts.json).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const cur = latestRef.current;
      const step = (by: number) => {
        if (cur.order.length === 0) return;
        const at = cur.order.findIndex((each) => each.id === cur.active);
        const next = cur.order[at === -1 ? (by > 0 ? 0 : cur.order.length - 1) : (at + by + cur.order.length) % cur.order.length]!;
        cur.onOpen(next.id);
        reveal(next.id);
      };
      // ⌥⌘A: the next session waiting on you below the open one, wrapping once [D185].
      const nextNeedingYou = () => {
        const at = cur.order.findIndex((each) => each.id === cur.active);
        const next = [...cur.order.slice(at + 1), ...cur.order.slice(0, Math.max(at, 0))].find((each) => each.mark === "needs");
        if (!next) return;
        cur.onOpen(next.id);
        reveal(next.id);
      };
      // ⌃1–9, where Ctrl is not also the tabs' key (Windows and Linux keep ⌃1–9 for tabs).
      const digit = Number(event.key);
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        "next-session": () => step(1),
        "previous-session": () => step(-1),
        "show-space": !matches(event, "show-tab") && digit >= 1 && digit <= 9 && (() => goSpace(digit - 1)),
        clear: cur.current.project && (() => archiveRows(cur.current.rows.filter(finished))),
        pin: cur.activeRow && (() => pin(cur.activeRow!, !cur.activeRow!.pinned)),
        rename: cur.activeRow && (() => setRenaming(cur.activeRow!)),
      }).find(([id, run]) => run && matches(event, id))?.[1];
      if (!action) return;
      event.preventDefault();
      action();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [reveal, goSpace]);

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
  const row = (each: SessionRow) => (
    <SessionRowItem
      key={each.id}
      row={each}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={page === null && each.id === active}
      badged={!current.project}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(each.id)}
      onClick={handleRowClick}
      onRename={setRenaming}
    />
  );
  // A row dragged onto the favourites pins it; under them, unpins it (iKtFT). Its drop line shows meanwhile.
  const dropZone = (as: "pin" | "unpin") => ({
    "data-drop": drop === as || undefined,
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(ROW_DRAG)) return;
      event.preventDefault();
      setDrop(as);
    },
    onDragLeave: (event: DragEvent) => !event.currentTarget.contains(event.relatedTarget as Node) && setDrop(null),
    onDrop: (event: DragEvent) => {
      setDrop(null);
      const dropped = current.rows.find((each) => each.id === event.dataTransfer.getData(ROW_DRAG));
      if (dropped && Boolean(dropped.pinned) !== (as === "pin")) pin(dropped, as === "pin");
    },
  });
  const project = current.project;
  return (
    <SidebarPanel
      rail={rail?.(
        <>
          {projects.map((each) => (
            <ProjectSquare key={each.id} project={each} attention={attentionOf(spaces.find((one) => one.id === each.id)?.rows ?? NO_ROWS, active)} chats={spaces.find((one) => one.id === each.id)?.rows ?? NO_ROWS} active={active} offline={offline} onOpen={onOpen} onRename={setRenaming} />
          ))}
          <ChatsFlyout chats={shown?.filter((each) => each.project === null) ?? NO_ROWS} active={active} offline={offline} onOpen={onOpen} onRename={setRenaming} />
        </>,
      )}
    >
      {/* The sessions and a page's nav share the one panel and crossfade: its column, width and edge stay [D225]. */}
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div inert={Boolean(nav)} className={cx("sidebar-column col-start-1 row-start-1 flex min-h-0 flex-col gap-2.5 transition-opacity duration-200", Boolean(nav) && "opacity-0")}>
          <TopPill active={active} />
          <Tiles page={page} />
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-clip">
            <SpaceHeader spaces={spaces} current={current} active={active} onSpace={onSpace} />
            <div ref={list} className="sidebar-list scroll-edge-fade scroll-gutter flex min-h-0 flex-1 flex-col overflow-y-auto">
              {shown === undefined ? (
                <Loading />
              ) : project && current.rows.length === 0 ? (
                <EmptySpace project={project} />
              ) : project ? (
                <>
                  <ul {...dropZone("pin")} className={cx("sidebar-drop flex flex-col gap-px", favourites.length === 0 && "min-h-2")}>
                    {favourites.map(row)}
                  </ul>
                  <ClearLine rows={current.rows} />
                  <ul {...dropZone("unpin")} className="sidebar-drop flex flex-1 flex-col gap-px">
                    {sections[0]![1].map(row)}
                    <li>
                      <NavRow className="text-faint-foreground" onClick={() => newSession(project.id)}>
                        <Plus />
                        New session
                      </NavRow>
                    </li>
                  </ul>
                </>
              ) : (
                sections.map(([title, each]) => each.length > 0 && (
                  <section key={title}>
                    <SectionLabel>{title}</SectionLabel>
                    <NavList>{each.map(row)}</NavList>
                  </section>
                ))
              )}
            </div>
          </div>
          <SidebarBottom spaces={spaces} current={current.id} active={active} owner={active ?? HOME} onSpace={onSpace} onNewSession={() => (project ? newSession(project.id) : newChat())} />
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
    <div role="status" aria-label="Loading sessions" className="flex flex-col gap-1 px-2 pt-2">
      {[0, 1, 2].map((each) => (
        <Skeleton key={each} className="h-6" />
      ))}
    </div>
  );
}
