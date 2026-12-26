import { type ReactNode, useEffect, useState } from "react";

import "../note/page.css";
import { ArrowLeft, DotsHorizontal, MagnifyingGlassSearch, Plus } from "../icons";
import { Button } from "./button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "./context-menu";
import { cx } from "./cx";
import { TooltipIconButton } from "./icon-button";
import { Input } from "./input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./menu";

/* The page both Scheduled and Notes are: the list on the left, the open one on the right; with no room for both they take turns. */

export type Turn = "list" | "item";
export const TwoUp = ({ turn, list, children }: { turn: Turn; list: ReactNode; children: ReactNode }) => (
  <div className="@container/two-up flex min-h-0 flex-1">
    <div data-list={turn === "list" || undefined} data-item={turn === "item" || undefined} className="group/turn flex min-h-0 min-w-0 flex-1">
      {list}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @max-card-one-row/two-up:group-data-list/turn:hidden">{children}</div>
    </div>
  </div>
);

/** Back to the list, only where it's out of sight. */
export const ToList = ({ name, onClick }: { name: string; onClick: () => void }) => (
  <div className="hidden h-11 shrink-0 items-center px-2 @max-card-one-row/two-up:flex">
    <Button size="sm" variant="ghost" onClick={onClick}>
      <ArrowLeft aria-hidden />
      {name}
    </Button>
  </div>
);

/** What was just deleted, at the list's foot, with the way back where there is one. */
export type Gone = { words: string; undo?: () => void };

/** Says what's gone for a while. */
export function useGone(): [Gone | null, (gone: Gone | null) => void] {
  const [gone, setGone] = useState<Gone | null>(null);
  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => setGone(null), 12_000);
    return () => clearTimeout(timer);
  }, [gone]);
  return [gone, setGone];
}

type Column = { title: string; news: string; query: string; onQuery: (to: string) => void; onNew: () => void; gone: Gone | null; /** Over the rows: a failure, or that it's offline. */ notice?: ReactNode; children: ReactNode };
export const ListColumn = ({ title, news, query, onQuery, onNew, gone, notice, children }: Column) => (
  <aside aria-label={title} className="note-list-column @max-card-one-row/two-up:w-full! @max-card-one-row/two-up:border-0! @max-card-one-row/two-up:group-data-item/turn:hidden!">
    <div className="flex h-11 shrink-0 items-center justify-between ps-4.5 pe-2">
      <h1 className="text-base font-semibold">{title}</h1>
      <Button size="sm" variant="outline" aria-label={news} title={news} onClick={onNew}>
        <Plus aria-hidden />
        New
      </Button>
    </div>
    <div className="relative mx-2 mb-2 shrink-0">
      <MagnifyingGlassSearch aria-hidden className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-icon-md text-muted-foreground" />
      <Input type="search" aria-label={`Search ${title.toLowerCase()}`} placeholder="Search" value={query} onChange={(event) => onQuery(event.target.value)} className="ps-8!" />
    </div>
    {notice}
    <div className="hide-scrollbar flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pb-2">{children}</div>
    <div role="status">
      {gone && (
        <p className="m-2 flex min-h-control-md items-center gap-2 rounded-control bg-fill-subtle py-1.5 ps-2.5 pe-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{gone.words}</span>
          {gone.undo && (
            <Button size="xs" variant="soft" onClick={gone.undo}>
              Undo
            </Button>
          )}
        </p>
      )}
    </div>
  </aside>
);

export const ListHead = ({ children }: { children: ReactNode }) => <h2 className="px-4.5 pt-2 pb-0.5 text-xs font-medium text-faint-foreground">{children}</h2>;

type Row = { name: string; line: string; state?: ReactNode; act?: { name: string; run: () => void }; menu?: ReactNode; on: boolean; onOpen: () => void };
/** One row. `line`: what's under its name; `state`: its last line; `act`: the one thing it needs of you, at hand; `menu`: its ⋯ and right-click menus' items. */
export function ListRow({ name, line, state, act, menu, on, onOpen }: Row) {
  const row = (
    <>
      <button type="button" aria-current={on || undefined} className="note-list-row cursor-pointer focus-visible:focus-ring" onClick={onOpen}>
        <span className={cx("w-full truncate font-medium", Boolean(menu) && "pe-6")}>{name}</span>
        {line && <span className="note-list-preview w-full">{line}</span>}
        {state && <span className={cx("mt-0.5 w-full", act && "pe-20")}>{state}</span>}
      </button>
      {act && (
        <Button size="xs" variant="outline" className="absolute end-4 bottom-1.5" aria-label={`${act.name}: ${name}`} onClick={act.run}>
          {act.name}
        </Button>
      )}
    </>
  );
  if (!menu) return <div className="note-list-item px-2">{row}</div>;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="note-list-item mx-2" />}>
        {row}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<TooltipIconButton tooltip="More" aria-label={`Actions for ${name}`} size="icon-sm" className="note-list-more" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="note-menu" finalFocus={false}>{menu}</DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent className="note-menu" finalFocus={false}>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}
