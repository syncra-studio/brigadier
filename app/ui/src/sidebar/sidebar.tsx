import { memo, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { SidebarPanel, useSidebar } from "../components/sidebar";
import { type Project, useLeaving } from "../projects/projects";
import { clickRow, typing, useArchiveKeys, useArchiveSplit, usePicked, archiveRows } from "../sessions/archive";
import { DeleteAsk } from "../sessions/archived";
import { matches, pressOf } from "../shortcuts";
import { copyCurrent } from "../shell/copy-current";
import { useCommandHeld } from "../shell/tab-keys";
import { blocked, tabsBlocked } from "../shell/titlebar";
import { askFolder, askRename, pin, rename, useShown } from "./actions";
import { activeSpace } from "./active";
import { SidebarBottom } from "./bottom";
import { type DropZone, useDropZones } from "./drop";
import { useNewChatInFolder } from "./folders";
import { expanded } from "./groups";
import { HeldChip } from "./held";
import { LabelAsk } from "./labels";
import { LivePullsEditor } from "./live";
import { RenameDialog } from "./menu";
import { useLanding } from "./landing";
import { pinOut } from "./pin-drag";
import { Pins, usePins } from "./pins";
import { ProjectAsk } from "./project-row";
import { SessionRowItem } from "./row";
import { type Lay, lay, Slide } from "./slide";
import { finished, type Space, TopPill } from "./space";
import { spaceGround, SpaceMark } from "./space-mark";
import { DeleteSpaceAsk, RemoveAllSpacesAsk } from "./space-menu";
import { draftPicks, draftSpace, editedSpace, keepDraft, newFolder, newSpace, putChat, putProject, type Spaces, useSpaces } from "./spaces";
import { glide, press, SPRINGS } from "./motion";
import { useSpaceSwipe } from "./swipe";
import { useWalk } from "./walk";
import { sameSidebarRow, type SessionRow } from "./words";
import { useWarmProjects } from "../projects/adding";
import { allSlide, nextProjectTint, spaceSlides } from "../../../shared/sidebar";
import { ALL_SPACES } from "../../../shared/spaces";
import { CreateSpace } from "./create-space";
import { SpacePage } from "./space-page";

/*
 * The app's sidebar (oRRjI, fn0j4): the top pill, the favorites, then one slide for each of the user's spaces
 * (slide.tsx), All spaces first with everything of theirs together. Every other is walled: its own projects, folders and chats. The foot has Settings, Keep awake, Usage, an icon
 * per space and + (bottom.tsx). Two fingers across the list, ⌃1–9 or an icon change the space; its colour tints the window (frame-ground). Pins and spaces are Rust's;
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
const NO_KEYCAPS: ReadonlyMap<string, string> = new Map();
const NO_PICKS: ReadonlySet<string> = new Set();
const NO_DROP: DropZone = () => ({});
// The window's tint while a swipe goes by, worked out on a hidden probe and cached by attribute set.
let tintProbe: HTMLElement | undefined;
const tintCache = new Map<string, string>();

function cssTint(look: Parameters<typeof spaceGround>[0]) {
  const entries = Object.entries(spaceGround(look));
  const key = `${document.documentElement.className}\0${entries.map(([k, v]) => `${k}=${v ?? ""}`).join("\0")}`;
  const hit = tintCache.get(key);
  if (hit !== undefined) return hit;
  const probe = (tintProbe ??= document.body.appendChild(Object.assign(document.createElement("span"), { hidden: true })));
  for (const [name, value] of entries) value === undefined ? probe.removeAttribute(name) : probe.setAttribute(name, String(value));
  const tint = getComputedStyle(probe).getPropertyValue("--tint");
  tintCache.set(key, tint);
  return tint;
}

type SidebarProps = {
  /** undefined until the first list arrives. */
  rows: SessionRow[] | undefined;
  /** In Rust's order. */
  projects: Project[];
  /** The open session's id. */
  active: string | null;
  /** The space showing. */
  space: string;
  onSpace: (space: string) => void;
  offline: boolean;
  onOpen: (id: string) => void;
  onNewSession: () => void;
  /** Settings' or Notes' nav, shown in place of the sessions [D225]. */
  nav?: ReactNode;
};

/**
 * The sidebar, drawn again only when a row it shows changes: a worker's tick, not a row of its own [D3012], keeps the
 * same list, so it never redraws the sidebar.
 */
