import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { type ComponentProps, type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { useSidebar } from "../components/sidebar";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ask, useDaemon } from "../daemon";
import { newSession } from "../home/start";
import { Archive, ArrowLeft, DotsHorizontal, Pencil, Plugin, Plus, Settings, Unarchive } from "../icons";
import { DragDots } from "../icons/note";
import { Stack, StickyNote } from "../icons/tab";
import { errorText, run, store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import { SearchField } from "../settings/archived-toolbar";
import { openSettings } from "../settings/shell";
import { keysOf, matches } from "../shortcuts";
import { ExtensionsPane, NotesPane } from "./library-panes";
import { askProjectRename, ProjectMenuItems } from "./project-row";
import { ProjectBadge, SessionRowItem } from "./row";
import type { Space } from "./space";
import { UpdatesRow } from "./updates";
import type { SessionRow } from "./words";

/*
 * The Library: takes the window's edge with no row above it. Its rail holds four parts (Projects, Notes, Extensions,
 * Archive) with the traffic lights inside its top, and at its foot only a left arrow back to the sidebar and the gear.
 * Beside a hairline sits the bare pane on the window's ground, wide for Projects and ~336px for the rest.
 */

export type Pane = "projects" | "notes" | "extensions" | "archive";
const VALID_PANES: readonly Pane[] = ["projects", "notes", "extensions", "archive"];
const KEY = "library";

function readPane(): Pane {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { pane?: unknown };
    return VALID_PANES.includes(saved.pane as Pane) ? (saved.pane as Pane) : "projects";
  } catch {
    return "projects";
  }
}

const shown = store<{ pane: Pane }>({ pane: readPane() });

/** Which Library part is showing in this window, kept in localStorage. */
export function useLibrary() {
  return shown.use();
}

function show(pane: Pane) {
  localStorage.setItem(KEY, JSON.stringify({ pane }));
  shown.set({ pane });
}

/** The sidebar's Library icon and ⇧⌘L: the Library slides in over the sidebar, the sidebar shown. */
export function openLibrary({ open, setOpen, setLibrary }: ReturnType<typeof useSidebar>) {
  if (!open) setOpen(true);
  setLibrary(true);
}

/** Kept for swipe.ts; the edge-to-edge Library always shows its pane. */
export const untuckLibrary = () => {};

/** A 28 foot button with its tip; pressed, it gives a little (sidebar-foot-button). */
export function FootButton({ tip, shortcut, side = "top", className, ...props }: ComponentProps<"button"> & { tip: string; shortcut?: string; side?: "top" | "right" }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className={cx("sidebar-foot-button", className)} {...props} />} />
      <TooltipContent side={side}>
        {tip}
        {shortcut && <span className="ms-2 text-faint-foreground">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

const PARTS: { pane: Pane; label: string; icon: ReactNode }[] = [
  { pane: "projects", label: "Projects", icon: <Stack /> },
  { pane: "notes", label: "Notes", icon: <StickyNote /> },
  { pane: "extensions", label: "Extensions", icon: <Plugin /> },
  { pane: "archive", label: "Archive", icon: <Archive /> },
];

export function Library({ spaces, space, active, offline, settings, onOpen, onRename, onSpace }: {
  spaces: Space[];
  /** The open space id (ALL or a project's id), used to brighten that project's column. */
  space: string;
  active: string | null;
  offline: boolean;
  /** Any Settings page open closes the Library so Settings' nav shows in the sidebar. */
  settings: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
}) {
  const sidebar = useSidebar();
  const { setOpen, library, setLibrary } = sidebar;
  const { pane } = useLibrary();
  const unfold = useEffectEvent(() => (setLibrary(false), setOpen(true)));
  useEffect(() => {
    if (settings) unfold();
  }, [settings]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "library")) return;
      event.preventDefault();
      if (library) setLibrary(false);
      else openLibrary(sidebar);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [library, setLibrary, sidebar]);
  const label = PARTS.find((each) => each.pane === pane)!.label;
  const close = () => setLibrary(false);
  return (
    <div className="flex h-full pe-2.5">
      <nav aria-label="Library" className="app-drag library-rail flex shrink-0 flex-col items-center gap-3.5">
        {PARTS.map((each) => (
          <button
            key={each.pane}
            type="button"
            aria-current={each.pane === pane ? "page" : undefined}
            className="app-no-drag library-tile"
            onClick={() => show(each.pane)}
          >
            {each.icon}
            {each.label}
          </button>
        ))}
        <span className="flex-1" />
        <div className="app-no-drag flex flex-col items-center">
          <UpdatesRow />
        </div>
        <div className="app-no-drag flex h-12.5 w-full shrink-0 items-center justify-between px-3.5">
          <FootButton tip="Back to the sidebar" shortcut={keysOf("library")[0]} onClick={close}>
            <ArrowLeft />
          </FootButton>
          <FootButton tip="Settings" shortcut={keysOf("settings")[0]} onClick={() => openSettings("general")}>
            <Settings />
          </FootButton>
        </div>
      </nav>
      <section aria-label={label} className="app-drag library-pane flex min-w-0 shrink-0 flex-col overflow-hidden">
        {pane === "projects" ? (
          <ProjectsPane spaces={spaces} space={space} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onSpace={onSpace} onClose={close} />
        ) : pane === "notes" ? (
          <NotesPane onClose={close} />
        ) : pane === "extensions" ? (
          <ExtensionsPane onClose={close} />
        ) : (
          <ArchivePane onClose={close} />
        )}
      </section>
    </div>
  );
}

