import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { SidebarPanel } from "../components/sidebar";
import { NextSpace } from "../projects/next-space";
import { type Project, useLeaving } from "../projects/projects";
import { clickRow, useArchiveKeys, useArchiveSplit, usePicked, archiveRows } from "../sessions/archive";
import { DeleteAsk } from "../sessions/archived";
import { matches, pressOf } from "../shortcuts";
import { useCommandHeld } from "../shell/tab-keys";
import { blocked } from "../shell/titlebar";
import { askRename, pin, rename, useShown } from "./actions";
import { SidebarBottom } from "./bottom";
import { placeOf, useDropZones } from "./drop";
import { useNewChatInFolder } from "./folders";
import { expanded } from "./groups";
import { HeldChip } from "./held";
import { LabelAsk } from "./labels";
import { RenameDialog } from "./menu";
import { useLanding, useNewProjectStep } from "./new-step";
import { Pins } from "./pins";
import { ProjectAsk } from "./project-row";
import { SessionRowItem, tintOf, TAGS } from "./row";
import { lay, Slide } from "./slide";
import { ALL, finished, NEW_SPACE, type Page, type Space, TopPill } from "./space";
import { DeleteSpaceAsk } from "./space-menu";
import { draftSpace, keepDraft, namingSpace, newFolder, newSpace, orderSpaces, putChat, putProject, useSpaces } from "./spaces";
import { nextMove, press, spring, SPRINGS } from "./motion";
import { useLibrarySwipe, useSpaceSwipe } from "./swipe";
import type { SessionRow } from "./words";
import { nextProjectTint } from "../projects/adding";

