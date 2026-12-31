import { cloneElement, type ReactElement, useEffect, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction } from "../components/row-action";
import { useDaemonStatus } from "../daemon";
import { ArrowUpRight, DotsHorizontal, Pencil, Plus } from "../icons";
import { TabIcon, useTabName } from "../shell/other-tab";
import { type Tab, tabsRead, useTabs } from "../shell/tab-store";
import { bring, goTo, isFull, openSplit, rename, separate, titleOf, usePaneNow } from "../splits/layout";
import { SplitMap } from "../splits/map";
import { AddItems } from "../splits/menu";
import { NameField } from "./folders";
import { chatOf, panesOf, tabOf } from "../../../shared/splits";
import type { SplitEntry } from "./slide";
import type { SessionRow } from "./words";

/** A split in its space's list, a live folder's card: its map and name, which bring it back side by side, and its chats hung under them, each before its tabs that have a pane. */
export function SplitItem({ entry: { split, rows }, active, row }: { entry: SplitEntry; active: string | null; row: (each: SessionRow, badged: boolean) => ReactElement<{ active: boolean }> }) {
  const [naming, setNaming] = useState(false);
  const name = split.name ?? rows.map(titleOf).join(" + ");
  const front = usePaneNow(active ?? "");
  const on = rows.some((each) => each.id === active) ? front : undefined;
  const map = <SplitMap layout={split.layout} on={on} className={on ? "text-foreground" : "text-muted-foreground"} />;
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
                      <AddItems space={split.space} beside={chatOf(panesOf(split.layout)[0]!)} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenu>
      {/* A chat's own row brings its own pane, not its tab's. */}
      <ul
        className="split-hung flex flex-col gap-px"
        onClickCapture={(event) => {
          const chat = event.target instanceof Element && event.target.closest("[data-nav-row]")?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
          if (chat) bring(chat);
        }}
      >
        {rows.flatMap((each) => [
          cloneElement(row(each, true), { active: on === each.id }),
          ...panesOf(split.layout).filter((id) => tabOf(id) && chatOf(id) === each.id).map((id) => <TabRow key={id} id={id} active={on === id} />),
        ])}
      </ul>
    </li>
  );
}

/** A chat's tab standing in a pane: its icon and name; a click makes it the pane in use. */
function TabRow({ id, active }: { id: string; active: boolean }) {
  const owner = chatOf(id);
  const { daemon } = useDaemonStatus();
  // A split not opened since the app started has its chats' tabs still to be read.
  useEffect(() => {
    if (daemon) void tabsRead(owner);
  }, [owner, daemon]);
  const tab = useTabs(owner).tabs.find((each) => each.id === tabOf(id));
  return tab ? <NamedRow owner={owner} tab={tab} active={active} onClick={() => goTo(id)} /> : null;
}

function NamedRow({ owner, tab, active, onClick }: { owner: string; tab: Tab; active: boolean; onClick: () => void }) {
  return (
    <li className="group/row relative">
      <NavRow aria-current={active ? "page" : undefined} onClick={onClick}>
        <TabIcon owner={owner} tab={tab} />
        <span className="min-w-0 flex-1 truncate">{useTabName(owner, tab)}</span>
      </NavRow>
    </li>
  );
}
