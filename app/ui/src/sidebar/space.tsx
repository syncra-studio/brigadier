import { type ReactNode, type RefObject, useRef } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { RowActionsSlot } from "../components/row-action";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Check, ChevronUpDown, MagnifyingGlassSearch, Plus, Unpin } from "../icons";
import { SpacesIcon } from "../icons/sidebar";
import { store } from "../onboarding/api";
import { openSearch } from "../palette/palette";
import { pinProject } from "../projects/projects";
import { keysOf } from "../shortcuts";
import { pin } from "./actions";
import { pinFolder } from "./folders";
import { Chevron } from "./groups";
import { ProjectBadge } from "./row";
import type { Pinned } from "./slide";
import { SpaceMark } from "./space-mark";
import { SpaceContextMenu, SpaceMenuItems } from "./space-menu";
import { addAllSpaces, draftSpace, editedSpace, orderSpaces, useSpaces } from "./spaces";
import { useTileDrag } from "./tile-drag";
import type { Project } from "../projects/projects";
import type { SessionRow } from "./words";
import { ALL_SPACES, type Space as UserSpace } from "../../../shared/spaces";
import { attentionOf } from "../../../shared/rows";

/*
 * The new sidebar's parts above and between its rows (oRRjI, fn0j4, NSMMq, iKtFT, qdM80): the top pill, a
 * space's settings and the space switcher, a part's header and a section's name.
 */

/** What Clear archives: nothing running or asked of you, not pinned. */
export const finished = (row: SessionRow) => row.mark === null && !row.running && !row.workersBusy && !row.workerNeeds && !row.pinned;

/** A space's row in the switcher, and its foot icon: one of the user's, with its projects. */
export type Space = { id: string; space?: UserSpace; project?: Project; projects?: Project[]; rows: SessionRow[] };
export const nameOf = (each: Space) => (each.space ?? each.project)?.name ?? "";

/** The spaces moved by drag (tile-drag.ts), at the foot and in the switcher: `shown` as they'd land, All spaces staying first and one not kept yet last; `own` a space's slot, those two not dragged. */
export function useSpaceDrag(spaces: Space[]) {
  const draft = draftSpace.use()?.id;
  const kept = spaces.filter((each) => each.space && each.id !== draft && each.id !== ALL_SPACES);
  const all = spaces.filter((each) => each.id === ALL_SPACES);
  const { nav, lift, laid, zone, tileDrag } = useTileDrag(kept, "application/x-brigadier-space", (ids) => void orderSpaces(ids), { lead: all.length });
  return {
    nav,
    zone,
    shown: [...all, ...laid, ...spaces.filter((each) => each.space && each.id === draft)],
    own: (each: Space) => ({ "data-tile-slot": each.id, "data-lifted": lift?.id === each.id || undefined, ...(kept.includes(each) && tileDrag(each)) }),
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** What a switcher row says it holds: its projects and loose chats; All spaces, its projects. */
const holds = (each: Space) => [plural(each.projects?.length ?? 0, "project"), each.id !== ALL_SPACES && plural(each.rows.filter((row) => !row.project).length, "chat")].filter(Boolean).join(" · ");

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
 * The top pill: the space showing, a click on its name opening its settings and another closing them; the arrows, the
 * spaces to jump to and its own actions; then Search. All spaces, with no settings page, opens the spaces from its name
 * too. A right-click anywhere on it is the space's menu.
 */
export function TopPill({ spaces, current, active, settings, onSpace, onNewSpace }: { spaces: Space[]; current: Space; active: string | null; /** Whether its settings show. */ settings: boolean; onSpace: (id: string) => void; onNewSpace: () => void }) {
  const pill = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const only = spaces.length === 1;
  const look = current.space;
  const { all } = useSpaces();
  const named = look && current.id !== ALL_SPACES;
  const name = (
    <>
      <span data-pill-mark className="flex shrink-0">
        <SpaceBadge space={current} />
      </span>
      <span className="min-w-0 truncate font-semibold">{nameOf(current)}</span>
    </>
  );
  return (
    <SpaceContextMenu space={look} only={only} onNewSpace={onNewSpace} render={<div ref={pill} className="sidebar-pill" />}>
      {named && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-expanded={settings}
                aria-label={`${nameOf(current)} settings`}
                onClick={() => editedSpace.set(settings ? null : look)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch text-start text-foreground focus-visible:focus-ring"
              />
            }
          >
            {name}
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            {settings ? "Back to chats" : "Space settings"}
          </TooltipContent>
        </Tooltip>
      )}
      <DropdownMenuFilter autoHighlight>
        <DropdownMenu modal={false}>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  aria-label={named ? "Switch space" : `${nameOf(current)}, switch space`}
                  className={cx(
                    "group flex cursor-pointer items-center focus-visible:focus-ring",
                    named ? "size-6 shrink-0 justify-center rounded-control hover:bg-fill-hover aria-expanded:bg-fill-hover" : "min-w-0 flex-1 gap-2 self-stretch text-start text-foreground",
                  )}
                />
              }
            >
              {!named && name}
              <ChevronUpDown className="size-icon-sm shrink-0 text-faint-foreground group-hover:text-foreground group-aria-expanded:text-foreground" />
            </TooltipTrigger>
            <TooltipContent side="bottom">Switch space</TooltipContent>
          </Tooltip>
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
              {!all && (
                <DropdownMenuItem onClick={addAllSpaces}>
                  <SpacesIcon />
                  All spaces
                </DropdownMenuItem>
              )}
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
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-ms-1 -me-1.5" onClick={openSearch}>
        <MagnifyingGlassSearch />
      </TooltipIconButton>
    </SpaceContextMenu>
  );
}

