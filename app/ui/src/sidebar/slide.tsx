import { type DragEvent as ReactDragEvent, type ReactNode, useEffect, useState } from "react";

import { cx } from "../components/cx";
import { NavRow } from "../components/nav";
import { RowAction } from "../components/row-action";
import { Skeleton } from "../components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { FolderPlus, Plus } from "../icons";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { lay as layOut, type Lay as SharedLay, type Pinned as SharedPinned, SECTIONS, spaceSlides, visible } from "../../../shared/sidebar";
import { ALL_SPACES } from "../../../shared/spaces";
import { type DropZone, FOLDER_DRAG, heldProject, PROJECT_DRAG, useDragEnd, useDropZones } from "./drop";
import { type FolderEntry, FolderItem, type LevelProps } from "./folders";
import { autoShown, ScheduledFolder, SessionPullsFolder } from "./live";
import { Chevron, Groups, LaidGroup, NewChatRow } from "./groups";
import { heldLabel } from "./held";
import { ROW_DRAG } from "./row";
import { nameOf, SectionHead, SectionLabel, type Space, UnpinAll, useFold } from "./space";
import { SpaceContextMenu, SpacesHint } from "./space-menu";
import { SpaceMark } from "./space-mark";
import { type Spaces, useSpaces } from "./spaces";
import type { SessionRow } from "./words";

/*
 * One slide of the sidebar's track, a space's: New chat; Pinned, its live folders (Scheduled, Pull requests and those
 * kept) then its pinned chats, whole projects and folders; then the rest of its chats as its view has them: the Projects
 * view under its Projects header, its folders, Chats and each project a group; the Inbox view its folders, then by what
 * needs you, works and is quiet (Recents). Snoozed comes last, at the foot while the list is short. Each header folds
 * what's under it, per space. All spaces has the same, its Projects view under each space's own header (Part).
 */

export type Pinned = SharedPinned<SessionRow, Project>;
/** `parts`: All spaces' Projects view, each space as its own lays it out. */
export type Lay = SharedLay<SessionRow, Project> & { parts?: PartLaid[] };
type PartLaid = { each: Space; laid: Lay };

/** A slide's sorted parts and its keyboard order, top to bottom as drawn (shared/sidebar.ts): a kept live folder's chats first, as Pinned draws them. */
export const lay = (each: Space, active: string | null, more: string[], seen: Spaces): Lay => {
  const laid = each.id === ALL_SPACES ? layAll(each, active, more, seen) : layOut(each, active, more, seen);
  const live = new Set(visible(laid.folders.filter((entry) => entry.folder.live), active));
  return live.size > 0 ? { ...laid, order: [...live, ...laid.order.filter((row) => !live.has(row))] } : laid;
};

/** All spaces': its folders space by space, as its projects are in the Projects view, and the keyboard's order to match. */
function layAll(each: Space, active: string | null, more: string[], seen: Spaces): Lay {
  const laid = layOut(each, active, more, seen);
  const { sections, groups, snoozed } = laid;
  const folders = seen.list.flatMap((space) => laid.folders.filter((entry) => entry.folder.space === space.id));
  const parts =
    each.space?.view === "projects"
      ? spaceSlides(seen.list.map((space) => ({ ...space, view: "projects" as const })), each.rows, each.projects ?? [], seen).map((part) => ({ each: part, laid: layOut(part, active, more, seen) }))
      : undefined;
  const drawn = (of: Lay) => [...visible(of.folders, active), ...of.sections.flatMap(([, rows]) => rows), ...of.groups.flatMap((group) => group.shown)];
  const below = new Set([...drawn(laid), ...snoozed]);
  const order = [...laid.order.filter((row) => !below.has(row)), ...(parts ? parts.flatMap((part) => drawn(part.laid)) : drawn({ ...laid, folders })), ...snoozed];
  return { sections, groups, snoozed, folders, pinned: laid.pinned, order, ...(parts && { parts }) };
}

