import { type ComponentProps, type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { useNarrowWindow, useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ask, useDaemon } from "../daemon";
import { openFeedback } from "../feedback/dialog";
import { newSession } from "../home/start";
import { Archive, ArrowRight, BarChart, DotsHorizontal, Lightbulb, Pencil, Plugin, Plus, Settings, ThumbMixed, Unarchive } from "../icons";
import { Stack, StickyNote } from "../icons/tab";
import { NotesNav } from "../notes/nav";
import type { OpenNote } from "../notes/route";
import { openNote } from "../notes/route";
import { errorText, run, store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import { SearchField } from "../settings/archived-toolbar";
import { ExtensionsNav } from "../settings/plugins-nav";
import { openSettings } from "../settings/shell";
import { showToast } from "../components/toast";
import { keysOf, matches } from "../shortcuts";
import { AwakePane, UsagePane } from "./library-panes";
import { SPRINGS } from "./motion";
import { askProjectRename, ProjectMenuItems } from "./project-row";
import { ProjectBadge, SessionRowItem, tintOf } from "./row";
import type { Page, Space } from "./space";
import { UpdatesRow } from "./updates";
import type { SessionRow } from "./words";

/*
 * The Library (RH2Xw, NSGYI, U9KT59, LMykS): what shows while the sidebar is hidden. A strip of its parts, then the one
 * picked in a pane beside it: Extensions, Projects, Notes, Keep awake, Usage and Archive. The lit part's tile tucks its
 * pane away and brings it back. At the strip's foot → brings the sidebar back and the gear opens Settings (kgdsG). The
 * part and the tuck are this window's, kept in localStorage.
 */

export type Pane = "extensions" | "projects" | "notes" | "awake" | "usage" | "archive";
type Shown = { pane: Pane; tucked: boolean };
const KEY = "library";
const shown = store<Shown>({ pane: "projects", tucked: false, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Shown>) });
/** Tucked by hand, or by a narrow window, where the sidebar hides to make room. */
export function useLibrary() {
  const now = shown.use();
  const narrow = useNarrowWindow();
  return { ...now, tucked: now.tucked || narrow };
}
function show(next: Partial<Shown>) {
  const now = { ...shown.get(), ...next };
  localStorage.setItem(KEY, JSON.stringify(now));
  shown.set(now);
}
type SetOpen = ReturnType<typeof useSidebar>["setOpen"];
/** The sidebar's Library icon and ⇧⌘L: the Library slides in over the sidebar, its pane out, on its spring. */
export function openLibrary(setOpen: SetOpen) {
  untuckLibrary();
  setOpen(false, { how: SPRINGS.library });
}
/** The Library's pane out, as it comes in. */
export const untuckLibrary = () => show({ tucked: false });
/** Back from the Library to the sidebar, on the same spring. */
const closeLibrary = (setOpen: SetOpen) => setOpen(true, { how: SPRINGS.library });

/** A 28 foot button with its tip; pressed, it gives a little (sidebar-foot-button). */
export function FootButton({ tip, shortcut, side = "top", ...props }: ComponentProps<"button"> & { tip: string; shortcut?: string; side?: "top" | "right" }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className="sidebar-foot-button" {...props} />} />
      <TooltipContent side={side}>
        {tip}
        {shortcut && <span className="ms-2 text-faint-foreground">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

const PARTS: { pane: Pane; label: string; icon: ReactNode; open?: () => void }[] = [
  { pane: "extensions", label: "Extensions", icon: <Plugin />, open: () => (window.location.hash = "#settings/plugins") },
  { pane: "projects", label: "Projects", icon: <Stack /> },
  { pane: "notes", label: "Notes", icon: <StickyNote />, open: () => openNote() },
  { pane: "awake", label: "Keep awake", icon: <Lightbulb /> },
  { pane: "usage", label: "Usage", icon: <BarChart /> },
  { pane: "archive", label: "Archive", icon: <Archive /> },
];

export function Library({ spaces, active, offline, page, settings, notes, onOpen, onRename, onSpace }: {
  spaces: Space[];
  active: string | null;
  offline: boolean;
  /** The page showing: Notes' or Extensions' lights its part. */
  page: Page | null;
  /** A Settings page but Extensions: its nav shows in the sidebar, however it was reached [D2004]. */
  settings: boolean;
  notes: OpenNote | null | undefined;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
}) {
  const { open, setOpen } = useSidebar();
  const { pane, tucked } = useLibrary();
  // Notes or Extensions opened another way show their list here.
  useEffect(() => {
    if (page === "notes" || page === "extensions") show({ pane: page });
  }, [page]);
  const unfold = useEffectEvent(() => setOpen(true));
  useEffect(() => {
    if (settings) unfold();
  }, [settings]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "library")) return;
      event.preventDefault();
      if (open) openLibrary(setOpen);
      else closeLibrary(setOpen);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);
  const label = PARTS.find((each) => each.pane === pane)!.label;
  return (
    // The strip bare on the window's ground, as the sidebar; the pane a see-through panel on it, the tint showing.
    <div className="flex h-full gap-2.5 px-2.5 pt-tab-bar pb-2.5">
      <nav aria-label="Library" className="flex w-21 shrink-0 flex-col gap-1 px-1 pb-1">
        {PARTS.map((each) => (
          <button
            key={each.pane}
            type="button"
            aria-current={each.pane === pane ? "page" : undefined}
            aria-expanded={each.pane === pane ? !tucked : undefined}
            className="library-tile"
            onClick={() => {
              show(each.pane === pane ? { tucked: !tucked } : { pane: each.pane, tucked: false });
              if (page !== each.pane) each.open?.();
            }}
          >
            {each.icon}
            {each.label}
          </button>
        ))}
        <span className="flex-1" />
        <div className="flex flex-col items-center">
          <UpdatesRow />
          <FootButton tip="Send Feedback" side="right" onClick={() => void openFeedback()}>
            <ThumbMixed />
          </FootButton>
        </div>
        <div className="flex h-7.5 items-center justify-between px-1.5">
          <FootButton tip="Show sidebar" shortcut={keysOf("sidebar")[0]} onClick={() => closeLibrary(setOpen)}>
            <ArrowRight />
          </FootButton>
          <FootButton tip="Settings" shortcut={keysOf("settings")[0]} onClick={() => openSettings("general")}>
            <Settings />
          </FootButton>
        </div>
      </nav>
      {!tucked && (
        <section aria-label={label} className="flex w-76 min-w-0 shrink-0 flex-col overflow-hidden rounded-content-card border border-border bg-chat-card">
          {pane === "extensions" ? (
            <ExtensionsNav />
          ) : pane === "notes" ? (
            <NotesNav open={notes ?? null} />
          ) : pane === "awake" ? (
            <AwakePane />
          ) : pane === "usage" ? (
            <UsagePane />
          ) : pane === "archive" ? (
            <ArchivePane />
          ) : (
            <ProjectsPane spaces={spaces} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onSpace={onSpace} />
          )}
        </section>
      )}
    </div>
  );
}