export function AppSidebar({ rows, onNewSession, ...props }: SidebarProps) {
  const { active } = props;
  const previousRows = useRef(rows);
  useEffect(() => {
    // Deleting the open conversation returned Home in the old app.
    if (active && rows && previousRows.current?.some((row) => row.id === active) && !rows.some((row) => row.id === active)) onNewSession();
    previousRows.current = rows;
  }, [rows, active, onNewSession]);
  const latest = useRef(onNewSession);
  useLayoutEffect(() => void (latest.current = onNewSession));
  const newSession = useCallback(() => latest.current(), []);
  const shown = useRef(rows);
  const byId = useRef(new Map<string, SessionRow>());
  const next = rows?.reduce<SessionRow[]>((acc, row) => {
    if ((row as { worker?: unknown }).worker) return acc;
    const prev = byId.current.get(row.id);
    acc.push(prev && sameSidebarRow(prev, row) ? prev : row);
    return acc;
  }, []);
  if (!next || !shown.current || next.length !== shown.current.length || next.some((row, at) => row !== shown.current![at])) {
    shown.current = next;
    byId.current = new Map(next?.map((row) => [row.id, row]));
  }
  return <SidebarBody {...props} rows={shown.current} onNewSession={newSession} />;
}

const SidebarBody = memo(function SidebarBody({ rows, projects, active, space, onSpace, offline, onOpen, onNewSession, nav }: SidebarProps) {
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
  // A worker is its parent's, in its Workers tab, not a row of its own [D3012]; a project's leaving takes its sessions.
  const leaving = useLeaving();
  const sessions = useMemo(
    () => rows?.filter((row) => !(row as { worker?: unknown }).worker && !(row as { noteChat?: boolean }).noteChat && !(row.project && leaving.has(row.project))),
    [rows, leaving],
  );
  const { live: shown } = useArchiveSplit(useShown(sessions));
  const pickedList = usePicked();
  const picks = useMemo<ReadonlySet<string>>(() => (pickedList.length ? new Set(pickedList.map((each) => each.id)) : NO_PICKS), [pickedList]);
  const projectOf = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const seen = useSpaces();
  const draft = draftSpace.use();
  const edited = editedSpace.use();
  const more = expanded.use();
  // All spaces while it's on, then the user's spaces (a new one last till it's kept), each with its projects in the sidebar and its chats.
  // A schedule's run is the Scheduled page's, unless pinned or put in a folder; the phone, with no such page, lists it.
  // A favorite chat lives in the grid alone, leaving its list (the phone still lists it).
  const pins = usePins();
  const slides = useMemo<Space[]>(() => {
    const listed = projects.filter((project) => !leaving.has(project.id));
    const favorites = new Set(pins.flatMap((pin) => (pin.kind === "session" ? [pin.session] : [])));
    const own = (shown ?? NO_ROWS).filter((row) => !favorites.has(row.id) && (!row.schedule || row.pinned || seen.within(row)));
    const each = spaceSlides(draft ? [...seen.list, draft] : seen.list, own, listed, seen);
    return seen.all ? [allSlide(seen.all, own, listed, seen.within), ...each] : each;
  }, [shown, projects, leaving, seen, draft, pins]);
  const spaceAt = Math.max(slides.findIndex((each) => each.id === space), 0);
  const creating = draft !== null && space === draft.id;
  const editing = edited !== null && space === edited.id;
  const current = slides[spaceAt]!;
  // What a pull past All spaces' edge goes to: the first space from it, else it.
  const beyond = (space === ALL_SPACES ? slides[1] : slides[0])?.space;
  // ⌘K lists projects not added yet: looked for as the app starts.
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
  // Space settings left for another space change nothing.
  useEffect(() => {
    if (edited && !editing) editedSpace.set(null);
  }, [edited, editing]);
  const spaceIds = useMemo(() => slides.map((each) => each.id), [slides]);
  // Each slide's sorted parts and keyboard-walk order, pre-built so every slide stays ready during a swipe.
  // A favorite live folder lives in the grid alone, leaving its space list, like a favorite chat.
  const listedSeen = useMemo(() => {
    const favoriteFolders = new Set(pins.flatMap((pin) => (pin.kind === "folder" ? [pin.folder] : [])));
    return favoriteFolders.size ? { ...seen, folders: seen.folders.filter((folder) => !favoriteFolders.has(folder.id)) } : seen;
  }, [seen, pins]);
  const layCache = useRef(new Map<string, { each: Space; active: string | null; more: string[]; seen: Spaces; lay: Lay }>());
  const { laid, slideActives } = useMemo(() => {
    const prev = layCache.current;
    const next = new Map<string, { each: Space; active: string | null; more: string[]; seen: Spaces; lay: Lay }>();
    const actives: (string | null)[] = [];
    const out = slides.map((each) => {
      const slideActive = active && each.rows.some((r) => r.id === active) ? active : null;
      actives.push(slideActive);
      const hit = prev.get(each.id);
      const value = hit && hit.each === each && hit.active === slideActive && hit.more === more && hit.seen === listedSeen ? hit.lay : lay(each, slideActive, more, listedSeen);
      next.set(each.id, { each, active: slideActive, more, seen: listedSeen, lay: value });
      return value;
    });
    layCache.current = next;
    return { laid: out, slideActives: actives };
  }, [slides, active, more, listedSeen]);
  const only = slides.filter((slide) => slide.id !== ALL_SPACES).length === 1;
  const { order } = laid[spaceAt]!;
  const activeRow = useMemo(() => shown?.find((each) => each.id === active), [shown, active]);
  useArchiveKeys(shown ?? NO_ROWS, active, onNewSession);
  const goSlide = useCallback(
    (index: number) => {
      if (slides[index]) onSpace(slides[index].id);
    },
    [slides, onSpace],
  );
  const tintAt = useCallback(
    (index: number) => {
      if (index === slides.length) return cssTint({ name: "", colour: nextProjectTint(seen.list) });
      const own = slides[index]?.space;
      return own ? cssTint(own) : getComputedStyle(document.documentElement).getPropertyValue("--color-ground-graphite");
    },
    [slides, seen.list],
  );
  const makeSpace = useCallback(() => newSpace(seen.list), [seen.list]);
  // Past the last space a swipe makes a new one; while one is new, it's the last slide.
  const newStep = useMemo(() => ({ open: Boolean(draft), tint: () => cssTint({ name: "", colour: nextProjectTint(seen.list) }), onOpen: makeSpace }), [draft, seen.list, makeSpace]);
  const { cancel: cancelSwipe } = useSpaceSwipe(column, viewport, track, band, edge, current.id, spaceAt, spaceIds, goSlide, tintAt, newStep);
  useLanding(space, viewport, track);
  const pickSpace = useCallback(
    (id: string) => {
      // The one showing picked again: its list, from its settings.
      editedSpace.set(null);
      if (id === current.id) cancelSwipe(spaceAt);
      else onSpace(id);
    },
    [current.id, spaceAt, cancelSwipe, onSpace],
  );
  // Rows moving to their place or coming in inside the active space; not as the space changes or on unrelated row ticks.
  const activeLaid = laid[spaceAt]!;
  const glideKey = [
    current.id,
    shown === undefined ? "1" : "0",
    order.map((each) => each.id).join(","),
    activeLaid.pinned.map((each) => each.id).join(","),
    activeLaid.folders.map((f) => f.folder.id).join(","),
    activeLaid.groups.map((g) => g.key).join(","),
    activeLaid.sections.filter(([, items]) => items.length > 0).map(([title, items]) => `${title}:${items.map((each) => each.id).join(",")}`).join("|"),
  ].join("\0");
  useLayoutEffect(() => {
    const el = viewport.current?.querySelector<HTMLElement>("[data-space-active] [data-space-list]");
    if (el) glide(el, current.id);
  }, [glideKey]);

  const { setOpen } = useSidebar();
  const { focusRows, walk } = useWalk(pickedList.length > 0);

  // Holding ⌘: the first nine rows' ⌘1–9.
  const commandHeld = useCommandHeld();
  const keycaps = useMemo<ReadonlyMap<string, string>>(
    () => (commandHeld ? new Map(order.slice(0, 9).map((each, i) => [each.id, pressOf(`CmdOrCtrl+${i + 1}`)])) : NO_KEYCAPS),
    [commandHeld, order],
  );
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
      // E, Linear's one-key triage: only with a row focused (elsewhere a letter goes to the composer [D234]), on
      // the picked rows, else the focused one; never under the commander, a sheet, a dialog or a menu.
      const focused = document.activeElement?.closest("[data-sidebar=sidebar] [data-row-id]")?.getAttribute("data-row-id");
      const triage = !!focused && !typing(document.activeElement) && !tabsBlocked();
      const targets = cur.pickedList.length > 0 ? cur.pickedList : cur.order.filter((each) => each.id === focused);
      // The row below the last of them, else above the first: the keyboard stays in the list.
      const archiveNext = () => {
        const gone = new Set(targets.map((each) => each.id));
        const at = cur.order.findLastIndex((each) => gone.has(each.id));
        const next = cur.order.slice(at + 1).find((each) => !gone.has(each.id)) ?? cur.order.slice(0, at).findLast((each) => !gone.has(each.id));
        archiveRows(targets);
        if (!next || at < 0) return;
        cur.onOpen(next.id);
        reveal(next.id);
        // Focus follows, so the next E lands on it.
        requestAnimationFrame(() => viewport.current?.querySelector<HTMLElement>(`[data-space-active] [data-row-id="${CSS.escape(next.id)}"] > [data-nav-row]`)?.focus());
      };
      // ⌘1–9 the first nine rows; ⌃1–9 the spaces (⌥1–9 off macOS, where Ctrl is ⌘1–9's key).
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
        clear: () => archiveRows(cur.current.rows.filter(finished)),
        pin: cur.activeRow && (() => pin(cur.activeRow!, !cur.activeRow!.pinned)),
        "focus-sidebar": () => focusRows(),
        "copy-current": copyCurrent,
        rename: cur.activeRow && (() => setRenaming(cur.activeRow!)),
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

  // ⌘K's New folder: the sidebar shown.
  useEffect(() => {
    const add = () => {
      setOpen(true);
      void newFolder({ space: activeSpace(), project: null, parent: null, place: Date.now() }, []);
    };
    askFolder.addEventListener("ask", add);
    return () => askFolder.removeEventListener("ask", add);
  }, [setOpen]);

  useNewChatInFolder(active, seen.ofRow);
  const handleRowClick = useCallback((event: MouseEvent, each: SessionRow) => {
    const cur = latestRef.current;
    clickRow(event, each, cur.order, cur.active, cur.onOpen);
  }, []);
  const row = (each: SessionRow, badged: boolean, indent = 0) => (
    <SessionRowItem
      key={each.id}
      row={each}
      indent={indent}
      project={each.project === null ? undefined : projectOf.get(each.project)}
      active={each.id === active}
      badged={badged}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(each.id)}
      onClick={handleRowClick}
      onRename={setRenaming}
      keycap={keycaps.get(each.id)}
    />
  );
  const zone = useDropZones(current.rows);
  // A new space is kept by what's moved into it.
  const into = (to: string) => (to === draft?.id ? keepDraft() : Promise.resolve(true));
  // All spaces holds everything already.
  const moveProject = (id: string, to: string) => {
    const project = projectOf.get(id);
    if (project && to !== ALL_SPACES && seen.ofProject(project) !== to) void into(to).then((kept) => kept && putProject(project, to));
  };
  return (
    <SidebarPanel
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
          {/* New space's Create page over the column the space lives in, or Space settings under the space's name; its list kept under either for the swipe. */}
          <div className="grid min-h-0 flex-1 grid-rows-1">
            <div inert={creating} className={cx("col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5", creating && "undrawn")}>
              <TopPill spaces={slides} current={current} active={active} settings={editing} onSpace={pickSpace} onNewSpace={makeSpace} />
              <div className="grid min-h-0 flex-1 grid-rows-1">
                <div inert={editing} className={cx("col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5", editing && "undrawn")}>
                  <Pins active={active} rows={shown} row={row} />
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
                            only={only}
                            active={slideActives[index] ?? null}
                            loading={shown === undefined}
                            projectOf={projectOf}
                            offline={offline}
                            picks={picks}
                            keycaps={index === spaceAt ? keycaps : NO_KEYCAPS}
                            onOpen={onOpen}
                            onClick={handleRowClick}
                            onRename={setRenaming}
                            zone={index === spaceAt ? zone : NO_DROP}
                            onNewSpace={makeSpace}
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
                      {beyond && <span className="sidebar-new-mark"><SpaceMark space={beyond} size="size-3.5" /></span>}
                    </div>
                  </div>
                </div>
                {editing && <SpacePage key={edited.id} space={current.space!} projects={current.projects ?? []} rows={current.rows} />}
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
            onChat={(id, to) => {
              const held = shown?.find((each) => each.id === id);
              if (!held) return undefined;
              const from = seen.ofRow(held);
              if (to && to !== ALL_SPACES && !held.project && to !== from) void into(to).then((kept) => kept && putChat(held, to));
              return { at: from, loose: !held.project };
            }}
            onProject={moveProject}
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
      <RemoveAllSpacesAsk />
      <LabelAsk />
      <LivePullsEditor />
      <ProjectAsk />
      <RenameDialog row={renaming} onClose={() => setRenaming(null)} onRename={(title, branch) => renaming && rename(renaming, title, branch)} />
    </SidebarPanel>
  );
});
