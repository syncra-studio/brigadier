import { type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { NavList, NavRow } from "../components/nav";
import { SidebarPanel } from "../components/sidebar";
import { Skeleton } from "../components/skeleton";
import { newChat, newSession } from "../home/start";
import { Plus } from "../icons";
import { AddStrip, NextSpace } from "../projects/next-space";
import { type Project, useLeaving } from "../projects/projects";
import { clickRow, useArchiveKeys, useArchiveSplit, usePicked, archiveRows } from "../sessions/archive";
import { DeleteAsk } from "../sessions/archived";
import { matches, pressOf } from "../shortcuts";
import { useCommandHeld } from "../shell/tab-keys";
import { blocked } from "../shell/titlebar";
import { ask } from "../daemon";
import { showToast } from "../components/toast";
import { askRename, join, pin, place, rename, useShown } from "./actions";
import { SidebarBottom } from "./bottom";
import { LabelAsk } from "./labels";
import { RenameDialog } from "./menu";
import { useLanding, useNewProjectStep } from "./new-step";
import { Pins } from "./pins";
import { ProjectAsk } from "./project-row";
import { held, ROW_DRAG, SessionRowItem, tintOf, TAGS } from "./row";
import { ALL, ClearLine, EmptySpace, finished, NEW_SPACE, type Page, SectionLabel, type Space, SpaceHeader, TopPill } from "./space";
import { press, spring, SPRINGS } from "./motion";
import { useLibrarySwipe, useSpaceSwipe } from "./swipe";
import type { SessionRow } from "./words";
import { needsYou } from "../../../shared/rows";

/*
 * The app's sidebar (oRRjI, fn0j4): the top pill, the pinned places, then one space's sessions under its header: All, by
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
// A drag's place, else the last send; favourites by their pin, which a drag sets too.
const placeOf = (row: SessionRow) => row.placed ?? row.sent;
const byLastSend = (a: SessionRow, b: SessionRow) => placeOf(b) - placeOf(a) || b.id.localeCompare(a.id);
const byPin = (a: SessionRow, b: SessionRow) => b.pinned! - a.pinned! || byLastSend(a, b);

/** The key that sorts a row dropped `before` the row of that id (null: last) among `rows`, sorted by `keyOf` high first. */
function keyAt(rows: SessionRow[], before: string | null, keyOf: (row: SessionRow) => number) {
  const at = before === null ? rows.length : rows.findIndex((each) => each.id === before);
  const above = rows[at - 1] && keyOf(rows[at - 1]!);
  const below = rows[at] && keyOf(rows[at]!);
  if (above === undefined) return Math.max(Date.now(), (below ?? 0) + 1);
  // Last: a day below, so later drops between have room.
  return below === undefined ? above - 86_400_000 : Math.floor((above + below) / 2);
}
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
  /** In Rust's order, the foot's. */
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
  /** The Library shown while hidden, given every project's space (in the sidebar or not) and the rename, which only the sidebar has the rows for. */
  rail?: (sidebar: { spaces: Space[]; onRename: (row: SessionRow) => void }) => ReactNode;
  /** Settings' or Notes' nav, shown in place of the sessions [D225]. */
  nav?: ReactNode;
}) {
  const [renaming, setRenaming] = useState<SessionRow | null>(null);
  // The list a dragged row would drop in, the row it goes before (null: last), and where its line draws.
  const [drop, setDrop] = useState<{ zone: string; before: string | null; y: number } | null>(null);
  // The last nav stays drawn while it fades out, then goes.
  const lastNav = useRef(nav);
  if (nav) lastNav.current = nav;
  const [navGone, setNavGone] = useState(!nav);
  if (nav && navGone) setNavGone(false);
  const column = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const band = useRef<HTMLDivElement>(null);
  const edge = useRef<HTMLDivElement>(null);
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
  // The foot's icons in the order dragged, till Rust's list comes back with it.
  const [ordered, setOrdered] = useState<string[] | null>(null);
  const rustOrder = projects.map((each) => each.id).join(" ");
  useEffect(() => setOrdered(null), [rustOrder]);
  const orderProjects = (ids: string[]) => {
    setOrdered(ids);
    ask({ op: "run", args: ["projects", "order", ...ids] }, (reply) => {
      if (reply.ok) return;
      setOrdered(null);
      showToast(`Couldn't move the project: ${reply.message ?? reply.error ?? "it failed"}`, { tone: "error" });
    });
  };
  // Every space, All first then the projects in their order: the Library's. Those in the sidebar are its spaces: the foot's icons, the switcher's rows and ⌃1–9.
  const everySpace = useMemo<Space[]>(() => {
    const all = shown ?? NO_ROWS;
    // One not dragged goes after those dragged, as Rust puts it.
    const rank = (id: string) => (ordered ? ordered.indexOf(id) + 1 || ordered.length + 1 : 0);
    const live = projects.filter((project) => !leaving.has(project.id)).toSorted((a, b) => rank(a.id) - rank(b.id));
    return [{ id: ALL, rows: all }, ...live.map((project) => ({ id: project.id, project, rows: all.filter((row) => row.project === project.id) }))];
  }, [shown, projects, leaving, ordered]);
  const spaces = useMemo(() => everySpace.filter((each) => !each.project?.out_of_sidebar), [everySpace]);
  const spaceAt = Math.max(spaces.findIndex((each) => each.id === space), 0);
  const current = spaces[spaceAt]!;
  const newPage = useNewProjectStep(projects, space, viewport, track);
  const spaceIds = useMemo(() => spaces.map((each) => each.id), [spaces]);
  const slideIds = useMemo(() => (newPage.active ? [...spaceIds, NEW_SPACE] : spaceIds), [spaceIds, newPage.active]);
  const activeSlideId = newPage.active ? NEW_SPACE : current.id;
  const at = newPage.active ? spaces.length : spaceAt;
  // Each space's sorted sections, favourites and keyboard-walk order, pre-built so every slide stays ready during a swipe.
  const laid = useMemo(
    () =>
      spaces.map((each) => {
        const sorted = each.rows.toSorted(byLastSend);
        const favourites = sorted.filter((row) => row.pinned).toSorted(byPin);
        const rest = sorted.filter((row) => !row.pinned);
        if (!each.project) {
          const needs = rest.filter(needsYou);
          const working = rest.filter((row) => row.mark === "working");
          const quiet = rest.filter((row) => !needsYou(row) && row.mark !== "working");
          const sections: [string, SessionRow[]][] = [
            ["Needs you", needs],
            ["Working", working],
            ["Quiet", quiet],
          ];
          return { sections, favourites, order: [...favourites, ...needs, ...working, ...quiet] };
        }
        return { sections: [["", rest]] as [string, SessionRow[]][], favourites, order: [...favourites, ...rest] };
      }),
    [spaces],
  );
  const { order } = laid[spaceAt]!;
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);
  const goSlide = useCallback(
    (index: number) => {
      if (index === spaces.length) return newPage.open();
      newPage.close();
      if (spaces[index]) onSpace(spaces[index].id);
    },
    [spaces, onSpace, newPage.open, newPage.close],
  );
  const cssTint = useCallback((index: number) => getComputedStyle(document.documentElement).getPropertyValue(TINTS[index]!), []);
  const tintAt = useCallback(
    (index: number) => {
      if (index === spaces.length) return cssTint(newPage.tint);
      const project = spaces[index]?.project;
      return project ? cssTint(tintOf(project)) : getComputedStyle(document.documentElement).getPropertyValue("--color-ground-graphite");
    },
    [spaces, newPage.tint, cssTint],
  );
  const newStep = useMemo(
    () => ({ open: newPage.active, tint: () => cssTint(newPage.nextTint), onOpen: newPage.open, onSettled: newPage.settled }),
    [newPage.active, cssTint, newPage.nextTint, newPage.open, newPage.settled],
  );
  const { cancel: cancelSwipe, clearTint } = useSpaceSwipe(column, viewport, track, band, edge, activeSlideId, at, slideIds, goSlide, tintAt, newStep);
  useLanding(newPage, space, viewport, track);
  const handleDraftTint = useCallback(
    (tint: number | null) => {
      if (tint === null) return;
      clearTint();
      newPage.setDraftTint(tint);
    },
    [clearTint, newPage.setDraftTint],
  );
  const pickSpace = useCallback(
    (id: string) => {
      if (newPage.activeRef.current) {
        newPage.close();
        if (id !== current.id) onSpace(id);
        return;
      }
      if (id === current.id) cancelSwipe(spaceAt);
      else onSpace(id);
    },
    [current.id, spaceAt, cancelSwipe, onSpace, newPage.activeRef, newPage.close],
  );
  const clickNew = useCallback(() => {
    if (newPage.activeRef.current) cancelSwipe(spaces.length);
    else newPage.open();
  }, [cancelSwipe, spaces.length, newPage.activeRef, newPage.open]);
  const library = useRef<HTMLDivElement>(null);
  useLibrarySwipe(library);
  // Rows moving to their place or coming in inside the active space, on the row spring; not as the space changes.
  const spots = useRef<{ id: string; tops: Map<string, number> } | null>(null);
  useLayoutEffect(() => {
    const el = viewport.current?.querySelector<HTMLElement>("[data-space-active] [data-space-list]");
    if (!el) return;
    const was = spots.current?.id === current.id && spots.current.tops.size > 0 ? spots.current.tops : null;
    const tops = new Map<string, number>();
    const motion = spring(SPRINGS.row);
    for (const row of el.querySelectorAll<HTMLElement>("[data-row-id]")) {
      let top = 0;
      for (let node: HTMLElement | null = row; node && node !== el; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
      tops.set(row.dataset.rowId!, top);
      const before = was?.get(row.dataset.rowId!);
      if (!was || before === top) continue;
      if (before === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], motion);
      else row.animate([{ translate: `0 ${before - top}px` }, { translate: "0" }], motion);
    }
    spots.current = { id: current.id, tops };
  });

  // Holding ⌘: the first nine rows' ⌘1–9.
  const commandHeld = useCommandHeld();
  const latestRef = useRef({ order, active, activeRow, onOpen, current, spaces });
  latestRef.current = { order, active, activeRow, onOpen, current, spaces };
  const reveal = useCallback((id: string) => requestAnimationFrame(() => viewport.current?.querySelector(`[data-space-active] [data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" })), []);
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
      // ⌘1–9 the first nine rows; ⌃1–9 the spaces (⌥1–9 off macOS, where Ctrl is ⌘1–9's key).
      const digit = Number(event.key);
      const nth = cur.order[digit - 1];
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        "next-session": () => step(1),
        "previous-session": () => step(-1),
        "show-session": nth && !blocked() && (() => (cur.onOpen(nth.id), reveal(nth.id))),
        "show-space": digit >= 1 && digit <= 9 && (() => cur.spaces[digit - 1] && pickSpace(cur.spaces[digit - 1]!.id)),
        clear: !newPage.activeRef.current && cur.current.project && (() => archiveRows(cur.current.rows.filter(finished))),
        pin: cur.activeRow && (() => pin(cur.activeRow!, !cur.activeRow!.pinned)),
        rename: cur.activeRow && (() => setRenaming(cur.activeRow!)),
      }).find(([id, run]) => run && matches(event, id))?.[1];
      if (!action) return;
      event.preventDefault();
      action();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [reveal, pickSpace]);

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
  const row = (each: SessionRow, badged: boolean) => (
    <SessionRowItem
      key={each.id}
      row={each}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={page === null && each.id === active}
      badged={badged}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(each.id)}
      onClick={handleRowClick}
      onRename={setRenaming}
      keycap={commandHeld && order.indexOf(each) >= 0 && order.indexOf(each) < 9 ? pressOf(`CmdOrCtrl+${order.indexOf(each) + 1}`) : undefined}
    />
  );
  // A row dragged among the favourites pins it there, among the rest places it, unpinned (iKtFT); its line shows
  // where. In All, a row moves only within its own section.
  const dropZone = (zone: string, rows: SessionRow[], pinning: boolean) => ({
    "data-drop": drop?.zone === zone || undefined,
    style: (drop?.zone === zone ? { "--drop-y": `${drop.y}px` } : undefined) as CSSProperties | undefined,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(ROW_DRAG) || (!current.project && !rows.some((each) => each.id === held.id))) return;
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-row-id]")];
      const next = items.find((each) => each.getBoundingClientRect().top + each.offsetHeight / 2 > event.clientY);
      const last = items.at(-1);
      const y = next ? next.offsetTop : last ? last.offsetTop + last.offsetHeight : 0;
      const before = next?.dataset.rowId ?? null;
      // A tap on the trackpad at each new place it would drop.
      if (drop?.zone !== zone || drop.before !== before) window.brigadier?.haptic("generic");
      if (drop?.zone !== zone || drop.before !== before || drop.y !== y) setDrop({ zone, before, y });
    },
    onDragLeave: (event: DragEvent) => !event.currentTarget.contains(event.relatedTarget as Node) && setDrop(null),
    onDrop: (event: DragEvent) => {
      setDrop(null);
      const dropped = current.rows.find((each) => each.id === event.dataTransfer.getData(ROW_DRAG));
      if (!dropped || !drop) return;
      const others = rows.filter((each) => each.id !== dropped.id);
      const from = rows.indexOf(dropped);
      if (drop.before === dropped.id || (from !== -1 && others[from]?.id === (drop.before ?? undefined))) return;
      const at = keyAt(others, drop.before, pinning ? (each) => each.pinned! : placeOf);
      if (pinning) return pin(dropped, true, at);
      if (current.project && dropped.pinned) pin(dropped, false);
      place(dropped, at);
    },
  });
  return (
    <SidebarPanel
      rail={
        <div ref={library} className="h-full">
          {rail?.({ spaces: everySpace, onRename: setRenaming })}
        </div>
      }
      // A tile or a row's Pin or Archive gives as it's pressed, springing back.
      onPointerDown={(event) => {
        const target = event.target as Element;
        const tile = target.closest<HTMLElement>(".sidebar-tile");
        const action = target.closest<HTMLElement>("[data-row-id] > div > button");
        if (event.button === 0 && (tile || action)) press((tile ?? action)!, tile ? SPRINGS.tile : SPRINGS.action);
      }}
    >
      {/* The sessions and a page's nav share the one panel and crossfade: its column, width and edge stay [D225]. */}
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div ref={column} inert={Boolean(nav)} className={cx("sidebar-column col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5 transition-opacity duration-200", Boolean(nav) && "opacity-0")}>
          <TopPill active={active} row={activeRow} project={activeRow?.project ? projectOf.get(activeRow.project) : undefined} onRename={setRenaming} />
          <Pins active={active} rows={shown} />
          <div ref={viewport} className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip">
            <div ref={track} className="flex h-full w-full will-change-transform">
              {spaces.map((each, index) => {
                const { sections, favourites } = laid[index]!;
                const slideProject = each.project;
                const isHere = !newPage.active && index === spaceAt;
                return (
                  <div key={each.id} data-space-id={each.id} data-space-active={isHere || undefined} inert={!isHere} className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4">
                    <SpaceHeader spaces={spaces} current={each} active={active} onSpace={pickSpace} onNewProject={clickNew} />
                    {slideProject && <AddStrip project={slideProject} tuning={newPage.tuning === each.id} onDone={() => newPage.setTuning(null)} />}
                    <div data-space-list className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">
                      {shown === undefined ? (
                        <Loading />
                      ) : each.rows.length === 0 ? (
                        <EmptySpace project={slideProject} />
                      ) : slideProject ? (
                        <>
                          <ul {...(isHere ? dropZone("pin", favourites, true) : undefined)} className={cx("sidebar-drop flex flex-col gap-px", favourites.length === 0 && "min-h-2")}>
                            {favourites.map((item) => row(item, false))}
                          </ul>
                          <ClearLine rows={each.rows} />
                          <ul {...(isHere ? dropZone("rest", sections[0]![1], false) : undefined)} className="sidebar-drop flex flex-1 flex-col gap-px">
                            {sections[0]![1].map((item) => row(item, false))}
                            <li>
                              <NavRow className="text-faint-foreground" onClick={() => newSession(slideProject.id)}>
                                <Plus />
                                New session
                              </NavRow>
                            </li>
                          </ul>
                        </>
                      ) : (
                        <>
                          {/* Pinned sessions sit under the header here too, each with its project's badge. */}
                          {favourites.length > 0 && (
                            <ul {...(isHere ? dropZone("pin", favourites, true) : undefined)} className="sidebar-drop flex flex-col gap-px">
                              {favourites.map((item) => row(item, true))}
                            </ul>
                          )}
                          {sections.map(([title, items]) => items.length > 0 && (
                            <section key={title}>
                              <SectionLabel>{title}</SectionLabel>
                              <ul {...(isHere ? dropZone(title, items, false) : undefined)} className="sidebar-drop flex flex-col gap-px">
                                {items.map((item) => row(item, true))}
                              </ul>
                            </section>
                          ))}
                          <NavRow className="text-faint-foreground" onClick={newChat}>
                            <Plus />
                            New session
                          </NavRow>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              {newPage.mounted && (
                <div
                  key={NEW_SPACE}
                  data-space-id={NEW_SPACE}
                  data-space-active={newPage.active || undefined}
                  inert={!newPage.active}
                  className="flex h-full w-full shrink-0 flex-col px-2.5"
                >
                  <NextSpace key={newPage.epoch} initial={newPage.query} next={newPage.nextTint} active={newPage.active} offline={offline} onPreview={handleDraftTint} onCancel={newPage.close} />
                </div>
              )}
            </div>
            <div ref={edge} aria-hidden className="sidebar-new-edge" />
            <div ref={band} aria-hidden className="sidebar-new-band">
              <svg viewBox="0 0 28 28" fill="none" className="sidebar-new-svg">
                <circle cx="14" cy="14" r="12.25" className="sidebar-new-arc" />
                <path d="M14 9.5v9M9.5 14h9" className="sidebar-new-cross" />
              </svg>
            </div>
          </div>
          <SidebarBottom
            spaces={spaces}
            current={current.id}
            active={active}
            newActive={newPage.active}
            newTint={newPage.tint}
            onSpace={pickSpace}
            onNewProject={clickNew}
            onOrder={orderProjects}
            onJoin={(id, project) => {
              const dropped = shown?.find((each) => each.id === id);
              if (dropped && dropped.project !== project) join(dropped, project);
            }}
          />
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