/** A pane's head and its body under it: the title, a count, and its buttons at the end. */
export function PaneBody({ title, count, actions, children }: { title: string; count?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
      <div className="flex h-6 shrink-0 items-center gap-2 px-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {count !== undefined && <span className="text-xs text-faint-foreground tabular-nums">{count}</span>}
        <span className="flex-1" />
        {actions}
      </div>
      {children}
    </div>
  );
}

// A card's sessions: the first three, then how many more.
const CARD_ROWS = 3;
const placeOf = (row: SessionRow) => row.placed ?? row.sent;
const byPinThenSend = (a: SessionRow, b: SessionRow) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || placeOf(b) - placeOf(a);
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Projects (RH2Xw): a search over projects and sessions, then a card per project in its colour, and New project. */
function ProjectsPane({ spaces, active, offline, onOpen, onRename, onSpace }: { spaces: Space[]; active: string | null; offline: boolean; onOpen: (id: string) => void; onRename: (row: SessionRow) => void; onSpace: (id: string) => void }) {
  const { setOpen } = useSidebar();
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const projects = spaces.filter((each) => each.project);
  const cards = projects.flatMap((space) => {
    const named = space.project!.name.toLowerCase().includes(words);
    const rows = space.rows.filter((row) => named || row.title.toLowerCase().includes(words)).toSorted(byPinThenSend);
    return named || rows.length > 0 ? [{ space, rows }] : [];
  });
  return (
    <PaneBody title="Projects" count={projects.length}>
      <div className="flex shrink-0">
        <SearchField label="Search projects and sessions" value={query} onChange={setQuery} />
      </div>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {cards.map(({ space, rows }) => {
          const project = space.project!;
          return (
            <div key={space.id} data-tint={tintOf(project)} className="library-card flex shrink-0 flex-col gap-0.5 px-1.5 pt-2 pb-1.5">
              <div className="flex h-6 items-center gap-1.75 ps-2 pe-1">
                <button type="button" className="flex min-w-0 cursor-pointer items-center gap-1.75 rounded-control focus-visible:focus-ring" onClick={() => onSpace(project.id)}>
                  <ProjectBadge id={project.id} name={project.name} icon={project.icon} size="size-3.5 text-badge" />
                  <span className="truncate text-label font-semibold">{project.name}</span>
                </button>
                <span className="shrink-0 text-2xs text-faint-foreground">{plural(space.rows.length, "session")}</span>
                <span className="flex-1" />
                <CardButton tip="Rename" onClick={() => askProjectRename(project)}>
                  <Pencil />
                </CardButton>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<CardButton tip="More" />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    <ProjectMenuItems project={project} chats={space.rows} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <ul className="flex flex-col">
                {rows.slice(0, CARD_ROWS).map((row) => (
                  <SessionRowItem key={row.id} row={row} project={project} active={row.id === active} offline={offline} onOpen={onOpen} onRename={onRename} />
                ))}
              </ul>
              {rows.length > CARD_ROWS ? (
                <button type="button" className="flex h-7.5 cursor-pointer items-center rounded-control ps-2.5 text-start text-label text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring" onClick={() => (onSpace(project.id), closeLibrary(setOpen))}>
                  {rows.length - CARD_ROWS} more
                </button>
              ) : (
                rows.length === 0 && !words && (
                  <button type="button" className="flex h-7.5 cursor-pointer items-center gap-2 rounded-control ps-2.5 text-start text-label text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring" onClick={() => newSession(project.id)}>
                    <Plus className="size-3.25" />
                    New session
                  </button>
                )
              )}
            </div>
          );
        })}
        {words && cards.length === 0 && <p className="px-2.5 py-2 text-xs text-faint-foreground">Nothing matches “{query.trim()}”</p>}
        <button type="button" className="flex h-7.5 shrink-0 cursor-pointer items-center gap-2 rounded-control ps-2.5 text-start text-label text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring" onClick={() => openAddProject()}>
          <Plus className="size-3.25" />
          New project
        </button>
      </div>
    </PaneBody>
  );
}