/** A space's 16 badge: its own, or its project's. */
function SpaceBadge({ space, size = "size-4 text-badge" }: { space: Space; size?: string }) {
  if (space.space) return <SpaceMark space={space.space} size={size} />;
  const own = space.project;
  return own && <ProjectBadge id={own.id} name={own.name} icon={own.icon} colour={own.colour} size={size} />;
}

// The headers folded, each `pinned:`, `projects:` or `recents:` and its space's id, kept across launches.
const FOLDS = "sidebar.folds";
const folds = store<string[]>(JSON.parse(localStorage.getItem(FOLDS) ?? "[]") as string[]);
/** Whether the header of `key` is folded, and its fold. */
export function useFold(key: string): [boolean, () => void] {
  const folded = folds.use().includes(key);
  const flip = () => {
    const next = [...folds.get().filter((each) => each !== key), ...(folded ? [] : [key])];
    folds.set(next);
    localStorage.setItem(FOLDS, JSON.stringify(next));
  };
  return [folded, flip];
}

/**
 * A part's header: its quiet name at its foot; pointed at, a chevron; a click folds what's under it, and folded
 * it says how many (`count`). `tall` heads a view's list. `end` shows at its end while pointed at; `menu` is its right-click.
 */
export function SectionHead({ label, open, count, tall = false, end, menu, onFold }: { label: string; open: boolean; count?: number; tall?: boolean; end?: ReactNode; menu?: ReactNode; onFold: () => void }) {
  return (
    <ContextMenu disabled={!menu}>
      <ContextMenuTrigger render={<div className={cx("group/row flex shrink-0 items-end", tall ? "h-8.5" : "h-7")} />}>
        <div className="relative flex h-5.5 flex-1 items-center">
          <button type="button" aria-expanded={open} onClick={onFold} className="flex h-full cursor-pointer items-center gap-1 rounded-row px-2 text-xs font-medium text-faint-foreground focus-visible:focus-ring">
            {label}
            <Chevron open={open} />
            {!open && Boolean(count) && <span className="text-2xs tabular-nums">{count}</span>}
          </button>
          {end && <RowActionsSlot thread className="end-1">{end}</RowActionsSlot>}
        </div>
      </ContextMenuTrigger>
      {menu && <ContextMenuContent>{menu}</ContextMenuContent>}
    </ContextMenu>
  );
}

/** Unpin all, the Pinned header's right-click: everything pinned here goes back to its own place. */
export function UnpinAll({ pinned }: { pinned: Pinned[] }) {
  return (
    <ContextMenuItem
      disabled={pinned.length === 0}
      onClick={() => {
        for (const each of pinned) {
          if ("row" in each) pin(each.row, false);
          else if ("group" in each) void pinProject(each.group.project!, false);
          else void pinFolder(each.folder.folder, null);
        }
      }}
    >
      <Unpin />
      Unpin all
    </ContextMenuItem>
  );
}

/** A section's name (fn0j4): Needs you, Working. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">{children}</p>;
}
