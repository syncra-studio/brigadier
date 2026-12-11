import { type ReactNode, useState } from "react";

import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { newChat, newSession } from "../home/start";
import { ArrowDown, Branch, Check, Chats, ChevronUpDown, Copy, DotsHorizontal, MagnifyingGlassSearch, Plugin, Plus, PullRequestOpen, SettingsSlider, Sparkle } from "../icons";
import { House, StickyNote } from "../icons/tab";
import { openNote } from "../notes/route";
import { openSearch } from "../palette/palette";
import { useGit } from "../panel/git";
import { setPanelOpen, usePanelMemory } from "../panel/memory";
import { openAddProject } from "../projects/store";
import { useSections } from "../pull-requests/sections";
import { archiveRows } from "../sessions/archive";
import { keysOf } from "../shortcuts";
import { ProjectMenuItems } from "./project-row";
import { ProjectBadge } from "./row";
import type { Project } from "../projects/projects";
import type { SessionRow } from "./words";
import { attentionOf, needsYou } from "../../../shared/rows";

/*
 * The new sidebar's parts above and between its rows (oRRjI, fn0j4, NSMMq, iKtFT, qdM80): the top pill, the four
 * tiles, the space's header and its switcher, the Clear line and an empty project.
 */

/** The space showing every project's sessions. */
export const ALL = "all";
/** The New project page's slide id, mounted one step past the last space. */
export const NEW_SPACE = "__new__";

/** What Clear archives: nothing running or asked of you, not a favourite. */
export const finished = (row: SessionRow) => row.mark === null && !row.running && !row.workersBusy && !row.workerNeeds && !row.pinned;

/** The pages a tile opens; the one showing is lit and no session row is (qdM80). */
export type Page = "home" | "pulls" | "notes" | "extensions";

/** The top pill: the open session's branch, with Copy and the side panel's toggle; else Search (oRRjI, iKtFT). */
export function TopPill({ active }: { active: string | null }) {
  const { source, target } = useGit();
  const panel = usePanelMemory(active ?? "");
  const branch = active && target && "session" in target && target.session.split("@")[0] === active ? source?.branch : null;
  if (!active || !branch)
    return (
      <button type="button" onClick={openSearch} className="sidebar-pill cursor-pointer text-faint-foreground hover:bg-fill-hover focus-visible:focus-ring">
        <MagnifyingGlassSearch />
        <span className="min-w-0 flex-1 truncate text-start">Search or start a session</span>
        <Kbd>{keysOf("search")[0]}</Kbd>
      </button>
    );
  return (
    <div className="sidebar-pill">
      <Branch className="text-faint-foreground" />
      <span className="min-w-0 flex-1 truncate">{branch}</span>
      <TooltipIconButton tooltip="Copy branch name" className="-me-1" onClick={() => copyWithToast(branch, "Branch name")}>
        <Copy />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Side panel" shortcut={keysOf("right-panel")[0]} pressed={panel.open} className="-me-1.5" onClick={() => setPanelOpen(active, !panel.open)}>
        <SettingsSlider />
      </TooltipIconButton>
    </div>
  );
}

// The Pull requests tile's count: the open PRs waiting on your review, the page's own read.
const REVIEW = ["is:open user-review-requested:@me"];

