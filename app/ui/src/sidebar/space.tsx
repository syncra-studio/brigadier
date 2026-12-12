import { type ReactNode, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { newChat, newSession } from "../home/start";
import { ArrowDown, Branch, Check, ChevronUpDown, DotsHorizontal, MagnifyingGlassSearch, Plus, SettingsSlider } from "../icons";
import { Tray } from "../icons/sidebar";
import { openSearch } from "../palette/palette";
import { useGit } from "../panel/git";
import { type TouchedRepo, useBranchMenu } from "../panel/card";
import { openPr } from "../panel/open";
import { useCardBranch } from "../shell/summary-card";
import { toggleSide, useSide } from "../shell/right-panel";
import { daemonRun } from "../session/composer";
import { showToast } from "../components/toast";
import { openAddProject } from "../projects/store";
import { archiveRows } from "../sessions/archive";
import { keysOf } from "../shortcuts";
import { RowMenuItems } from "./menu";
import { ProjectMenuItems } from "./project-row";
import { ProjectBadge } from "./row";
import type { Project } from "../projects/projects";
import type { SessionRow } from "./words";
import { attentionOf, needsYou } from "../../../shared/rows";

/*
 * The new sidebar's parts above and between its rows (oRRjI, fn0j4, NSMMq, iKtFT, qdM80): the top pill, the space's
 * header and its switcher, the Clear line and an empty project.
 */

/** The space showing every project's sessions. */
export const ALL = "all";
/** The New project page's slide id, mounted one step past the last space. */
export const NEW_SPACE = "__new__";

/** What Clear archives: nothing running or asked of you, not a favourite. */
export const finished = (row: SessionRow) => row.mark === null && !row.running && !row.workersBusy && !row.workerNeeds && !row.pinned;

/** The pages a tile opens; the one showing is lit and no session row is (qdM80). */
export type Page = "home" | "pulls" | "notes" | "extensions";

/** The top pill: the open session's branch, a click on it opening the branch's menu, the Changes row's (useBranchMenu),
 *  Search, and the session's own menu, its row's; else Search (oRRjI, iKtFT). A session in several repos shows their
 *  branch, or how many, and how many repos; a click opens its summary, whose Changes lists each repo's. */
export function TopPill({ active, row, project, onRename }: { active: string | null; row?: SessionRow | undefined; project?: Project | undefined; onRename: (row: SessionRow) => void }) {
  const { source, target } = useGit();
  const pill = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const card = useCardBranch(active ?? "");
  // A folder chat's pill is the repo its watch follows: Copy and Switch only, as that repo's row on the card.
  const owner = active && !card.folderChat ? active : undefined;
  const menu = useBranchMenu({ data: card.data, ops: card.ops, nowMs: Date.now(), project: card.project, owner, prs: card.prs, onViewPr: (pr) => owner && openPr(owner, pr), anchor: pill });
  const failed = menu.updated && "error" in menu.updated ? menu.updated.error : null;
  useEffect(() => {
    if (failed) showToast(failed, { tone: "error" });
  }, [failed]);
  const side = useSide(active ?? "");
  const [repos, setRepos] = useState<{ owner: string; list: TouchedRepo[] } | null>(null);
  const updated = card.row?.updated;
  useEffect(() => {
    if (!active || !card.folderChat) return;
    let live = true;
    void daemonRun(["source", active, "repos"]).then((reply) => live && reply.ok && setRepos({ owner: active, list: reply.repos.filter((repo: TouchedRepo) => repo.claimed) }));
    return () => {
      live = false;
    };
  }, [active, card.folderChat, updated]);
  const many = card.folderChat && repos?.owner === active && repos.list.length > 1 ? repos.list : null;
  const branch = active && target && "session" in target && target.session.split("@")[0] === active ? source?.branch : null;
  if (!active || !(branch || many))
    return (
      <button type="button" onClick={openSearch} className="sidebar-pill cursor-pointer text-faint-foreground hover:bg-fill-hover focus-visible:focus-ring">
        <MagnifyingGlassSearch />
        <span className="min-w-0 flex-1 truncate text-start">Search or start a session</span>
        <Kbd>{keysOf("search")[0]}</Kbd>
      </button>
    );
  return (
    <div ref={pill} className="sidebar-pill">
      {many ? (
        <button type="button" onClick={() => !side.cards.includes("summary") && toggleSide(active, "summary", side)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start focus-visible:focus-ring">
          <Branch className="size-icon-xs shrink-0 text-faint-foreground" />
          <span className="min-w-0 truncate">{many.every((repo) => repo.branch === many[0]!.branch) && many[0]!.branch ? many[0]!.branch : `${many.length} branches`}</span>
          <span className="shrink-0 text-2xs text-faint-foreground">{many.length} repos</span>
        </button>
      ) : (
        <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start focus-visible:focus-ring">
            <Branch className="size-icon-xs shrink-0 text-faint-foreground" />
            <span className="min-w-0 flex-1 truncate">{branch}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent anchor={pill} align="start">
            {menu.items}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {menu.pickers}
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-me-1" onClick={openSearch}>
        <MagnifyingGlassSearch />
      </TooltipIconButton>
      {row && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<TooltipIconButton tooltip="Session" className="-me-1.5" />}>
            <SettingsSlider />
          </DropdownMenuTrigger>
          <DropdownMenuContent anchor={pill} align="end">
            <RowMenuItems row={row} project={project} onRename={() => onRename(row)} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** A space's row in the switcher, and its foot icon: All, or a project. */
export type Space = { id: string; project?: Project; rows: SessionRow[] };

/** The space's name and badge over its list, a row like the sessions under it: pointed at, it fills and shows its arrows and "…"; a click opens the switcher (NSMMq), "…" its project's menu. */
export function SpaceHeader({ spaces, current, active, onSpace, onNewProject }: { spaces: Space[]; current: Space; active: string | null; onSpace: (id: string) => void; onNewProject?: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = spaces.filter((each) => (each.project?.name ?? INBOX).toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (id: string) => {
    onSpace(id);
    setOpen(false);
  };
  const ctrl = keysOf("show-space")[0]!;
  return (
    <div data-space-header className="group/row relative shrink-0">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger render={<NavRow className={cx("aria-expanded:bg-fill", current.project && "pe-8")} />}>
          <SpaceBadge space={current} />
          <span className="min-w-0 truncate text-xs font-semibold">{current.project?.name ?? INBOX}</span>
          <ChevronUpDown className="size-icon-xs! text-faint-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 group-has-aria-expanded/row:opacity-100" />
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
                <span className="min-w-0 truncate">{each.project?.name ?? INBOX}</span>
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
      {current.project && (
        <RowActionsSlot thread className="end-1">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${current.project.name} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <ProjectMenuItems project={current.project} chats={current.rows} />
            </DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      )}
    </div>
  );
}

/** What the space of every project's sessions is called. */
export const INBOX = "Inbox";

/** A space's 16 badge: its project's, or the Inbox's bare tray. */
export function SpaceBadge({ space, size = "size-4 text-badge" }: { space: Space; size?: string }) {
  if (space.project) return <ProjectBadge id={space.project.id} name={space.project.name} icon={space.project.icon} colour={space.project.colour} size={size} />;
  return <Tray className={cx("shrink-0", size)} />;
}

/** The line under the favourites: Clear archives the space's finished sessions, saying how many on hover and asking in its place first (iKtFT). */
export function ClearLine({ rows }: { rows: SessionRow[] }) {
  const done = rows.filter(finished);
  const [asking, setAsking] = useState(false);
  if (asking && done.length > 0)
    return (
      <div
        role="group"
        aria-label="Clear finished sessions"
        className="my-2.5 flex h-4 shrink-0 animate-fade-in items-center gap-1 px-2.5 text-2xs text-muted-foreground motion-reduce:animate-none"
        onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), setAsking(false))}
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setAsking(false)}
      >
        <span className="min-w-0 flex-1 truncate">Clear {done.length} finished?</span>
        <button type="button" className="sidebar-clear-answer" onClick={() => setAsking(false)}>
          Cancel
        </button>
        <button
          type="button"
          autoFocus
          className="sidebar-clear-answer text-foreground"
          onClick={() => {
            setAsking(false);
            archiveRows(done);
          }}
        >
          Clear
        </button>
      </div>
    );
  return (
    <div className="my-2.5 flex h-4 shrink-0 items-center gap-2 px-2.5">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <button
        type="button"
        disabled={done.length === 0}
        onClick={() => setAsking(true)}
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

/** A project, or the Inbox, with nothing in it (iKtFT): the New session row a full list ends with, and a line that leaves with the first session. */
export function EmptySpace({ project }: { project?: Project }) {
  return (
    <div className="flex flex-col gap-1.5">
      <NavRow className="group/new text-faint-foreground hover:text-foreground" onClick={() => (project ? newSession(project.id) : newChat())}>
        <Plus />
        <span className="flex-1">New session</span>
        <Kbd className="opacity-0 group-hover/new:opacity-100">{keysOf("new-session")[0]}</Kbd>
      </NavRow>
      <p role="status" className="px-2 text-2xs text-faint-foreground">
        {project
          ? `No sessions here yet. What you start in ${project.name} shows up in this list.`
          : "Every session from all your projects shows up here. The ones that need you come first."}
      </p>
    </div>
  );
}

/** A section's name in All (fn0j4): Needs you, Working, Quiet. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{children}</p>;
}
