import { memo, type MouseEvent, useEffect, useState } from "react";

import { cx } from "../components/cx";
import { NavRow } from "../components/nav";
import { RowAction } from "../components/row-action";
import { Skeleton } from "../components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { FolderPlus, Plus } from "../icons";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { lay as layOut, type Lay as SharedLay, type Pinned as SharedPinned, SECTIONS, visible } from "../../../shared/sidebar";
import { type DropZone, FOLDER_DRAG, PROJECT_DRAG, useDragEnd } from "./drop";
import { type FolderEntry, FolderItem, type LevelProps } from "./folders";
import { ScheduledFolder, SessionPullsFolder } from "./live";
import { Groups, LaidGroup, NewChatRow } from "./groups";
import { SplitItem } from "./split-item";
import { ROW_DRAG, Rows, SessionRowItem } from "./row";
import { SectionHead, SectionLabel, type Space, UnpinAll, useFold } from "./space";
import { SpaceContextMenu } from "./space-menu";
import type { Spaces } from "./spaces";
import type { SessionRow } from "./words";
import { chatsOf, type Split } from "../../../shared/splits";

/*
 * One slide of the sidebar's track, a space's: New chat; its live folders (Pull requests and those
 * kept); Pinned, its pinned chats, whole projects and folders; its splits of two or more chats, each with its chats, which
 * show nowhere else in the list; then the rest of its chats as its view has them: the Projects view under its Projects header, its folders,
 * Chats and each project a group; the Inbox view its folders, then by what needs you, works and is quiet (Recents).
 * Snoozed comes last, at the foot while the list is short. Each header folds
 * what's under it, per space.
 */

export type Pinned = SharedPinned<SessionRow, Project>;
/** A split, and its chats the space lists, as they stand in it. */
export type SplitEntry = { split: Split; rows: SessionRow[] };
export type Lay = SharedLay<SessionRow, Project> & { splits: SplitEntry[] };

/** A slide's sorted parts and its keyboard order, top to bottom as drawn (shared/sidebar.ts): a kept live folder's chats first, then the pinned, then the splits', as they're drawn. A split with one chat listed is no group: it stays in its usual place. */
export const lay = (each: Space, active: string | null, more: string[], seen: Spaces): Lay => {
  const splits = seen.splits.flatMap((split) => {
    const rows = split.space === each.id ? chatsOf(split).flatMap((id) => each.rows.find((row) => row.id === id) ?? []) : [];
    return rows.length > 1 ? [{ split, rows }] : [];
  });
  const side = new Set(splits.flatMap(({ rows }) => rows));
  const laid = layOut(side.size > 0 ? { ...each, rows: each.rows.filter((row) => !side.has(row)) } : each, active, more, seen);
  const live = new Set(visible(laid.folders.filter((entry) => entry.folder.live), active));
  const top = new Set([...live, ...laid.pinned.flatMap((item) => ("row" in item ? [item.row] : "group" in item ? item.group.shown : visible([item.folder], active)))]);
  return { ...laid, splits, order: live.size + side.size > 0 ? [...top, ...side, ...laid.order.filter((row) => !top.has(row))] : laid.order };
};

export const Slide = memo(function Slide({
  each,
  laid,
  here,
  only,
  active,
  loading,
  projectOf,
  offline,
  picks,
  keycaps,
  onOpen,
  onClick,
  onRename,
  zone,
  onNewSpace,
}: {
  each: Space;
  laid: Lay;
  /** The slide showing, whose lists take drops. */
  here: boolean;
  only: boolean;
  active: string | null;
  loading: boolean;
  projectOf: ReadonlyMap<string, Project>;
  offline: boolean;
  picks: ReadonlySet<string>;
  keycaps: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  onClick: (event: MouseEvent, row: SessionRow) => void;
  onRename: (row: SessionRow) => void;
  zone: DropZone;
  onNewSpace: () => void;
}) {
  const { pinned, sections, folders, groups, snoozed, splits } = laid;
  const drop: DropZone = (...args) => (here ? zone(...args) : {});
  const row = (item: SessionRow, badged: boolean, indent = 0) => (
    <SessionRowItem
      key={item.id}
      row={item}
      indent={indent}
      project={item.project === null ? undefined : projectOf.get(item.project)}
      active={item.id === active}
      badged={badged}
      offline={offline}
      onOpen={onOpen}
      picked={picks.has(item.id)}
      onClick={onClick}
      onRename={onRename}
      keycap={keycaps.get(item.id)}
    />
  );
  const level = { space: each.id, active, row, drop };
  const projectsView = each.space?.view === "projects";
  const [projectsFolded, foldProjects] = useFold(`projects:${each.id}`);
  const [recentsFolded, foldRecents] = useFold(`recents:${each.id}`);
  const [snoozedFolded, foldSnoozed] = useFold(`snoozed:${each.id}`);
  const restFolded = projectsView && projectsFolded;
  const plain = folders.filter((entry) => !entry.folder.live);
  return (
    <SpaceContextMenu
      space={each.space}
      only={only}
      onNewSpace={onNewSpace}
      render={<div data-space-id={each.id} data-space-active={here || undefined} inert={!here} className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4" />}
    >
      <div data-space-list className="scroll-edge-fade edge-fade-sidebar hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <Loading />
        ) : (
          <>
            <NewChatRow space={each.id} />
            <ScheduledFolder space={each.id} />
            <SessionPullsFolder space={each.id} here={here} />
            <FolderLists name="folders:live" entries={folders.filter((entry) => entry.folder.live)} level={level} />
            <PinnedPart here={here} pinned={pinned} {...level} />
            {splits.length > 0 && (
              <ul className="flex shrink-0 flex-col">
                {splits.map((entry) => (
                  <SplitItem key={entry.split.id} entry={entry} active={active} row={row} drop={drop} />
                ))}
              </ul>
            )}
            {projectsView && (
              <>
                <SectionHead tall label="Projects" open={!projectsFolded} onFold={foldProjects} end={<AddProject space={each.id} />} />
                {!projectsFolded && !each.projects?.length && (
                  <NavRow className="shrink-0 text-faint-foreground hover:text-foreground" onClick={() => openAddProject("", each.id)}>
                    <FolderPlus />
                    Add project
                  </NavRow>
                )}
              </>
            )}
            {!restFolded && <FolderLists name="folders" entries={plain} level={level} />}
            <Groups groups={restFolded ? [] : groups} {...level} under={(project) => <AddStrip project={project} />}>
              {sections.map(([title, items]) => items.length > 0 && (
                <section key={title}>
                  {title === SECTIONS.quiet ? <SectionHead label={title} open={!recentsFolded} count={items.length} onFold={foldRecents} /> : <SectionLabel>{title}</SectionLabel>}
                  {!(title === SECTIONS.quiet && recentsFolded) && (
                    <ul {...drop(title, items, false)} className="sidebar-drop flex flex-col gap-px">
                      <Rows>{items.map((item) => row(item, true))}</Rows>
                    </ul>
                  )}
                </section>
              ))}
            </Groups>
            {/* Last, at the foot while the list is short, else after the list's drop room. */}
            {snoozed.length > 0 && (
              <section className="mt-auto shrink-0">
                <SectionHead label="Snoozed" open={!snoozedFolded} count={snoozed.length} onFold={foldSnoozed} />
                {!snoozedFolded && <ul className="flex flex-col gap-px">{snoozed.map((item) => row(item, true))}</ul>}
              </section>
            )}
          </>
        )}
      </div>
    </SpaceContextMenu>
  );
});

