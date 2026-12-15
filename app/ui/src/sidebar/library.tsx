import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { useSidebar } from "../components/sidebar";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ask, useDaemon } from "../daemon";
import { newSession } from "../home/start";
import { Archive, ArrowLeft, ArrowRight, DotsHorizontal, Pencil, Pin, PinFilled, Plugin, Plus, PullRequestOpen, Settings, Unarchive } from "../icons";
import { Stack, StickyNote } from "../icons/tab";
import { errorText, run, store } from "../onboarding/api";
import { keepInSidebar } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { Clock } from "../icons/source";
import { useWaitingRuns } from "../scheduled/store";
import { SearchField } from "../settings/archived-toolbar";
import { openSettings } from "../settings/shell";
import { keysOf, matches } from "../shortcuts";
import { type DrawPulls, KeptPanes, type PagePane, PagePaneView } from "./library-pages";
import { askProjectRename, ProjectMenuItems } from "./project-row";
import { ProjectBadge, SessionRowItem } from "./row";
import { ALL, type Space } from "./space";
import { useSpaces } from "./spaces";
import { UpdatesRow } from "./updates";
import type { SessionRow } from "./words";
import { attentionOf } from "../../../shared/rows";
import { plural, SIDEBAR_WORDS } from "../../../shared/words";

/*
 * The Library: takes the window's edge with no row above it. Its rail holds Projects, then Pull requests, Scheduled, Notes and
 * Extensions (each the page its sheet shows, in place), and Archive last, with the traffic lights inside its top, and at its
 * foot only a left arrow back to the sidebar and the gear.
 * Beside a hairline sits the bare pane on the window's ground, ~336px for Archive and wide for the rest.
 */

type Pane = "projects" | PagePane | "archive";
const VALID_PANES: readonly Pane[] = ["projects", "pulls", "scheduled", "notes", "extensions", "archive"];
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

