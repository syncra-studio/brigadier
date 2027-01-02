import { type ReactElement, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction } from "../components/row-action";
import { ArrowUpRight, DotsHorizontal, Pencil, Plus } from "../icons";
import { ArrangeItems } from "../splits/arrange";
import { canSplit, isFull, openSplit, rename, separate, titleOf, usePaneNow } from "../splits/layout";
import { SplitMap } from "../splits/map";
import { AddItems } from "../splits/menu";
import type { DropZone } from "./drop";
import { NameField } from "./folders";
import { chatOf, panesOf } from "../../../shared/splits";
import { Rows } from "./row";
import type { SplitEntry } from "./slide";
import type { SessionRow } from "./words";

/** A split of two or more chats in its space's list, a live folder's card: its map and name, which bring it back side by side, and its chats hung under them, rows like any other, in its layout's order. */
export function SplitItem({ entry: { split, rows }, active, row, drop }: { entry: SplitEntry; active: string | null; row: (each: SessionRow, badged: boolean) => ReactElement; drop: DropZone }) {
  const [naming, setNaming] = useState(false);
  const name = split.name ?? rows.map(titleOf).join(" + ");
  const front = usePaneNow(active ?? "");
  const on = rows.some((each) => each.id === active) ? front : undefined;
  const map = <SplitMap layout={split.layout} on={on} className={on ? "text-foreground" : "text-muted-foreground"} />;
  const menu = (
    <>
      <ArrangeItems split={split} />
      <DropdownMenuSeparator />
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
    <ContextMenu>
      <ContextMenuTrigger render={<li aria-label={`${name}, a split`} className="live-card flex flex-col" />}>
        <div data-flip={`f:${split.id}`} className="group/row relative">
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
                      <AddItems space={split.space} beside={chatOf(panesOf(split.layout)[0]!)} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </>
          )}
        </div>
        <ul {...drop(`split:${split.id}`, rows, false, canSplit, undefined, undefined, split)} className="sidebar-drop split-hung flex flex-col gap-px">
          <Rows>{rows.map((each) => row(each, true))}</Rows>
        </ul>
      </ContextMenuTrigger>
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}
