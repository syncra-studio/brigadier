import { type ReactNode, type RefObject, useRef, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuEmpty,
  DropdownMenuFilter,
  DropdownMenuInput,
  DropdownMenuItem,
  DropdownMenuList,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/menu";
import { newChat } from "../home/start";
import { ArrowDown, ChatCompose, Check, ChevronUpDown, MagnifyingGlassSearch, Plus } from "../icons";
import { openSearch } from "../palette/palette";
import { archiveRows } from "../sessions/archive";
import { keysOf } from "../shortcuts";
import { ProjectBadge } from "./row";
import { SpaceMark } from "./space-mark";
import { SpaceContextMenu, SpaceMenuItems } from "./space-menu";
import { draftSpace, orderSpaces } from "./spaces";
import { useTileDrag } from "./tile-drag";
import type { Project } from "../projects/projects";
import type { SessionRow } from "./words";
import type { Space as UserSpace } from "../../../shared/spaces";
import { attentionOf, needsYou } from "../../../shared/rows";

/*
 * The new sidebar's parts above and between its rows (oRRjI, fn0j4, NSMMq, iKtFT, qdM80): the top pill, which
 * is the space switcher, the Clear line and an empty project.
 */

/** The space showing every project's sessions. */
export { ALL } from "./here";
/** What Clear archives: nothing running or asked of you, not pinned. */
export const finished = (row: SessionRow) => row.mark === null && !row.running && !row.workersBusy && !row.workerNeeds && !row.pinned;

/** A space's row in the switcher, and its foot icon: the Inbox, or one of the user's with its projects; the Library's are a project's. `inbox` is the Inbox's look, as `space` a space's. */
export type Space = { id: string; space?: UserSpace; inbox?: UserSpace; project?: Project; projects?: Project[]; rows: SessionRow[] };
export const nameOf = (each: Space) => (each.space ?? each.inbox ?? each.project)?.name ?? "";

/** The spaces moved by drag (tile-drag.ts), at the foot and in the switcher: `shown` as they'd land, the Inbox first and one not kept yet last; `own` a space's slot, none of those two's dragged. */
export function useSpaceDrag(spaces: Space[]) {
  const draft = draftSpace.use()?.id;
  const kept = spaces.filter((each) => each.space && each.id !== draft);
  const { nav, lift, laid, zone, tileDrag } = useTileDrag(kept, "application/x-brigadier-space", (ids) => void orderSpaces(ids), { lead: 1 });
  return {
    nav,
    zone,
    shown: [...spaces.filter((each) => !each.space), ...laid, ...spaces.filter((each) => each.space && each.id === draft)],
    own: (each: Space) => ({ "data-tile-slot": each.id, "data-lifted": lift?.id === each.id || undefined, ...(kept.includes(each) && tileDrag(each)) }),
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** What a switcher row says it holds: a space its projects and loose chats, the Inbox what needs you. */
const holds = (each: Space) => {
  if (!each.space) return each.project ? String(each.rows.length || "") : each.rows.filter(needsYou).length ? `${each.rows.filter(needsYou).length} need you` : "";
  return `${plural(each.projects?.length ?? 0, "project")} · ${plural(each.rows.filter((row) => !row.project).length, "chat")}`;
};

/** The switcher's spaces, each dragged to its place. */
function SpaceRows({ spaces, current, active, field, onSpace }: { spaces: Space[]; current: Space; active: string | null; field: RefObject<HTMLInputElement | null>; onSpace: (id: string) => void }) {
  const { nav, zone, shown, own } = useSpaceDrag(spaces);
  const ctrl = keysOf("show-space")[0]!;
  return (
    <div ref={nav} {...zone}>
      {shown.map((each, at) => {
        const here = each.id === current.id;
        return (
          <div key={each.id} className="data-lifted:*:invisible" {...own(each)}>
            <DropdownMenuItem
              label={nameOf(each)}
              aria-current={here || undefined}
              className={cx(here && "bg-fill-hover font-semibold")}
              onClick={() => onSpace(each.id)}
              // Its own would cancel the press a drag starts from, to keep the keyboard in the field: handed back once pressed, as at once would too.
              onMouseDown={(event) => event.preventBaseUIHandler()}
              onFocus={() => requestAnimationFrame(() => field.current?.focus())}
            >
              <SpaceBadge space={each} />
              <span className="min-w-0 truncate text-xs">{nameOf(each)}</span>
              <span className="shrink-0 text-2xs text-faint-foreground">{holds(each)}</span>
              <span className="flex-1" />
              {here ? <Check className="size-icon-xs!" /> : attentionOf(each.rows, active) && <span className="size-1.5 shrink-0 rounded-capsule bg-link" />}
              {at < 9 && <span className="shrink-0 text-2xs text-quiet-foreground">{ctrl.replace("1–9", String(at + 1))}</span>}
            </DropdownMenuItem>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The top pill: the space showing, a click on it opening the spaces to jump to and its own actions; then Search and New
 * chat. A right-click anywhere on it is the space's menu.
 */
export function TopPill({ spaces, current, active, onSpace, onNewSpace }: { spaces: Space[]; current: Space; active: string | null; onSpace: (id: string) => void; onNewSpace: () => void }) {
  const pill = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const only = spaces.length === 2;
  const look = current.space ?? current.inbox;
  return (
    <SpaceContextMenu space={look} only={only} onNewSpace={onNewSpace} render={<div ref={pill} className="sidebar-pill" />}>
      <DropdownMenuFilter autoHighlight>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start text-foreground focus-visible:focus-ring">
            <SpaceBadge space={current} />
            <span className="min-w-0 truncate font-semibold">{nameOf(current)}</span>
            <ChevronUpDown className="size-icon-xs shrink-0 text-faint-foreground" />
          </DropdownMenuTrigger>
          {/* New space and Space settings open their page on its name, which keeps the keyboard. */}
          <DropdownMenuContent anchor={pill} align="start" className="w-67" finalFocus={() => document.getElementById("space-name") ?? true}>
            <DropdownMenuInput ref={field} aria-label="Jump to a space" placeholder="Jump to a space" className="h-7.5 w-full bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground" />
            <DropdownMenuSeparator />
            <DropdownMenuList className="outline-none">
              <SpaceRows spaces={spaces} current={current} active={active} field={field} onSpace={onSpace} />
              <DropdownMenuItem onClick={onNewSpace}>
                <Plus />
                New space
              </DropdownMenuItem>
              {look && (
                <>
                  <DropdownMenuSeparator />
                  <SpaceMenuItems space={look} only={only} />
                </>
              )}
            </DropdownMenuList>
            <DropdownMenuEmpty className="px-2 text-xs text-faint-foreground">Nothing matches</DropdownMenuEmpty>
          </DropdownMenuContent>
        </DropdownMenu>
      </DropdownMenuFilter>
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-me-1.5" onClick={openSearch}>
        <MagnifyingGlassSearch />
      </TooltipIconButton>
      <TooltipIconButton tooltip="New chat" shortcut={keysOf("new-session")[0]} className="-me-1.5" onClick={newChat}>
        <ChatCompose />
      </TooltipIconButton>
    </SpaceContextMenu>
  );
}

/** A space's 16 badge: its own, the Inbox's (`filled`, its tray as the one showing), or its project's. */
export function SpaceBadge({ space, size = "size-4 text-badge", filled }: { space: Space; size?: string; filled?: boolean }) {
  const look = space.space ?? space.inbox;
  if (look) return <SpaceMark space={look} size={size} filled={filled} />;
  const own = space.project;
  return own && <ProjectBadge id={own.id} name={own.name} icon={own.icon} colour={own.colour} size={size} />;
}

/** The line under the pinned: Clear archives the space's finished sessions, saying how many on hover and asking in its place first (iKtFT). */
export function ClearLine({ rows }: { rows: SessionRow[] }) {
  const done = rows.filter(finished);
  const [asking, setAsking] = useState(false);
  if (asking && done.length > 0)
    return (
      <div
        role="group"
        aria-label="Clear finished chats"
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

/** A section's name in All (fn0j4): Needs you, Working, Quiet. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{children}</p>;
}
