import { type ReactElement, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction } from "../components/row-action";
import { ArrowUpRight, DotsHorizontal, Pencil, Plus } from "../icons";
import { isFull, openSplit, rename, separate, titleOf } from "../splits/layout";
import { SplitMap } from "../splits/map";
import { AddItems } from "../splits/menu";
import { NameField } from "./folders";
import type { SplitEntry } from "./slide";
import type { SessionRow } from "./words";

/** A split in its space's list, a live folder's card: its map and name, which bring it back side by side, and its chats hung under them. */
export function SplitItem({ entry: { split, rows }, active, row }: { entry: SplitEntry; active: string | null; row: (each: SessionRow, badged: boolean) => ReactElement }) {
  const [naming, setNaming] = useState(false);
  const name = split.name ?? rows.map(titleOf).join(" + ");
  const on = rows.some((each) => each.id === active) ? active! : undefined;
  const map = <SplitMap cols={split.cols} share={split.share} on={on} className={on ? "text-foreground" : "text-muted-foreground"} />;
  const menu = (
    <>
      <DropdownMenuItem onClick={() => setNaming(true)}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => separate(split)}>
        <ArrowUpRight />
        Separate them all
      </DropdownMenuItem>
    </>
  );
  return (
    <li aria-label={`${name}, a split`} className="live-card flex flex-col">
      <ContextMenu>
        <ContextMenuTrigger render={<div data-flip={`f:${split.id}`} className="group/row relative" />}>
          {naming ? (
            <NameField
              name={name}
              label="Name the split"
              icon={map}
              onDone={(next) => {
                setNaming(false);
                if (next !== null && next !== name) rename(split, next);
              }}
            />
          ) : (
            <>
              <NavRow className="pe-15" title="Show them side by side" onClick={() => openSplit(split)}>
                {map}
                <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
              </NavRow>
              <div className="absolute inset-y-0 end-1 flex items-center gap-0.5">
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<RowAction thread aria-label={`${name} actions`} className="opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100" />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
                </DropdownMenu>
                {!isFull(split) && (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger render={<RowAction thread aria-label="Add a session" title="Add a session" />}>
                      <Plus />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <AddItems space={split.space} beside={split.cols[0]![0]!} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenu>
      <ul className="split-hung flex flex-col gap-px">{rows.map((each) => row(each, true))}</ul>
    </li>
  );
}
