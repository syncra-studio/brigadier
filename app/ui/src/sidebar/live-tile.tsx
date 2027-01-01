import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { PIN_WORDS, type FolderPin } from "../../../shared/pins";
import { isPullsFiltered, pullCountText } from "../../../shared/live-pulls";
import type { Folder } from "../../../shared/spaces";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowLeft, Filter, Reload } from "../icons";
import { StarFilled } from "../icons/composer";
import { LiveIcon, QuietLine } from "./live-parts";
import { pullRows, PullsMenu, usePulls } from "./live-pulls";
import { PullsFilterForm } from "./live-pulls-filter";
import { useKeptRuns } from "./live-scheduled";
import { SPRINGS, spring } from "./motion";
import { unpin } from "./pin-store";
import { restorePulls, setPullsPrefs, useSpaces } from "./spaces";
import type { SessionRow } from "./words";

/*
 * A live folder in the favorites grid: clicking its tile opens its list right under it, with a filter editor for Pull
 * requests folders and a live count badge on the tile.
 */

const popIn = (el: HTMLElement | null) => void el?.animate([{ opacity: 0, scale: 0.1 }, { opacity: 1, scale: 1 }], spring(SPRINGS.count));

type RowRenderer = (each: SessionRow, badged: boolean, indent?: number) => ReactNode;

type TileProps = {
  pin: FolderPin;
  folder: Folder;
  lifted: boolean;
  hidden: boolean;
  drag: object;
  rows: SessionRow[] | undefined;
  row?: RowRenderer;
};

/** Dispatches to the Pull requests or Scheduled runs live folder tile. */
export function LiveFolderTile(props: TileProps) {
  if (props.folder.live?.kind === "pulls") return <PullsFolderTile {...props} />;
  return <RunsFolderTile {...props} />;
}

/** A Pull requests live folder tile: opens its rows under the tile, with Filters and Refresh in the header. */
function PullsFolderTile({ pin, folder, lifted, hidden, drag }: TileProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"list" | "filters">("list");
  const trigger = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const read = usePulls(folder.id, folder.space, true, true);
  const filtered = isPullsFiltered(read.prefs);
  const tileCount = pullCountText(read.pulls.length, read.lowerBound, 99);
  const headerCount = read.countLabel;

  useEffect(() => {
    if (lifted) setOpen(false);
  }, [lifted]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setView("list");
  };

  const openFilters = () => {
    setView("filters");
    requestAnimationFrame(() => setOpen(true));
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <ContextMenu>
        <ContextMenuTrigger render={<div ref={trigger} data-tile-slot={pin.id} data-lifted={lifted || undefined} hidden={hidden} {...drag} />}>
          <Tooltip disabled={open || lifted}>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button type="button" aria-label={folder.name} aria-current={open ? "page" : undefined} aria-expanded={open} className="sidebar-tile w-full" />
                  }
                />
              }
            >
              <LiveIcon live={folder.live!} />
              {tileCount && <span ref={popIn} className="sidebar-tile-count">{tileCount}</span>}
            </TooltipTrigger>
            <TooltipContent side="bottom">{folder.name}</TooltipContent>
          </Tooltip>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <PullsMenu id={folder.id} space={folder.space} name={folder.name} prefs={read.prefs} again={read.again} onEdit={openFilters} />
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => unpin(pin.id)}>
            <StarFilled />
            {PIN_WORDS.unpin}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent ref={popup} anchor={trigger} side="bottom" align="start" sideOffset={spacingPx} padded={false} aria-label={folder.name} className="flex max-h-96 w-72 flex-col p-1.5">
        {view === "filters" ? (
          <>
            <div className="flex h-7 shrink-0 items-center gap-1 px-1">
              <TooltipIconButton look="bar" tooltip="Back" onClick={() => setView("list")}>
                <ArrowLeft />
              </TooltipIconButton>
              <span className="min-w-0 flex-1 truncate text-xs font-medium">Filters</span>
            </div>
            <span aria-hidden className="my-1 h-px shrink-0 bg-border" />
            <div className="min-h-0 overflow-y-auto p-1.5">
              <PullsFilterForm
                space={folder.space}
                prefs={read.prefs}
                scopes={read.scopes}
                container={popup}
                onPatch={(patch) => void setPullsPrefs(folder.id, patch)}
                onRestore={() => void restorePulls(folder.id)}
                onClose={() => onOpenChange(false)}
              />
            </div>
          </>
        ) : (
          <>
            <div className="flex h-7 shrink-0 items-center gap-1.5 ps-2 pe-0.5">
              <span className="min-w-0 flex-1 truncate text-xs font-medium">{folder.name}</span>
              {headerCount && <span className="shrink-0 text-2xs text-faint-foreground tabular-nums">{headerCount}</span>}
              <TooltipIconButton look="bar" tooltip="Filters" className={cx(filtered && "text-link")} onClick={() => setView("filters")}>
                <Filter />
              </TooltipIconButton>
              <TooltipIconButton look="bar" tooltip="Refresh" onClick={read.again}>
                <Reload />
              </TooltipIconButton>
            </div>
            <span aria-hidden className="my-1 h-px shrink-0 bg-border" />
            <ul className="peek-rows flex min-h-0 flex-col gap-px overflow-y-auto">
              {pullRows(folder.id, 0, read, () => onOpenChange(false))}
            </ul>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** A Scheduled runs live folder tile: opens its runs under the tile. */
function RunsFolderTile({ pin, folder, lifted, hidden, drag, rows, row }: TileProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const { within } = useSpaces();
  const folderRows = useMemo(() => (rows ?? []).filter((each) => within(each) === folder.id), [rows, within, folder.id]);
  const fallbackRow: RowRenderer = (each) => (
    <li key={each.id} className="truncate px-2 py-1 text-sm">
      {each.title || "Untitled"}
    </li>
  );
  const runs = useKeptRuns(folder, folderRows, row ?? fallbackRow, 0);
  const count = runs?.count ?? 0;

  useEffect(() => {
    if (lifted) setOpen(false);
  }, [lifted]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ContextMenu>
        <ContextMenuTrigger render={<div ref={trigger} data-tile-slot={pin.id} data-lifted={lifted || undefined} hidden={hidden} {...drag} />}>
          <Tooltip disabled={open || lifted}>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button type="button" aria-label={folder.name} aria-current={open ? "page" : undefined} aria-expanded={open} className="sidebar-tile w-full" />
                  }
                />
              }
            >
              <LiveIcon live={folder.live!} />
              {count > 0 && <span ref={popIn} className="sidebar-tile-count">{count > 99 ? "99+" : count}</span>}
            </TooltipTrigger>
            <TooltipContent side="bottom">{folder.name}</TooltipContent>
          </Tooltip>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {runs?.menu && (
            <>
              {runs.menu}
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem onClick={() => unpin(pin.id)}>
            <StarFilled />
            {PIN_WORDS.unpin}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent anchor={trigger} side="bottom" align="start" sideOffset={spacingPx} padded={false} aria-label={folder.name} className="flex max-h-96 w-72 flex-col p-1.5">
        <div className="flex h-7 shrink-0 items-center gap-1.5 px-2">
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{folder.name}</span>
          {count > 0 && <span className="shrink-0 text-2xs text-faint-foreground tabular-nums">{count}</span>}
        </div>
        <span aria-hidden className="my-1 h-px shrink-0 bg-border" />
        <ul className="peek-rows flex min-h-0 flex-col gap-px overflow-y-auto" onClickCapture={() => setOpen(false)}>
          {runs?.items.length ? runs.items : <QuietLine id={`empty:${folder.id}`} depth={0}>No chats yet</QuietLine>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