const placeOf = (row: SessionRow) => row.placed ?? row.sent;
const byPinThenSend = (a: SessionRow, b: SessionRow) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || placeOf(b) - placeOf(a);
const SENSORS = [PointerSensor.configure({ activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })] })];

/** Projects: side-by-side project columns, each with rename, sessions, New session, drag-to-reorder and More; round + after the last. */
function ProjectsPane({ spaces, space, active, offline, onOpen, onRename, onSpace, onClose }: {
  spaces: Space[];
  space: string;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  onClose: () => void;
}) {
  const colsRef = useRef<HTMLDivElement>(null);
  const rawProjects = spaces.filter((each) => each.project);
  const [ordered, setOrdered] = useState<string[] | null>(null);
  const rustOrder = rawProjects.map((each) => each.id).join(" ");
  useEffect(() => setOrdered(null), [rustOrder]);
  const projects = ordered
    ? rawProjects.toSorted((a, b) => ordered.indexOf(a.id) - ordered.indexOf(b.id))
    : rawProjects;
  const saveOrder = (ids: string[]) => {
    setOrdered(ids);
    ask({ op: "run", args: ["projects", "order", ...ids] }, (reply) => {
      if (reply.ok) return;
      setOrdered(null);
      showToast(`Couldn't move the project: ${reply.message ?? reply.error ?? "it failed"}`, { tone: "error" });
    });
  };
  const move = (id: string, to: number) => {
    const ids = projects.map((each) => each.id);
    const from = ids.indexOf(id);
    if (from === -1 || from === to || to < 0 || to >= ids.length) return;
    saveOrder(ids.toSpliced(from, 1).toSpliced(to, 0, id));
  };
  return (
    <div ref={colsRef} className="hide-scrollbar flex h-full min-w-0 items-stretch gap-3.5 overflow-x-auto px-4.5 pt-9 pb-6">
      <DragDropProvider
        sensors={SENSORS}
        modifiers={[RestrictToElement.configure({ element: () => colsRef.current })]}
        onDragEnd={({ operation, canceled }) => {
          const { source } = operation;
          if (canceled || !isSortable(source) || source.index === source.initialIndex) return;
          move(String(source.id), source.index);
        }}
      >
        {projects.map((each, index) => (
          <ProjectColumn
            key={each.id}
            item={each}
            index={index}
            count={projects.length}
            open={each.id === space}
            active={active}
            offline={offline}
            onOpen={(id) => {
              onOpen(id);
              onClose();
            }}
            onRename={onRename}
            onSpace={onSpace}
            onNewSession={(projectId) => {
              newSession(projectId);
              onClose();
            }}
            onMove={(to) => move(each.id, to)}
          />
        ))}
      </DragDropProvider>
      {projects.length === 0 && (
        <p className="self-center px-2 text-xs text-faint-foreground">No projects yet.</p>
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="New project"
              className="app-no-drag flex size-7 shrink-0 cursor-pointer items-center justify-center self-center rounded-capsule bg-link text-primary-fg hover:opacity-90 focus-visible:focus-ring svg:size-icon-md"
              onClick={() => openAddProject()}
            />
          }
        >
          <Plus />
        </TooltipTrigger>
        <TooltipContent side="top">New project</TooltipContent>
      </Tooltip>
    </div>
  );
}

function ProjectColumn({
  item,
  index,
  count,
  open,
  active,
  offline,
  onOpen,
  onRename,
  onSpace,
  onNewSession,
  onMove,
}: {
  item: Space;
  index: number;
  count: number;
  open: boolean;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  onNewSession: (projectId: string) => void;
  onMove: (to: number) => void;
}) {
  const project = item.project!;
  const rows = item.rows.toSorted(byPinThenSend);
  const { ref, handleRef, isDragging } = useSortable({ id: project.id, index, disabled: count < 2 });
  return (
    <div
      ref={ref}
      data-open={open || undefined}
      className={cx("app-no-drag library-col flex shrink-0 flex-col p-2", isDragging && "z-10 opacity-90")}
    >
      <header className={cx("flex h-8.5 shrink-0 items-center gap-2 px-2 font-semibold", open ? "text-foreground" : "text-muted-foreground")}>
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control text-start focus-visible:focus-ring"
          onClick={() => onSpace(project.id)}
        >
          <ProjectBadge id={project.id} name={project.name} icon={project.icon} size="size-4 text-badge" />
          <span className="truncate text-label">{project.name}</span>
        </button>
        <CardButton tip="Rename" onClick={() => askProjectRename(project)}>
          <Pencil />
        </CardButton>
      </header>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pt-0.5">
        {rows.length > 0 ? (
          <ul className="flex flex-col gap-px">
            {rows.map((row) => (
              <SessionRowItem key={row.id} row={row} project={project} active={row.id === active} offline={offline} onOpen={onOpen} onRename={onRename} />
            ))}
          </ul>
        ) : (
          <p className="px-2.5 py-1.5 text-xs text-faint-foreground">No sessions yet.</p>
        )}
        <button
          type="button"
          className="flex h-nav-row shrink-0 cursor-pointer items-center gap-2 rounded-control px-2.5 text-start text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          onClick={() => onNewSession(project.id)}
        >
          <Plus aria-hidden className="size-icon-sm shrink-0" />
          New session
        </button>
      </div>
      <footer className="mt-auto flex shrink-0 items-center justify-between pt-1 text-faint-foreground">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                ref={handleRef}
                type="button"
                aria-label={`Move ${project.name} (${index + 1} of ${count}); drag, or press left and right`}
                disabled={count < 2}
                onKeyDown={(event) => {
                  const to = index + (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0);
                  if (isDragging || to === index || to < 0 || to >= count) return;
                  event.preventDefault();
                  onMove(to);
                  const grip = event.currentTarget;
                  requestAnimationFrame(() => grip.focus());
                }}
                className="flex size-6 cursor-grab touch-none items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring active:cursor-grabbing disabled:cursor-default disabled:opacity-disabled"
              />
            }
          >
            <DragDots className="h-3.5 w-2.5" />
          </TooltipTrigger>
          <TooltipContent side="top">Drag to reorder</TooltipContent>
        </Tooltip>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<CardButton tip="More" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <ProjectMenuItems project={project} chats={item.rows} />
          </DropdownMenuContent>
        </DropdownMenu>
      </footer>
    </div>
  );
}