/*
 * The app's sidebar (oRRjI, fn0j4): the top pill, the pinned places, then one slide under its header: the Inbox, every
 * chat by what needs you, what works and the rest, each badged with its space; or one of the user's spaces, its chats and
 * projects as groups (slide.tsx). The foot has the Library, the Inbox, every space's icon and +. Two fingers across the
 * list, ⌃1–9 or a foot icon change the space; its colour tints the window (frame-ground). Pins and spaces are Rust's;
 * the space showing, width and fold are this window's.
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
  /** In Rust's order. */
  projects: Project[];
  /** The open session's id. */
  active: string | null;
  /** The space showing: ALL (the Inbox) or one of the user's. */
  space: string;
  onSpace: (space: string) => void;
  /** The page a tile opens, showing: its tile lit and no row. */
  page: Page | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onNewSession: () => void;
  /** The Library shown while hidden, given every project (in the sidebar or not) with its chats and the rename, which only the sidebar has the rows for. */
  rail?: (sidebar: { spaces: Space[]; onRename: (row: SessionRow) => void }) => ReactNode;
  /** Settings' or Notes' nav, shown in place of the sessions [D225]. */
  nav?: ReactNode;
}) {
  const [renaming, setRenaming] = useState<SessionRow | null>(null);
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
  const seen = useSpaces();
  const draft = draftSpace.use();
  const naming = namingSpace.use();
  const more = expanded.use();
  // Every project with its chats, in Rust's order: the Library's.
  const everyProject = useMemo<Space[]>(() => {
    const all = shown ?? NO_ROWS;
    return projects.filter((project) => !leaving.has(project.id)).map((project) => ({ id: project.id, project, rows: all.filter((row) => row.project === project.id) }));
  }, [shown, projects, leaving]);
  // The Inbox, then the user's spaces (a new one last till it's kept), each with its projects in the sidebar and its chats.
  const slides = useMemo<Space[]>(() => {
    const all = shown ?? NO_ROWS;
    const listed = everyProject.flatMap((each) => (each.project!.out_of_sidebar ? [] : [each.project!]));
    const hidden = (row: SessionRow) => row.project !== null && !listed.some((each) => each.id === row.project);
    return [
      { id: ALL, rows: all },
      ...(draft ? [...seen.list, draft] : seen.list).map((each) => ({
        id: each.id,
        space: each,
        projects: listed.filter((project) => seen.ofProject(project) === each.id),
        rows: all.filter((row) => !hidden(row) && seen.ofRow(row) === each.id),
      })),
    ];
  }, [shown, everyProject, seen, draft]);
  const spaceAt = Math.max(slides.findIndex((each) => each.id === space), 0);
  const current = slides[spaceAt]!;
  const newPage = useNewProjectStep(projects, space, viewport, track);
  // Left untouched, a new space goes as soon as another shows.
  const was = useRef(space);
  useEffect(() => {
    if (draft && was.current === draft.id && space !== draft.id) {
      draftSpace.set(null);
      if (namingSpace.get() === draft.id) namingSpace.set(null);
    }
    was.current = space;
  }, [space, draft]);
  const spaceIds = useMemo(() => slides.map((each) => each.id), [slides]);
  const slideIds = useMemo(() => (newPage.active ? [...spaceIds, NEW_SPACE] : spaceIds), [spaceIds, newPage.active]);
  const activeSlideId = newPage.active ? NEW_SPACE : current.id;
  const at = newPage.active ? slides.length : spaceAt;
  // Each slide's sorted parts and keyboard-walk order, pre-built so every slide stays ready during a swipe.
  const laid = useMemo(() => slides.map((each) => lay(each, active, more, seen)), [slides, active, more, seen]);
  const { order } = laid[spaceAt]!;
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);
  const goSlide = useCallback(
    (index: number) => {
      if (index === slides.length) return newPage.open();
      newPage.close();
      if (slides[index]) onSpace(slides[index].id);
    },
    [slides, onSpace, newPage.open, newPage.close],
  );
  const cssTint = useCallback((index: number) => getComputedStyle(document.documentElement).getPropertyValue(TINTS[index]!), []);
  const tintAt = useCallback(
    (index: number) => {
      if (index === slides.length) return cssTint(newPage.tint);
      const own = slides[index]?.space;
      return own ? cssTint(tintOf(own)) : getComputedStyle(document.documentElement).getPropertyValue("--color-ground-graphite");
    },
    [slides, newPage.tint, cssTint],
  );
  const makeSpace = useCallback(() => newSpace(seen.list), [seen.list]);
  // Past the last space a swipe makes a new one; while one is new, or New project shows, it's the last slide.
  const newStep = useMemo(
    () => ({ open: newPage.active || Boolean(draft), tint: () => cssTint(nextProjectTint(seen.list)), onOpen: makeSpace, onSettled: newPage.settled }),
    [newPage.active, draft, cssTint, seen.list, makeSpace, newPage.settled],
  );
  const { cancel: cancelSwipe } = useSpaceSwipe(column, viewport, track, band, edge, activeSlideId, at, slideIds, goSlide, tintAt, newStep);
  useLanding(newPage, space, viewport, track);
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
  const library = useRef<HTMLDivElement>(null);
  useLibrarySwipe(library);
  // Rows moving to their place or coming in inside the active space, on the row spring; not as the space changes.
  const spots = useRef<{ id: string; tops: Map<string, number> } | null>(null);
  useLayoutEffect(() => {
    const el = viewport.current?.querySelector<HTMLElement>("[data-space-active] [data-space-list]");
    if (!el) return;
    const was = spots.current?.id === current.id && spots.current.tops.size > 0 ? spots.current.tops : null;
    const tops = new Map<string, number>();
    // A folder opening or closing moves them its own way, once.
    const motion = nextMove.how ?? spring(SPRINGS.row);
    nextMove.how = undefined;
    // Each row, and each folder's and group's own row.
    for (const row of el.querySelectorAll<HTMLElement>("[data-row-id], [data-flip]")) {
      const id = row.dataset.rowId ?? row.dataset.flip!;
      let top = 0;
      for (let node: HTMLElement | null = row; node && node !== el; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
      tops.set(id, top);
      const before = was?.get(id);
      if (!was || before === top) continue;
      if (before === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], motion);
      else row.animate([{ translate: `0 ${before - top}px` }, { translate: "0" }], motion);
    }
    spots.current = { id: current.id, tops };
  });

  // Holding ⌘: the first nine rows' ⌘1–9.
  const commandHeld = useCommandHeld();
  const latestRef = useRef({ order, active, activeRow, onOpen, current, slides });
  latestRef.current = { order, active, activeRow, onOpen, current, slides };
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
      // ⌘1–9 the first nine rows; ⌃1–9 the Inbox then the spaces (⌥1–9 off macOS, where Ctrl is ⌘1–9's key).
      const digit = Number(event.key);
      const nth = cur.order[digit - 1];
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        "next-session": () => step(1),
        "previous-session": () => step(-1),
        "show-session": nth && !blocked() && (() => (cur.onOpen(nth.id), reveal(nth.id))),
        "show-space": digit >= 1 && digit <= 9 && (() => cur.slides[digit - 1] && pickSpace(cur.slides[digit - 1]!.id)),
        clear: !newPage.activeRef.current && cur.current.space && (() => archiveRows(cur.current.rows.filter(finished))),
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

  useNewChatInFolder(active);
  // New Folder from a chat's menu: where the chat is, holding it.
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const newFolderOf = useCallback((each: SessionRow) => {
    const { ofRow, within, folders } = seenRef.current;
    const parent = within(each);
    void newFolder({ space: ofRow(each), project: each.project, parent: folders.some((one) => one.id === parent) ? parent : null, place: placeOf(each) }, [each.id]);
  }, []);
  const handleRowClick = useCallback((event: MouseEvent, each: SessionRow) => {
    const cur = latestRef.current;
    clickRow(event, each, cur.order, cur.active, cur.onOpen);
  }, []);
  const spaceOf = (each: SessionRow) => slides.find((slide) => slide.id === seen.ofRow(each))?.space;
  const row = (each: SessionRow, badged: boolean, indent = false) => (
    <SessionRowItem
      key={each.id}
      row={each}
      indent={indent}
      onNewFolder={current.space && !each.pinned && !each.archived ? newFolderOf : undefined}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={page === null && each.id === active}
      badged={badged}
      badge={badged && !current.space ? spaceOf(each) : undefined}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(each.id)}
      onClick={handleRowClick}
      onRename={setRenaming}
      keycap={commandHeld && order.indexOf(each) >= 0 && order.indexOf(each) < 9 ? pressOf(`CmdOrCtrl+${order.indexOf(each) + 1}`) : undefined}
    />
  );
  const zone = useDropZones(current.rows);
  // A new space is kept by what's moved into it.
  const into = (to: string) => (to === draft?.id ? keepDraft() : Promise.resolve(true));
  return (
    <SidebarPanel
      rail={
        <div ref={library} className="h-full">
          {rail?.({ spaces: [{ id: ALL, rows: shown ?? NO_ROWS }, ...everyProject], onRename: setRenaming })}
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
            {/* Faded at its sides, so a slide's words going by fade out rather than stop mid-word. */}
            <div className="sidebar-slides flex min-w-0 flex-1">
              <div ref={track} className="flex h-full w-full will-change-transform">
                {slides.map((each, index) => (
                  <Slide
                    key={each.id}
                    each={each}
                    laid={laid[index]!}
                    here={!newPage.active && index === spaceAt}
                    slides={slides}
                    active={active}
                    loading={shown === undefined}
                    projects={projects}
                    naming={naming === each.id}
                    tuning={newPage.tuning}
                    onTuned={() => newPage.setTuning(null)}
                    onSpace={pickSpace}
                    row={row}
                    zone={zone}
                  />
                ))}
                {newPage.mounted && (
                  <div key={NEW_SPACE} data-space-id={NEW_SPACE} data-space-active={newPage.active || undefined} inert={!newPage.active} className="flex h-full w-full shrink-0 flex-col px-2.5">
                    <NextSpace key={newPage.epoch} initial={newPage.query} next={newPage.nextTint} active={newPage.active} offline={offline} onPreview={(tint) => tint !== null && newPage.setDraftTint(tint)} onCancel={newPage.close} />
                  </div>
                )}
              </div>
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
            spaces={slides}
            current={current.id}
            draft={draft?.id ?? null}
            active={active}
            onSpace={pickSpace}
            onNewSpace={makeSpace}
            onOrder={(ids) => void orderSpaces(ids)}
            onChat={(id, to) => {
              const held = shown?.find((each) => each.id === id);
              if (!held) return undefined;
              const from = seen.ofRow(held);
              if (to && to !== ALL && !held.project && to !== from) void into(to).then((kept) => kept && putChat(held, to));
              return { at: from, loose: !held.project };
            }}
            onProject={(id, to) => {
              const project = projectOf.get(id);
              if (project && to !== ALL && seen.ofProject(project) !== to) void into(to).then((kept) => kept && putProject(project, to));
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
      <HeldChip />
      <DeleteAsk />
      <DeleteSpaceAsk
        counts={(id) => {
          const slide = slides.find((each) => each.id === id);
          return { projects: slide?.projects?.length ?? 0, chats: slide?.rows.filter((each) => !each.project).length ?? 0 };
        }}
      />
      <LabelAsk />
      <ProjectAsk />
      <RenameDialog row={renaming} onClose={() => setRenaming(null)} onRename={(title, branch) => renaming && rename(renaming, title, branch)} />
    </SidebarPanel>
  );
}