/** Turns the Library to `pane`, whether it's open or not. */
export function showPane(pane: Pane) {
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

/** A foot button, the strip's size, with its tip; pressed, it gives a little (sidebar-foot-button). */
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

/** Its rail, which ⌘K lists too. */
export const PARTS: { pane: Pane; label: string; icon: ReactNode }[] = [
  { pane: "projects", label: "Projects", icon: <Stack /> },
  { pane: "pulls", label: "Pull requests", icon: <PullRequestOpen /> },
  { pane: "scheduled", label: "Scheduled", icon: <Clock /> },
  { pane: "notes", label: "Notes", icon: <StickyNote /> },
  { pane: "extensions", label: "Extensions", icon: <Plugin /> },
  { pane: "archive", label: "Archive", icon: <Archive /> },
];

export function Library({ spaces, space, active, offline, onOpen, onRename, onSpace, pulls }: {
  spaces: Space[];
  /** The open space id (ALL or a project's id), used to brighten that project's column. */
  space: string;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  pulls: DrawPulls;
}) {
  const sidebar = useSidebar();
  const { library, setLibrary } = sidebar;
  const { pane } = useLibrary();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "library")) return;
      event.preventDefault();
      // Hidden with the sidebar, it comes back.
      if (library && sidebar.open) setLibrary(false);
      else openLibrary(sidebar);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [library, setLibrary, sidebar]);
  const label = PARTS.find((each) => each.pane === pane)!.label;
  const close = () => setLibrary(false);
  const waiting = useWaitingRuns().length;
  return (
    <div
      className="flex h-full pe-2.5"
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node) && close()}
    >
      <nav aria-label="Library" className="app-drag library-rail flex shrink-0 flex-col items-center gap-3.5">
        {PARTS.map((each) => (
          <button
            key={each.pane}
            type="button"
            aria-current={each.pane === pane ? "page" : undefined}
            className="app-no-drag relative library-tile"
            onClick={() => showPane(each.pane)}
          >
            {each.icon}
            {each.label}
            {each.pane === "scheduled" && waiting > 0 && <span className="sidebar-tile-count">{waiting}</span>}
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
        <KeptPanes panes={VALID_PANES} pane={pane}>
          {(each) =>
            each === "projects" ? (
              <ProjectsPane shown={each === pane} spaces={spaces} space={space} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onSpace={onSpace} onClose={close} />
            ) : each === "archive" ? (
              <ArchivePane onClose={close} />
            ) : (
              <PagePaneView pane={each} shown={each === pane} pulls={pulls} />
            )
          }
        </KeptPanes>
      </section>
    </div>
  );
}

const placeOf = (row: SessionRow) => row.placed ?? row.sent;
const byPinThenSend = (a: SessionRow, b: SessionRow) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || placeOf(b) - placeOf(a);
/** When a project was last used: its latest session, else when it was added. */
const lastUsed = (each: Space) => Math.max(each.project!.added, ...each.rows.map(placeOf));

/**
 * Projects: a search over one list of the projects added, in sections (each space's, then the rest newest first), each row
 * with its sidebar toggle; beside it the chosen project's sessions and Open, which lands on its space. ↑↓ choose, ↵ opens.
 */
function ProjectsPane({ shown, spaces, space, active, offline, onOpen, onRename, onSpace, onClose }: {
  shown: boolean;
  spaces: Space[];
  space: string;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  onClose: () => void;
}) {
  const { library } = useSidebar();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const side = useRef<HTMLDivElement>(null);
  // The search takes the keys as Projects shows, not when it's mounted hidden.
  useEffect(() => {
    if (library && shown) side.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [library, shown]);
  const typed = query.trim().toLowerCase();
  const found = spaces.filter((each) => each.project?.name.toLowerCase().includes(typed));
  // Those in the sidebar under their space's name (no name with one space), then the rest newest first.
  const seen = useSpaces();
  const kept = found.filter((each) => !each.project!.out_of_sidebar);
  const sections: [string, Space[]][] = [
    ...seen.list.map((one): [string, Space[]] => [seen.list.length > 1 ? one.name : "", kept.filter((each) => seen.ofProject(each.project!) === one.id)]),
    [SIDEBAR_WORDS.notInSidebar, found.filter((each) => each.project!.out_of_sidebar).toSorted((a, b) => lastUsed(b) - lastUsed(a))],
  ];
  const order = sections.flatMap(([, list]) => list);
  const keys = order.map((each) => each.id);
  const chosenKey = keys.find((key) => key === picked) ?? keys[0];
  const chosen = order.find((each) => each.id === chosenKey);
  useEffect(() => {
    if (chosenKey) side.current?.querySelector(`[data-choose="${CSS.escape(chosenKey)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [chosenKey]);
  const open = (each: Space) => {
    if (each.project!.out_of_sidebar) void keepInSidebar(each.project!, true);
    onSpace(each.id);
    onClose();
  };
  const toggle = (each: Space) => {
    const on = Boolean(each.project!.out_of_sidebar);
    void keepInSidebar(each.project!, on);
    if (!on && each.id === space) onSpace(ALL);
  };
  const now = Date.now();
  return (
    <div className="app-no-drag flex min-h-0 flex-1 gap-3 ps-3 py-2.5">
      <div
        ref={side}
        className="flex w-65.5 shrink-0 flex-col gap-2.5"
        onKeyDown={(event) => {
          const target = event.target as HTMLElement;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step && chosenKey) {
            event.preventDefault();
            const to = keys[Math.min(Math.max(keys.indexOf(chosenKey) + step, 0), keys.length - 1)]!;
            setPicked(to);
            if (target.dataset.choose) side.current?.querySelector<HTMLElement>(`[data-choose="${CSS.escape(to)}"]`)?.focus();
          } else if (event.key === "Enter" && chosenKey && (target.tagName === "INPUT" || target.dataset.choose)) {
            event.preventDefault();
            if (chosen) open(chosen);
          }
        }}
      >
        <div className="flex shrink-0 items-center gap-1">
          <SearchField label={`Search ${plural(spaces.filter((each) => each.project).length, "project")}`} value={query} onChange={setQuery} />
          <CardButton tip="Add project" className="size-7 svg:size-icon-md" onClick={() => openAddProject()}>
            <Plus />
          </CardButton>
        </div>
        <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
          {keys.length === 0 ? (
            <div className="flex flex-col items-start gap-1 px-2 py-2">
              <p className="text-xs text-faint-foreground">{typed ? `No project matches “${query.trim()}”` : "No projects yet."}</p>
              <button type="button" className="cursor-pointer rounded-control text-xs text-link hover:underline focus-visible:focus-ring" onClick={() => openAddProject()}>
                Add project
              </button>
            </div>
          ) : (
            sections.map(([title, list], index) => list.length > 0 && (
              <section key={index} className="flex flex-col">
                {title ? <p className="px-2 pt-3 pb-1 text-2xs font-semibold text-faint-foreground">{title}</p> : <div className="pt-2" />}
                <ul className="flex flex-col gap-px">
                  {list.map((each) => {
                    const project = each.project!;
                    const kept = !project.out_of_sidebar;
                    const tip = kept ? SIDEBAR_WORDS.removeFromSidebar : SIDEBAR_WORDS.addToSidebar;
                    return (
                      <li key={each.id} className={cx("group/row flex h-row items-center rounded-control hover:bg-fill", each === chosen && "bg-fill")}>
                        <button
                          type="button"
                          data-choose={each.id}
                          aria-current={each === chosen || undefined}
                          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.25 ps-2 pe-1 text-start text-label focus-visible:focus-ring"
                          onClick={() => setPicked(each.id)}
                        >
                          <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} size="size-4 text-badge" />
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          {attentionOf(each.rows, active) && <span className="size-1.5 shrink-0 rounded-capsule bg-link" />}
                          <span className="shrink-0 text-2xs text-faint-foreground">{kept ? each.rows.length || "" : when(lastUsed(each), now)}</span>
                        </button>
                        <CardButton
                          tip={tip}
                          aria-pressed={kept}
                          className={cx("me-1", kept ? "text-link hover:text-link" : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100")}
                          onClick={() => toggle(each)}
                        >
                          {kept ? <PinFilled /> : <Pin />}
                        </CardButton>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
      {chosen && <ProjectDetail item={chosen} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onClose={onClose} onLand={() => open(chosen)} />}
    </div>
  );
}

/** A small icon button with its tip above. */
function CardButton({ tip, className, ...props }: ComponentProps<"button"> & { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className={cx("flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-icon-sm", className)} {...props} />} />
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** The chosen project: its name with Rename and More, its sessions and New session, and Open at the foot. */
function ProjectDetail({ item, active, offline, onOpen, onRename, onClose, onLand }: {
  item: Space;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onClose: () => void;
  onLand: () => void;
}) {
  const project = item.project!;
  const rows = item.rows.toSorted(byPinThenSend);
  return (
    <div className="library-detail flex min-w-0 flex-1 flex-col p-2">
      <header className="flex h-9.5 shrink-0 items-center gap-2.25 px-2 text-sm font-semibold">
        <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} size="size-5.5 text-badge" />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        <CardButton tip="Rename" onClick={() => askProjectRename(project)}>
          <Pencil />
        </CardButton>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<CardButton tip="More" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <ProjectMenuItems project={project} chats={item.rows} />
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pt-0.5">
        {rows.length > 0 ? (
          <ul className="flex flex-col gap-px">
            {rows.map((row) => (
              <SessionRowItem
                key={row.id}
                row={row}
                project={project}
                active={row.id === active}
                offline={offline}
                onOpen={(id) => {
                  onOpen(id);
                  onClose();
                }}
                onRename={onRename}
              />
            ))}
          </ul>
        ) : (
          <p className="px-2.5 py-1.5 text-xs text-faint-foreground">No chats yet.</p>
        )}
        <button
          type="button"
          className="flex h-nav-row shrink-0 cursor-pointer items-center gap-2 rounded-control px-2.5 text-start text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          onClick={() => {
            newSession(project.id);
            onClose();
          }}
        >
          <Plus aria-hidden className="size-icon-sm shrink-0" />
          New chat
        </button>
      </div>
      <button
        type="button"
        className="flex h-nav-row shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control text-label text-link hover:bg-fill focus-visible:focus-ring svg:size-icon-sm"
        onClick={onLand}
      >
        Open {project.name}
        <ArrowRight aria-hidden />
      </button>
    </div>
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
      showToast(`Couldn't restore ${row.title || "the chat"}: ${errorText(cause)}`, { tone: "error" });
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
                        <ProjectBadge id={project?.id} name={project?.name ?? null} icon={project?.icon} colour={project?.colour} />
                        <span className="min-w-0 flex-1 truncate">{row.title || "New chat"}</span>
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