/** A card head's small button, its tip above. */
function CardButton({ tip, ...props }: ComponentProps<"button"> & { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className="flex size-5.5 cursor-pointer items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-3.25" {...props} />} />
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

/** Archive (LMykS): a search, then what was archived today, in the last 7 days and before, newest first; Restore on each. */
function ArchivePane() {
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
    <PaneBody title="Archive" count={reply?.total}>
      <div className="flex shrink-0">
        <SearchField label="Search the archive" value={typed} onChange={setTyped} />
      </div>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {error ? (
          <p className="px-2.5 py-2 text-xs text-destructive">{error}</p>
        ) : reply === undefined ? (
          <p className="px-2.5 py-2 text-xs text-faint-foreground">{online ? "Loading the archive…" : "Brigadier isn't running"}</p>
        ) : all.length === 0 ? (
          <p className="px-2.5 py-2 text-xs text-faint-foreground">{query ? `Nothing archived matches “${query}”` : "Nothing archived yet"}</p>
        ) : (
          groups.map(([title, list]) => list.length > 0 && (
            <section key={title} className="flex flex-col">
              <p className="px-2.5 pt-1 pb-1.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{title}</p>
              <ul className="flex flex-col">
                {list.map((row) => {
                  const project = row.project ? projectOf.get(row.project) : undefined;
                  return (
                    <li key={row.id} className="group/row relative flex h-7.5 items-center rounded-control hover:bg-fill">
                      <button type="button" className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 ps-2.5 pe-1 text-start text-label focus-visible:focus-ring" onClick={() => (window.location.hash = `#thread/${encodeURIComponent(row.id)}`)}>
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
    </PaneBody>
  );
}