/** Folders at a space's top. */
const FolderLists = ({ name, entries, level }: { name: string; entries: FolderEntry[]; level: Omit<LevelProps, "project" | "zone"> }) =>
  entries.length > 0 && (
    <ul {...level.drop(name, [], false, () => true, { parent: null, entries, space: level.space })} className="sidebar-drop flex shrink-0 flex-col gap-px">
      {entries.map((entry) => (
        <FolderItem key={entry.folder.id} entry={entry} depth={0} {...level} />
      ))}
    </ul>
  );

/** Whether a chat, project or folder is held now, which the pinned take. */
function useHolding(here: boolean) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!here) return void setOn(false);
    // A frame after it starts: the list changing under it as it starts would end it.
    const start = (event: DragEvent) => event.dataTransfer?.types.some((type) => type === ROW_DRAG || type === PROJECT_DRAG || type === FOLDER_DRAG) && setTimeout(() => setOn(true));
    addEventListener("dragstart", start);
    return () => removeEventListener("dragstart", start);
  }, [here]);
  useDragEnd(on, () => setOn(false));
  return on;
}

/**
 * Pinned: its header, then its pinned chats, whole projects and folders. With nothing in it the header hides, and shows with a row's room to drop in only while something's held.
 */
function PinnedPart({ here, pinned, ...level }: Omit<LevelProps, "project" | "zone"> & { here: boolean; pinned: Pinned[] }) {
  const { space, row, drop } = level;
  const [folded, fold] = useFold(`pinned:${space}`);
  const holding = useHolding(here);
  const count = pinned.length;
  const open = !folded || count === 0;
  return (
    <>
      {(count > 0 || holding) && <SectionHead label="Pinned" open={open} count={count} onFold={fold} menu={<UnpinAll pinned={pinned} />} />}
      <div className={cx("flex shrink-0 flex-col gap-px", !open && "hidden")}>
        {/* With none pinned, a thin place between its neighbours to drop the first; a row's room while something's held. */}
        <ul
          {...drop("pin", [], true, () => true, undefined, pinned)}
          className={cx("sidebar-drop flex shrink-0 flex-col gap-px", count === 0 && (holding ? "min-h-nav-row rounded-row border border-dashed border-border" : "-my-1 min-h-2"))}
        >
          {/* A pinned project keeps a gap from a chat or folder after it; two projects share one. */}
          {pinned.map((item, at) =>
            "row" in item ? (
              row(item.row, true)
            ) : "group" in item ? (
              <LaidGroup key={item.id} laid={item.group} className={cx("not-first:mt-2", !("group" in (pinned[at + 1] ?? item)) && "mb-2")} {...level} />
            ) : (
              <FolderItem key={item.id} entry={item.folder} depth={0} {...level} />
            ),
          )}
        </ul>
      </div>
    </>
  );
}

/** The Projects header's +, pointed at: Add project, to this space. */
function AddProject({ space }: { space: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<RowAction thread aria-label="Add project" onClick={() => openAddProject("", space)} />}>
        <Plus />
      </TooltipTrigger>
      <TooltipContent side="right">Add project</TooltipContent>
    </Tooltip>
  );
}

/** Rows to come, until the first list arrives. */
function Loading() {
  return (
    <div role="status" aria-label="Loading chats" aria-busy className="flex flex-col gap-1 px-2 pt-2">
      {[0, 1, 2].map((each) => (
        <Skeleton key={each} className="h-6" />
      ))}
    </div>
  );
}