/** Folders by the space they're in, one list each: a space's own is one, All spaces' one per space. */
const bySpace = (entries: FolderEntry[]) => [...Map.groupBy(entries, (entry) => entry.folder.space)];

const folderList = (entries: FolderEntry[], level: Omit<LevelProps, "project" | "zone">) => entries.map((entry) => <FolderItem key={entry.folder.id} entry={entry} depth={0} {...level} />);

export function Slide({ each, laid, here, slides, active, loading, row, zone, onNewSpace, onProject }: {
  each: Space;
  laid: Lay;
  /** The slide showing, whose lists take drops. */
  here: boolean;
  slides: Space[];
  active: string | null;
  loading: boolean;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode;
  zone: DropZone;
  onNewSpace: () => void;
  /** A project let go on a space's part of All spaces. */
  onProject: (project: string, to: string) => void;
}) {
  const { pinned, sections, folders, groups, snoozed, parts } = laid;
  const drop: DropZone = (...args) => (here ? zone(...args) : {});
  const only = slides.filter((slide) => slide.id !== ALL_SPACES).length === 1;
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
            <SpacesHint only={only && each.id !== ALL_SPACES} name={nameOf(each)} />
            <PinnedPart here={here} pinned={pinned} live={folders.filter((entry) => entry.folder.live)} {...level} />
            {projectsView && !parts && (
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
            {parts?.map((part) => <Part key={part.each.id} {...part} here={here} active={active} row={row} onProject={onProject} />)}
            {!parts && !restFolded && <FolderLists name="folders" entries={plain} level={level} />}
            <Groups groups={restFolded || parts ? [] : groups} {...level} under={(project) => <AddStrip project={project} />}>
              {sections.map(([title, items]) => items.length > 0 && (
                <section key={title}>
                  {title === SECTIONS.quiet ? <SectionHead label="Recents" open={!recentsFolded} count={items.length} onFold={foldRecents} /> : <SectionLabel>{title}</SectionLabel>}
                  {!(title === SECTIONS.quiet && recentsFolded) && (
                    <ul {...drop(title, items, false)} className="sidebar-drop flex flex-col gap-px">
                      {items.map((item) => row(item, true))}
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
}

/** Folders at a space's top, each space's a list of its own: only its own move in it. */
const FolderLists = ({ name, entries, level }: { name: string; entries: FolderEntry[]; level: Omit<LevelProps, "project" | "zone"> }) =>
  bySpace(entries).map(([space, own]) => (
    <ul key={space} {...level.drop(`${name}:${space}`, [], false, () => true, { parent: null, entries: own, space })} className="sidebar-drop flex shrink-0 flex-col gap-px">
      {folderList(own, { ...level, space })}
    </ul>
  ));

/** One space in All spaces' Projects view: its folders, Chats and projects under its quiet name, which folds them; a project let go on it moves there. */
function Part({ each, laid, here, active, row, onProject }: PartLaid & { here: boolean; active: string | null; row: LevelProps["row"]; onProject: (project: string, to: string) => void }) {
  const [folded, fold] = useFold(`all:${each.id}`);
  const [over, setOver] = useState(false);
  // Its own, so what's held lights and lands in this space's lists alone.
  const zone = useDropZones(each.rows);
  const level = { space: each.id, active, row, drop: ((...args) => (here ? zone(...args) : {})) as DropZone };
  const plain = laid.folders.filter((entry) => !entry.folder.live);
  const leave = () => (setOver(false), heldLabel.set(null));
  return (
    <section
      className={cx("shrink-0 rounded-row transition-colors duration-150 *:[div.sidebar-drop]:pb-3", over && "bg-fill-subtle")}
      onDragOver={(event: ReactDragEvent) => {
        if (!event.dataTransfer.types.includes(PROJECT_DRAG) || !heldProject.id || heldProject.space === each.id) return;
        event.preventDefault();
        heldLabel.set(`Move ${heldProject.name} to ${nameOf(each)}`);
        if (!over) window.brigadier?.haptic("generic");
        setOver(true);
      }}
      onDragLeave={(event) => over && !event.currentTarget.contains(event.relatedTarget as Node) && leave()}
      onDrop={(event) => {
        if (!over) return;
        leave();
        const id = event.dataTransfer.getData(PROJECT_DRAG);
        if (id) onProject(id, each.id);
      }}
    >
      <div className="group/row flex h-8.5 items-end">
        <button type="button" aria-expanded={!folded} onClick={fold} className="flex h-5.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-row px-2 text-xs font-medium text-faint-foreground focus-visible:focus-ring">
          <SpaceMark space={each.space!} size="size-3.5 text-badge" />
          <span className="truncate">{nameOf(each)}</span>
          <Chevron open={!folded} />
        </button>
      </div>
      {!folded && laid.groups.length === 0 && plain.length === 0 && !each.projects?.length && <p className="px-2 py-1 text-xs text-quiet-foreground">No projects yet</p>}
      {!folded && <FolderLists name="folders" entries={plain} level={level} />}
      {!folded && <Groups groups={laid.groups} {...level} under={(project) => <AddStrip project={project} />} />}
    </section>
  );
}

/** Whether a chat, project or folder is held now, which the pinned take. */
function useHolding() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    // A frame after it starts: the list changing under it as it starts would end it.
    const start = (event: DragEvent) => event.dataTransfer?.types.some((type) => type === ROW_DRAG || type === PROJECT_DRAG || type === FOLDER_DRAG) && setTimeout(() => setOn(true));
    addEventListener("dragstart", start);
    return () => removeEventListener("dragstart", start);
  }, []);
  useDragEnd(on, () => setOn(false));
  return on;
}

/**
 * Pinned: its header, then its live folders (Scheduled, Pull requests, those kept), then its pinned chats, whole projects
 * and folders. With nothing in it the header hides, and shows with a row's room to drop in only while something's held.
 */
function PinnedPart({ here, pinned, live, ...level }: Omit<LevelProps, "project" | "zone"> & { here: boolean; pinned: Pinned[]; live: FolderEntry[] }) {
  const { space, active, row, drop } = level;
  const [folded, fold] = useFold(`pinned:${space}`);
  const auto = autoShown.use().filter((key) => key.slice(key.indexOf(":") + 1) === space).length;
  const holding = useHolding();
  const count = pinned.length + live.length + auto;
  const open = !folded || count === 0;
  // On All spaces each is drawn as in the space it's in.
  const { ofProject } = useSpaces();
  return (
    <>
      {(count > 0 || holding) && <SectionHead label="Pinned" open={open} count={count} onFold={fold} menu={<UnpinAll pinned={pinned} />} />}
      <div className={cx("flex shrink-0 flex-col gap-px", !open && "hidden")}>
        <ScheduledFolder space={space} active={active} row={row} />
        {space !== ALL_SPACES && <SessionPullsFolder space={space} here={here} />}
        <FolderLists name="folders:live" entries={live} level={level} />
        {/* With none pinned, a thin place between its neighbours to drop the first; with nothing here, a row's room while something's held. */}
        <ul
          {...drop("pin", [], true, () => true, undefined, pinned)}
          className={cx("sidebar-drop flex shrink-0 flex-col gap-px", pinned.length === 0 && (count === 0 && holding ? "min-h-nav-row rounded-row border border-dashed border-border" : "-my-1 min-h-2"))}
        >
          {/* A pinned project keeps a gap from a chat or folder after it; two projects share one. */}
          {pinned.map((item, at) =>
            "row" in item ? (
              row(item.row, true)
            ) : "group" in item ? (
              <LaidGroup key={item.id} laid={item.group} className={cx("not-first:mt-2", !("group" in (pinned[at + 1] ?? item)) && "mb-2")} {...level} space={ofProject(item.group.project!)} />
            ) : (
              <FolderItem key={item.id} entry={item.folder} depth={0} {...level} space={item.folder.folder.space} />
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