/** The four tiles under the pill: Home, Pull requests with its count, Notes, Extensions (oRRjI, qdM80). */
export function Tiles({ page }: { page: Page | null }) {
  const reviews = useSections(REVIEW).read?.found[REVIEW[0]!]?.prs.length ?? 0;
  const tile = (id: Page, label: string, icon: ReactNode, open: () => void, count = 0) => (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={label} aria-current={page === id ? "page" : undefined} className="sidebar-tile" onClick={open} />}>
        <span className="relative">
          {icon}
          {count > 0 && <span className="sidebar-tile-count">{count > 99 ? "99+" : count}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
  return (
    <div className="flex shrink-0 gap-1.25">
      {tile("home", "Home", <House />, newChat)}
      {tile("pulls", "Pull requests", <PullRequestOpen />, () => (window.location.hash = "#pull-requests"), reviews)}
      {tile("notes", "Notes", <StickyNote />, () => openNote())}
      {tile("extensions", "Extensions", <Plugin />, () => (window.location.hash = "#settings/plugins"))}
    </div>
  );
}

/** A space's row in the switcher, and its foot icon: All, or a project. */
export type Space = { id: string; project?: Project; rows: SessionRow[] };

/** The space's name and badge over its list: a click opens the switcher (NSMMq); "…" its project's menu. */
export function SpaceHeader({ spaces, current, active, onSpace, onNewProject }: { spaces: Space[]; current: Space; active: string | null; onSpace: (id: string) => void; onNewProject?: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = spaces.filter((each) => (each.project?.name ?? "All sessions").toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (id: string) => {
    onSpace(id);
    setOpen(false);
  };
  const ctrl = keysOf("show-space")[0]!;
  return (
    <div className="flex h-6 shrink-0 items-center gap-1 ps-1 pe-0.5">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger render={<button type="button" className="flex h-6 min-w-0 cursor-pointer items-center gap-1.75 rounded-control px-1 hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill" />}>
          <SpaceBadge space={current} />
          <span className="min-w-0 truncate text-xs font-semibold">{current.project?.name ?? "All sessions"}</span>
          <ChevronUpDown className="size-icon-xs shrink-0 text-faint-foreground" />
        </PopoverTrigger>
        <PopoverContent side="bottom" align="start" padded={false} className="flex w-67 flex-col p-1.5">
          <input
            autoFocus
            value={query}
            placeholder="Jump to a project"
            aria-label="Jump to a project"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && shown[0] && pick(shown[0].id)}
            className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground"
          />
          <span aria-hidden className="my-1 h-px bg-border" />
          {shown.map((each) => {
            const at = spaces.indexOf(each);
            const needs = each.rows.filter(needsYou).length;
            const here = each.id === current.id;
            return (
              <button
                key={each.id}
                type="button"
                onClick={() => pick(each.id)}
                className={cx("flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs hover:bg-fill focus-visible:focus-ring", here && "bg-fill-hover font-semibold")}
              >
                <SpaceBadge space={each} />
                <span className="min-w-0 truncate">{each.project?.name ?? "All sessions"}</span>
                <span className="shrink-0 text-2xs text-faint-foreground">{each.project ? each.rows.length || "" : needs ? `${needs} need you` : ""}</span>
                <span className="flex-1" />
                {here ? <Check className="size-icon-xs shrink-0" /> : attentionOf(each.rows, active) && <span className="size-1.5 shrink-0 rounded-capsule bg-link" />}
                {at < 9 && <span className="shrink-0 text-2xs text-quiet-foreground">{ctrl.replace("1–9", String(at + 1))}</span>}
              </button>
            );
          })}
          <span aria-hidden className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              if (onNewProject) onNewProject();
              else openAddProject();
            }}
            className="flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          >
            <Plus className="size-icon-sm" />
            New project
          </button>
        </PopoverContent>
      </Popover>
      <span className="flex-1" />
      {current.project && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<TooltipIconButton tooltip={`${current.project.name} actions`} />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <ProjectMenuItems project={current.project} chats={current.rows} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** A space's 16 badge: its project's, or All's. */
export function SpaceBadge({ space, size = "size-4 text-badge" }: { space: Space; size?: string }) {
  if (space.project) return <ProjectBadge id={space.project.id} name={space.project.name} icon={space.project.icon} size={size} />;
  return (
    <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-badge bg-fill-hover", size)}>
      <Chats className="size-3" />
    </span>
  );
}

/** The line under the favourites: Clear archives the space's finished sessions, saying how many on hover (iKtFT). */
export function ClearLine({ rows }: { rows: SessionRow[] }) {
  const done = rows.filter(finished);
  return (
    <div className="flex h-4 shrink-0 items-center gap-2 px-2.5">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <button
        type="button"
        disabled={done.length === 0}
        onClick={() => archiveRows(done)}
        aria-keyshortcuts={keysOf("clear")[0]}
        className="sidebar-clear group/clear"
      >
        <ArrowDown className="size-3" />
        <span>Clear</span>
        {done.length > 0 && <span className="sidebar-clear-more">{done.length} finished</span>}
      </button>
    </div>
  );
}

/** A project with nothing in it (iKtFT): what to do here, and Start a session. */
export function EmptySpace({ project }: { project: Project }) {
  return (
    <div role="status" className="flex flex-col items-center gap-2 px-4 pt-10 text-center">
      <Sparkle className="size-icon-lg text-faint-foreground" />
      <p className="text-label font-semibold">Nothing running in {project.name}</p>
      <p className="text-xs text-faint-foreground">Describe a task and an agent starts on it in this project.</p>
      <button type="button" onClick={() => newSession(project.id)} className="mt-1 flex h-7.5 cursor-pointer items-center gap-1.5 rounded-capsule bg-foreground px-3 text-xs font-semibold text-background hover:opacity-90 focus-visible:focus-ring">
        <Plus className="size-icon-sm" />
        Start a session
      </button>
    </div>
  );
}

/** A section's name in All (fn0j4): Needs you, Working, Quiet. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{children}</p>;
}
