import { type ReactNode, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { newChat } from "../home/start";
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
import { archiveRows } from "../sessions/archive";
import { keysOf } from "../shortcuts";
import { RowMenuItems } from "./menu";
import { ProjectBadge } from "./row";
import { SpaceMark } from "./space-mark";
import type { Project } from "../projects/projects";
import type { SessionRow } from "./words";
import type { Space as UserSpace } from "../../../shared/spaces";
import { attentionOf, needsYou } from "../../../shared/rows";

/*
 * The new sidebar's parts above and between its rows (oRRjI, fn0j4, NSMMq, iKtFT, qdM80): the top pill, the space's
 * header and its switcher, the Clear line and an empty project.
 */

/** The space showing every project's sessions. */
export { ALL } from "./here";
/** What Clear archives: nothing running or asked of you, not pinned. */
export const finished = (row: SessionRow) => row.mark === null && !row.running && !row.workersBusy && !row.workerNeeds && !row.pinned;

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
  const session = row && (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Session" className="-me-1.5" />}>
        <SettingsSlider />
      </DropdownMenuTrigger>
      <DropdownMenuContent anchor={pill} align="end">
        <RowMenuItems row={row} project={project} onRename={() => onRename(row)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
  if (!active || !(branch || many)) {
    if (!session)
      return (
        <button type="button" onClick={openSearch} className="sidebar-pill cursor-pointer text-faint-foreground hover:bg-fill-hover focus-visible:focus-ring">
          <MagnifyingGlassSearch />
          <span className="min-w-0 flex-1 truncate text-start">Search or start a session</span>
          <Kbd>{keysOf("search")[0]}</Kbd>
        </button>
      );
    // A session with no branch to show: Search still, and the session's own menu at its end.
    return (
      <div ref={pill} className="sidebar-pill">
        <button type="button" onClick={openSearch} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start text-faint-foreground focus-visible:focus-ring">
          <MagnifyingGlassSearch className="size-icon-xs shrink-0" />
          <span className="min-w-0 flex-1 truncate">Search or start a session</span>
        </button>
        {session}
      </div>
    );
  }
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
      {session}
    </div>
  );
}

/** A space's row in the switcher, and its foot icon: the Inbox, or one of the user's with its projects; the Library's are a project's. */
export type Space = { id: string; space?: UserSpace; project?: Project; projects?: Project[]; rows: SessionRow[] };
export const nameOf = (each: Space) => each.space?.name ?? each.project?.name ?? INBOX;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** What a switcher row says it holds: a space its projects and loose chats, the Inbox what needs you. */
const holds = (each: Space) => {
  if (!each.space) return each.project ? String(each.rows.length || "") : each.rows.filter(needsYou).length ? `${each.rows.filter(needsYou).length} need you` : "";
  return `${plural(each.projects?.length ?? 0, "project")} · ${plural(each.rows.filter((row) => !row.project).length, "chat")}`;
};

/**
 * The space's name and badge over its list, a row like the sessions under it: pointed at, it fills and shows its arrows
 * and "…"; a click opens the switcher (NSMMq), "…" the space's `menu`. `naming`: its name in a field, selected to type
 * over, as a new space and Rename show it; Enter or leaving it changed names it.
 */
export function SpaceHeader({ spaces, current, active, onSpace, onNewSpace, naming = false, onName, menu }: {
  spaces: Space[];
  current: Space;
  active: string | null;
  onSpace: (id: string) => void;
  onNewSpace: () => void;
  naming?: boolean;
  onName?: (name: string | null) => void;
  menu?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!naming) return;
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [naming]);
  const shown = spaces.filter((each) => nameOf(each).toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (id: string) => {
    onSpace(id);
    setOpen(false);
  };
  const ctrl = keysOf("show-space")[0]!;
  if (naming)
    return (
      <div data-space-header className="flex min-h-nav-row shrink-0 items-center gap-2 rounded-control bg-fill ps-2 pe-1.5">
        <SpaceBadge space={current} />
        <input
          ref={field}
          defaultValue={nameOf(current)}
          spellCheck={false}
          aria-label="Name the space"
          className="h-full min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none"
          onKeyDown={(event) => {
            if (event.key === "Enter") onName?.(event.currentTarget.value.trim() || nameOf(current));
            else if (event.key === "Escape") onName?.(null);
          }}
          onBlur={(event) => {
            const name = event.currentTarget.value.trim();
            onName?.(name && name !== nameOf(current) ? name : null);
          }}
        />
      </div>
    );
  return (
    <div data-space-header className="group/row relative shrink-0">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger render={<NavRow className={cx("aria-expanded:bg-fill", Boolean(menu) && "pe-8")} />}>
          <SpaceBadge space={current} />
          <span className="min-w-0 truncate text-xs font-semibold">{nameOf(current)}</span>
          <ChevronUpDown className="size-icon-xs! text-faint-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 group-has-aria-expanded/row:opacity-100" />
        </PopoverTrigger>
        <PopoverContent side="bottom" align="start" padded={false} className="flex w-67 flex-col p-1.5">
          <input
            autoFocus
            value={query}
            placeholder="Jump to a space"
            aria-label="Jump to a space"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && shown[0] && pick(shown[0].id)}
            className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground"
          />
          <span aria-hidden className="my-1 h-px bg-border" />
          {shown.map((each) => {
            const at = spaces.indexOf(each);
            const here = each.id === current.id;
            return (
              <button
                key={each.id}
                type="button"
                onClick={() => pick(each.id)}
                className={cx("flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs hover:bg-fill focus-visible:focus-ring", here && "bg-fill-hover font-semibold")}
              >
                <SpaceBadge space={each} />
                <span className="min-w-0 truncate">{nameOf(each)}</span>
                <span className="shrink-0 text-2xs text-faint-foreground">{holds(each)}</span>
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
              onNewSpace();
            }}
            className="flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          >
            <Plus className="size-icon-sm" />
            New space
          </button>
        </PopoverContent>
      </Popover>
      {menu && (
        <RowActionsSlot thread className="end-1">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${nameOf(current)} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      )}
    </div>
  );
}

/** What the space of every project's sessions is called. */
export const INBOX = "Inbox";

/** A space's 16 badge: its own or its project's, or the Inbox's bare tray. */
export function SpaceBadge({ space, size = "size-4 text-badge" }: { space: Space; size?: string }) {
  if (space.space) return <SpaceMark space={space.space} size={size} />;
  const own = space.project;
  if (own) return <ProjectBadge id={own.id} name={own.name} icon={own.icon} colour={own.colour} size={size} />;
  return <Tray className={cx("shrink-0", size)} />;
}

/** The line under the pinned: Clear archives the space's finished sessions, saying how many on hover and asking in its place first (iKtFT). */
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

/** The Inbox with nothing in it (iKtFT): the New chat row a full list ends with, and a line that leaves with the first chat. */
export function EmptySpace() {
  return (
    <div className="flex flex-col gap-1.5">
      <NavRow className="group/new text-faint-foreground hover:text-foreground" onClick={newChat}>
        <Plus />
        <span className="flex-1">New chat</span>
        <Kbd className="opacity-0 group-hover/new:opacity-100">{keysOf("new-session")[0]}</Kbd>
      </NavRow>
      <p role="status" className="px-2 text-2xs text-faint-foreground">Every chat from all your spaces shows up here. The ones that need you come first.</p>
    </div>
  );
}

/** A section's name in All (fn0j4): Needs you, Working, Quiet. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{children}</p>;
}