/** A card's small icon button, its tip above. */
function CardButton({ tip, ...props }: ComponentProps<"button"> & { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className="flex size-6 cursor-pointer items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-icon-sm" {...props} />} />
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** One archived session as Rust's `archived` op gives it. */
type Archived = { id: string; title: string; project: string | null; archived: number };
type Reply = { groups: { rows: Archived[] }[]; total: number };
const TYPING_MS = 150;
const DAY_MS = 86_400_000;
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** When it was archived, shortly: "12m", "3h" today, "Mon" this week, else "Mar 3". */
function when(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (new Date(at).toDateString() === new Date(now).toDateString()) return minutes < 60 ? `${Math.max(minutes, 1)}m` : `${Math.floor(minutes / 60)}h`;
  return now - at < 6 * DAY_MS ? weekday.format(at) : monthDay.format(at);
}

/** Archive: a search on top, then archived sessions by date, newest first; Restore on each. */
function ArchivePane({ onClose }: { onClose: () => void }) {
  const { daemon, projects, rows } = useDaemon();
  const online = Boolean(daemon);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState<Reply>();
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  // Asked again as an archived session changes in Rust's rows; the last answer stays meanwhile.
  const changed = (rows ?? []).filter((row) => row.archived || row.lifecycle).map((row) => `${row.id} ${row.title} ${row.archived} ${row.lifecycle?.op}`).join("\n");
  useEffect(() => {
    if (!online) return;
    let live = true;
    ask({ op: "archived", query, kind: "all", project: "all", order: "updated" }, (frame) => {
      if (!live) return;
      if (!frame.ok) return frame.error !== "disconnected" && setError(frame.message ?? frame.error);
      const next = frame as unknown as Reply;
      setReply(next);
      setError(null);
      const there = new Set(next.groups.flatMap((group) => group.rows.map((row) => row.id)));
      setRestoring((now) => new Set([...now].filter((id) => there.has(id))));
    });
    return () => {
      live = false;
    };
  }, [online, query, changed]);
  const now = Date.now();
  const midnight = new Date(new Date(now).toDateString()).getTime();
  const all = (reply?.groups ?? []).flatMap((group) => group.rows).filter((row) => !restoring.has(row.id)).toSorted((a, b) => b.archived - a.archived);
  const groups: [string, Archived[]][] = [
    ["Today", all.filter((row) => row.archived >= midnight)],
    ["Last 7 days", all.filter((row) => row.archived < midnight && row.archived >= midnight - 6 * DAY_MS)],
    ["Earlier", all.filter((row) => row.archived < midnight - 6 * DAY_MS)],
  ];
  const projectOf = new Map((projects ?? []).map((each) => [each.id, each]));
  const restore = (row: Archived) => {
    setRestoring((now) => new Set([...now, row.id]));
    run(["restore", row.id]).catch((cause) => {
      setRestoring((now) => new Set([...now].filter((id) => id !== row.id)));
      showToast(`Couldn't restore ${row.title || "the session"}: ${errorText(cause)}`, { tone: "error" });
    });
  };
  return (
    <div className="app-no-drag flex min-h-0 flex-1 flex-col gap-2 px-3 pt-2.5 pb-2.5">
      <div className="flex shrink-0">
        <SearchField label="Search the archive" value={typed} onChange={setTyped} />
      </div>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pt-1">
        {error ? (
          <p className="px-2 py-2 text-xs text-destructive">{error}</p>
        ) : reply === undefined ? (
          <p className="px-2 py-2 text-xs text-faint-foreground">{online ? "Loading the archive…" : "Brigadier isn't running"}</p>
        ) : all.length === 0 ? (
          <p className="px-2 py-2 text-xs text-faint-foreground">{query ? `Nothing archived matches “${query}”` : "Nothing archived yet"}</p>
        ) : (
          groups.map(([title, list]) => list.length > 0 && (
            <section key={title} className="flex flex-col">
              <p className="px-2 pt-1 pb-1.5 text-2xs font-semibold text-faint-foreground">{title}</p>
              <ul className="flex flex-col">
                {list.map((row) => {
                  const project = row.project ? projectOf.get(row.project) : undefined;
                  return (
                    <li key={row.id} className="group/row relative flex h-row items-center rounded-control hover:bg-fill">
                      <button
                        type="button"
                        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 ps-2 pe-1 text-start text-label focus-visible:focus-ring"
                        onClick={() => {
                          window.location.hash = `#thread/${encodeURIComponent(row.id)}`;
                          onClose();
                        }}
                      >
                        <ProjectBadge id={project?.id} name={project?.name ?? null} icon={project?.icon} />
                        <span className="min-w-0 flex-1 truncate">{row.title || "New session"}</span>
                        <span className="shrink-0 text-2xs text-faint-foreground group-hover/row:hidden">{when(row.archived, now)}</span>
                      </button>
                      <span className="hidden shrink-0 pe-1 group-hover/row:flex">
                        <CardButton tip="Restore" onClick={() => restore(row)}>
                          <Unarchive />
                        </CardButton>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
