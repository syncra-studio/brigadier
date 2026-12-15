import { type KeyboardEvent as KeyPress, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { SidebarPanel, useSidebar } from "../components/sidebar";
import { type Project, useLeaving } from "../projects/projects";
import { clickRow, typing, useArchiveKeys, useArchiveSplit, usePicked, archiveRows } from "../sessions/archive";
import { DeleteAsk } from "../sessions/archived";
import { matches, pressOf } from "../shortcuts";
import { copyCurrent } from "../shell/copy-current";
import { useCommandHeld } from "../shell/tab-keys";
import { blocked, tabsBlocked } from "../shell/titlebar";
import { askFolder, askRename, pin, rename, unread, useShown } from "./actions";
import { SidebarBottom } from "./bottom";
import { placeOf, useDropZones } from "./drop";
import { useNewChatInFolder } from "./folders";
import { expanded } from "./groups";
import { HeldChip } from "./held";
import { spaceToAdd } from "./here";
import { LabelAsk } from "./labels";
import { RenameDialog } from "./menu";
import { useLanding } from "./landing";
import { pinOut } from "./pin-drag";
import { Pins } from "./pins";
import { ProjectAsk } from "./project-row";
import { SessionRowItem, tintOf, TAGS } from "./row";
import { lay, Slide, snoozedOpen } from "./slide";
import { ALL, finished, type Space, TopPill } from "./space";
import { DeleteSpaceAsk } from "./space-menu";
import { draftPicks, draftSpace, keepDraft, namingSpace, newFolder, newSpace, orderSpaces, putChat, putProject, useSpaces } from "./spaces";
import { nextMove, press, spring, SPRINGS } from "./motion";
import { useLibrarySwipe, useSpaceSwipe } from "./swipe";
import type { SessionRow } from "./words";
import { nextProjectTint, useWarmProjects } from "../projects/adding";
import { CreateSpace } from "./create-space";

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
/** The sidebar's rows the keyboard walks, top to bottom: the space's showing, or a page's nav in its place. */
const navRows = () => [...document.querySelectorAll<HTMLElement>("[data-sidebar=sidebar] [data-nav-row]:not([aria-haspopup])")].filter((each) => !each.closest("[inert]"));
const HOLDS_ROWS = "[data-folder-id], [data-group-id]";
// The window's tint while a swipe goes by, worked out on this.
let tintProbe: HTMLElement | undefined;

export function AppSidebar({
  rows,
  projects,
  active,
  space,
  onSpace,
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
  const creating = draft !== null && space === draft.id;
  const current = slides[spaceAt]!;
  // ⌘K and the Library list projects not added yet: looked for as the app starts.
  useWarmProjects();
  // Left untouched, a new space goes as soon as another shows.
  const was = useRef(space);
  useEffect(() => {
    if (draft && was.current === draft.id && space !== draft.id) {
      draftSpace.set(null);
      draftPicks.set([]);
    }
    was.current = space;
  }, [space, draft]);
  const spaceIds = useMemo(() => slides.map((each) => each.id), [slides]);
  // Each slide's sorted parts and keyboard-walk order, pre-built so every slide stays ready during a swipe.
  const snoozeOpen = snoozedOpen.use();
  const laid = useMemo(() => slides.map((each) => lay(each, active, more, seen, snoozeOpen)), [slides, active, more, seen, snoozeOpen]);
  const { order } = laid[spaceAt]!;
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);
  const goSlide = useCallback(
    (index: number) => {
      if (slides[index]) onSpace(slides[index].id);
    },
    [slides, onSpace],
  );
  // As theme.css's [data-tint] works it out, the tile eased into the ground by the space's intensity: read off a probe.
  const cssTint = useCallback((index: number, intensity?: number | null) => {
    const probe = (tintProbe ??= document.body.appendChild(Object.assign(document.createElement("span"), { hidden: true })));
    probe.dataset.tint = String(index);
    if (intensity == null) delete probe.dataset.intensity;
    else probe.dataset.intensity = String(intensity);
    return getComputedStyle(probe).getPropertyValue("--tint");
  }, []);
  const tintAt = useCallback(
    (index: number) => {
      if (index === slides.length) return cssTint(nextProjectTint(seen.list));
      const own = slides[index]?.space;
      return own ? cssTint(tintOf(own), own.intensity) : getComputedStyle(document.documentElement).getPropertyValue("--color-ground-graphite");
    },
    [slides, seen.list, cssTint],
  );
  const makeSpace = useCallback(() => newSpace(seen.list), [seen.list]);
  // Past the last space a swipe makes a new one; while one is new, it's the last slide.
  const newStep = useMemo(
    () => ({ open: Boolean(draft), tint: () => cssTint(nextProjectTint(seen.list)), onOpen: makeSpace }),
    [draft, cssTint, seen.list, makeSpace],
  );
  const { cancel: cancelSwipe } = useSpaceSwipe(column, viewport, track, band, edge, current.id, spaceAt, spaceIds, goSlide, tintAt, newStep);
  useLanding(space, viewport, track);
  const pickSpace = useCallback(
    (id: string) => {
      if (id === current.id) cancelSwipe(spaceAt);
      else onSpace(id);
    },
    [current.id, spaceAt, cancelSwipe, onSpace],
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

  // ⇧⌘B: the keyboard on the open chat's row, else the first; again, or Esc, back where it was.
  const { setOpen, setLibrary } = useSidebar();
  const cameFrom = useRef<HTMLElement>(null);
  const giveBack = () => {
    const to = cameFrom.current;
    cameFrom.current = null;
    // Gone with the chat it was in: the one open now's composer.
    (to?.isConnected && to !== document.body ? to : document.querySelector<HTMLElement>("[data-slot=composer-card] [contenteditable=true]"))?.focus();
    return Boolean(to);
  };
  const focusRows = useCallback(() => {
    if (document.activeElement?.closest("[data-sidebar=sidebar]") && giveBack()) return;
    cameFrom.current = document.activeElement as HTMLElement;
    setLibrary(false);
    setOpen(true);
    // A frame on, it's shown and takes focus.
    requestAnimationFrame(() => {
      const all = navRows();
      (all.find((each) => each.ariaCurrent === "page") ?? all[0])?.focus();
    });
  }, [setOpen, setLibrary]);
  // Up and Down go row to row; Left folds a folder or group, else goes to the one it's in; Right opens it, else goes in.
  const walk = (event: KeyPress<HTMLElement>) => {
    const all = navRows();
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0 || event.defaultPrevented) return;
    const row = all[at]!;
    const is = (id: string) => matches(event.nativeEvent, id);
    if (is("walk-sidebar")) all[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    else if (is("fold")) {
      const open = row.ariaExpanded === "true";
      const left = event.key === "ArrowLeft";
      if (row.ariaExpanded && open === left) row.click();
      else if (left) {
        const headOf = (box?: Element | null) => box?.querySelector<HTMLElement>("[data-nav-row]");
        const box = row.closest(HOLDS_ROWS);
        (headOf(box) === row ? headOf(box!.parentElement!.closest(HOLDS_ROWS)) : headOf(box))?.focus();
      } else if (open) all[at + 1]?.focus();
    } else if (!(event.key === "Escape" && pickedList.length === 0 && giveBack())) return;
    event.preventDefault();
  };

  // Holding ⌘: the first nine rows' ⌘1–9.
  const commandHeld = useCommandHeld();
  const latestRef = useRef({ order, active, activeRow, onOpen, current, slides, pickedList });
  latestRef.current = { order, active, activeRow, onOpen, current, slides, pickedList };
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
      // U and E, Linear's one-key triage: only with a row focused (elsewhere a letter goes to the composer [D234]), on
      // the picked rows, else the focused one; never under the commander, a sheet, a dialog or a menu.
      const focused = document.activeElement?.closest("[data-sidebar=sidebar] [data-row-id]")?.getAttribute("data-row-id");
      const triage = !!focused && !typing(document.activeElement) && !tabsBlocked();
      const targets = cur.pickedList.length > 0 ? cur.pickedList : cur.order.filter((each) => each.id === focused);
      const markUnread = () => {
        const done = targets.filter((each) => each.finished > 0);
        const on = !done.every((each) => each.mark === "unread");
        for (const each of done) unread(each, on);
      };
      // The row below the last of them, else above the first: the keyboard stays in the list.
      const archiveNext = () => {
        const gone = new Set(targets.map((each) => each.id));
        const at = cur.order.findLastIndex((each) => gone.has(each.id));
        const next = cur.order.slice(at + 1).find((each) => !gone.has(each.id)) ?? cur.order.slice(0, at).findLast((each) => !gone.has(each.id));
        archiveRows(targets);
        if (!next || at < 0) return;
        cur.onOpen(next.id);
        reveal(next.id);
        // Focus follows, so the next E or U lands on it.
        requestAnimationFrame(() => viewport.current?.querySelector<HTMLElement>(`[data-space-active] [data-row-id="${CSS.escape(next.id)}"] > [data-nav-row]`)?.focus());
      };
      // ⌘1–9 the first nine rows; ⌃1–9 the Inbox then the spaces (⌥1–9 off macOS, where Ctrl is ⌘1–9's key).
      const digit = Number(event.code.slice(-1));
      const stepSpace = (by: number) => {
        const to = cur.slides[cur.slides.indexOf(cur.current) + by];
        if (to) pickSpace(to.id);
      };
      const nth = cur.order[digit - 1];
      const action = Object.entries({
        "next-waiting": nextNeedingYou,
        "next-session": () => step(1),
        "previous-session": () => step(-1),
        "show-session": nth && !blocked() && (() => (cur.onOpen(nth.id), reveal(nth.id))),
        "show-space": digit >= 1 && digit <= 9 && (() => cur.slides[digit - 1] && pickSpace(cur.slides[digit - 1]!.id)),
        "previous-space": () => stepSpace(-1),
        "next-space": () => stepSpace(1),
        clear: cur.current.space && (() => archiveRows(cur.current.rows.filter(finished))),
        pin: cur.activeRow && (() => pin(cur.activeRow!, !cur.activeRow!.pinned)),
        "focus-sidebar": () => focusRows(),
        "copy-current": copyCurrent,
        rename: cur.activeRow && (() => setRenaming(cur.activeRow!)),
        "mark-unread": triage && targets.length > 0 && markUnread,
        "archive-next": triage && targets.length > 0 && archiveNext,
      }).find(([id, run]) => run && matches(event, id))?.[1];
      if (!action) return;
      event.preventDefault();
      action();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [reveal, pickSpace, focusRows]);

  // The open chat's /rename opens its form [D54].
  useEffect(() => {
    const open = () => latestRef.current.activeRow && setRenaming(latestRef.current.activeRow);
    askRename.addEventListener("ask", open);
    return () => askRename.removeEventListener("ask", open);
  }, []);

  // ⌘K's New folder: the sidebar shown, and from the Inbox the space its adds go to.
  useEffect(() => {
    const add = () => {
      const { current, slides } = latestRef.current;
      const to = current.space ? current.id : (slides.find((each) => each.id === spaceToAdd()) ?? slides[1])!.id;
      setLibrary(false);
      setOpen(true);
      onSpace(to);
      void newFolder({ space: to, project: null, parent: null, place: Date.now() }, []);
    };
    askFolder.addEventListener("ask", add);
    return () => askFolder.removeEventListener("ask", add);
  }, [setOpen, setLibrary, onSpace]);

  useNewChatInFolder(active);
  // New Folder from a chat's menu: where the chat is, holding it.
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const newFolderOf = useCallback((each: SessionRow) => {
    const { ofRow, within, folders } = seenRef.current;
    // A run in a live folder: the new one beside that folder, the run taken out.
    const at = folders.find((one) => one.id === within(each));
    void newFolder({ space: ofRow(each), project: each.project, parent: (at?.live ? at.parent : at?.id) ?? null, place: placeOf(each) }, [each.id]);
  }, []);
  const handleRowClick = useCallback((event: MouseEvent, each: SessionRow) => {
    const cur = latestRef.current;
    clickRow(event, each, cur.order, cur.active, cur.onOpen);
  }, []);
  const spaceOf = (each: SessionRow) => slides.find((slide) => slide.id === seen.ofRow(each))?.space;
  const row = (each: SessionRow, badged: boolean, indent = 0) => (
    <SessionRowItem
      key={each.id}
      row={each}
      indent={indent}
      onNewFolder={current.space && !each.pinned && !each.archived ? newFolderOf : undefined}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={each.id === active}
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
      onKeyDown={walk}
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
          {/* New space's Create page, in the column the space will live in; its list kept under it for the swipe. */}
          <div className="grid min-h-0 flex-1 grid-rows-1">
            <div inert={creating} className={cx("col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5", creating && "invisible")}>
              <TopPill active={active} row={activeRow} project={activeRow?.project ? projectOf.get(activeRow.project) : undefined} onRename={setRenaming} />
              <Pins active={active} rows={shown} />
              <div ref={viewport} className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip" {...pinOut}>
                {/* Faded at its sides, so a slide's words going by fade out rather than stop mid-word. */}
                <div className="sidebar-slides flex min-w-0 flex-1">
                  <div ref={track} className="flex h-full w-full will-change-transform">
                    {slides.map((each, index) => (
                      <Slide
                        key={each.id}
                        each={each}
                        laid={laid[index]!}
                        here={index === spaceAt}
                        slides={slides}
                        active={active}
                        loading={shown === undefined}
                        naming={naming === each.id}
                        onSpace={pickSpace}
                        row={row}
                        zone={zone}
                      />
                    ))}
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
            </div>
            {creating && <CreateSpace key={draft.id} draft={draft} projects={projects} seen={seen} />}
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
