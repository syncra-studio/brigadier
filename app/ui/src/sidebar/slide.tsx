import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { ChevronDown } from "../icons";
import { store } from "../onboarding/api";
import { Skeleton } from "../components/skeleton";
import { newChat, newSession } from "../home/start";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { needsYou } from "../../../shared/rows";
import { byLastSend, byPin, type DropZone } from "./drop";
import { type Entry, FolderItem, type FolderEntry, nest, pluck, visible } from "./folders";
import { Groups, type Laid, LaidGroup, layGroup, QuietRow } from "./groups";
import { ClearLine, EmptySpace, SectionLabel, type Space, SpaceHeader } from "./space";
import { EmptyNewSpace, iconing, SpaceContextMenu, SpaceIconAsk, SpaceMenuItems, SpacesHint } from "./space-menu";
import { draftSpace, editSpace, keepDraft, namingSpace, newSpace, type Spaces } from "./spaces";
import type { SessionRow } from "./words";

/*
 * One slide of the sidebar's track: the Inbox, every chat by what needs you, each badged with its space; or one of the
 * user's spaces, the Groups layout (New chat, the pinned over the Clear line: chats, whole projects and folders; Chats while it has any, each project a
 * group, Add project while it has no project), or while it holds nothing, New chat, Add project and the projects to move in.
 */

/** One of a space's pinned, by its pin's order (`key`, high first). */
export type Pinned = { id: string; key: number } & ({ row: SessionRow } | { group: Laid } | { folder: FolderEntry });
export type Lay = { pinned: Pinned[]; sections: [string, SessionRow[]][]; groups: Laid[]; order: SessionRow[]; snoozed: SessionRow[] };

/** The Inbox's Snoozed open, in this window; folded till opened. */
export const snoozedOpen = store(false);

/** A slide's sorted parts and its keyboard order, top to bottom as drawn; the Inbox's Snoozed in it while `open`. */
export function lay(each: Space, active: string | null, more: string[], seen: Spaces, open = false): Lay {
  const sorted = each.rows.toSorted(byLastSend);
  const chats = sorted.filter((row) => row.pinned).toSorted(byPin);
  if (!each.space) {
    // A snoozed chat waits in Snoozed, the soonest back first; a pinned one stays pinned.
    const rest = sorted.filter((row) => !row.pinned && !row.snoozed);
    const snoozed = sorted.filter((row) => !row.pinned && row.snoozed).toSorted((a, b) => a.snoozed! - b.snoozed!);
    const needs = rest.filter(needsYou);
    const working = rest.filter((row) => row.mark === "working");
    const quiet = rest.filter((row) => !needsYou(row) && row.mark !== "working");
    const sections: [string, SessionRow[]][] = [
      ["Needs you", needs],
      ["Working", working],
      ["Quiet", quiet],
    ];
    return { sections, snoozed, pinned: chats.map((row) => ({ id: row.id, key: row.pinned!, row })), groups: [], order: [...chats, ...needs, ...working, ...quiet, ...(open ? snoozed : [])] };
  }
  const rest = sorted.filter((row) => !row.pinned);
  // A pinned folder leaves its list, however deep, its chats with it.
  const folders: FolderEntry[] = [];
  const nested = (project: string | null) => pluck(nest(rest.filter((row) => row.project === project), seen.folders, seen.within, each.id, project), folders);
  const away = () => new Set(folders.flatMap((folder) => folder.rows));
  const group = (key: string, project: Project | null, entries: Entry[], open: boolean) => {
    const gone = away();
    return layGroup(key, project, rest.filter((row) => row.project === (project?.id ?? null) && !gone.has(row)), entries, open, active, more);
  };
  const loose = nested(null);
  const projects = (each.projects ?? []).map((project) => group(project.id, project, nested(project.id), !seen.folded(project)));
  const groups = [...(loose.length > 0 ? [group(`chats:${each.id}`, null, loose, !each.space?.folded)] : []), ...projects.filter((laid) => !laid.project!.pinned)];
  const pinned: Pinned[] = [
    ...chats.map((row) => ({ id: row.id, key: row.pinned!, row })),
    ...projects.filter((laid) => laid.project!.pinned).map((laid) => ({ id: laid.key, key: laid.project!.pinned!, group: laid })),
    ...folders.map((folder) => ({ id: folder.folder.id, key: folder.folder.pinned!, folder })),
  ].sort((a, b) => b.key - a.key);
  const top = pinned.flatMap((item) => ("row" in item ? [item.row] : "group" in item ? item.group.shown : visible([item.folder], active)));
  return { sections: [], snoozed: [], pinned, groups, order: [...top, ...groups.flatMap((laid) => laid.shown)] };
}

export function Slide({ each, laid, here, slides, active, loading, projects, naming, onSpace, row, zone }: {
  each: Space;
  laid: Lay;
  /** The slide showing, whose lists take drops. */
  here: boolean;
  slides: Space[];
  active: string | null;
  loading: boolean;
  /** Every project, for a new space's offer of those in other spaces. */
  projects: Project[];
  naming: boolean;
  onSpace: (id: string) => void;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode;
  zone: DropZone;
}) {
  const { pinned, sections, groups, snoozed } = laid;
  const snoozeOpen = snoozedOpen.use();
  const space = each.space;
  const drop: DropZone = (...args) => (here ? zone(...args) : {});
  const only = slides.length === 2;
  const icon = iconing.use();
  const onName = (name: string | null) => {
    namingSpace.set(null);
    const draft = draftSpace.get();
    if (!space || name === null || (name === space.name && draft?.id !== space.id)) return;
    if (draft?.id === space.id) {
      draftSpace.set({ ...draft, name });
      void keepDraft();
    } else void editSpace(space.id, { name });
  };
  const onNewSpace = () => newSpace(slides.flatMap((slide) => (slide.space ? [slide.space] : [])));
  const onRename = () => space && namingSpace.set(space.id);
  return (
    <SpaceContextMenu
      space={space}
      only={only}
      onRename={onRename}
      onNewSpace={onNewSpace}
      render={<div data-space-id={each.id} data-space-active={here || undefined} inert={!here} className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4" />}
    >
      <div className="relative">
        <SpaceHeader
          spaces={slides}
          current={each}
          active={active}
          onSpace={onSpace}
          onNewSpace={onNewSpace}
          naming={naming}
          onName={onName}
          menu={space && <SpaceMenuItems space={space} only={only} onRename={onRename} />}
        />
        {space && icon === space.id && <SpaceIconAsk space={space} />}
      </div>
      <div data-space-list className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <Loading />
        ) : !space ? (
          each.rows.length === 0 ? (
            <EmptySpace />
          ) : (
            <>
              {/* Pinned chats sit under the header here too, each with its space's badge. */}
              {pinned.length > 0 && (
                <ul {...drop("pin", [], true, undefined, undefined, pinned)} className="sidebar-drop flex flex-col gap-px">
                  {pinned.map((item) => "row" in item && row(item.row, true))}
                </ul>
              )}
              {sections.map(([title, items]) => items.length > 0 && (
                <section key={title}>
                  <SectionLabel>{title}</SectionLabel>
                  <ul {...drop(title, items, false)} className="sidebar-drop flex flex-col gap-px">
                    {items.map((item) => row(item, true))}
                  </ul>
                </section>
              ))}
              {snoozed.length > 0 && (
                <section>
                  <button type="button" aria-expanded={snoozeOpen} onClick={() => snoozedOpen.set(!snoozeOpen)} className="flex w-full">
                    <SectionLabel>
                      <span className="flex items-center gap-1">
                        Snoozed
                        <span className="font-normal tracking-normal">{snoozed.length}</span>
                        <ChevronDown className={cx("size-3 transition-transform", !snoozeOpen && "-rotate-90")} />
                      </span>
                    </SectionLabel>
                  </button>
                  {snoozeOpen && <ul className="flex flex-col gap-px">{snoozed.map((item) => row(item, true))}</ul>}
                </section>
              )}
              <QuietRow onClick={newChat}>New chat</QuietRow>
            </>
          )
        ) : (
          <>
            <SpacesHint only={only} name={space.name} />
            {each.rows.length === 0 && groups.length === 0 && pinned.length === 0 ? (
              <>
                <QuietRow onClick={() => newSession(null)}>New chat</QuietRow>
                <QuietRow onClick={() => openAddProject()}>Add project</QuietRow>
                <EmptyNewSpace space={space.id} projects={projects} />
              </>
            ) : (
              <>
                <QuietRow onClick={() => newSession(null)}>New chat</QuietRow>
                <ul {...drop("pin", [], true, () => true, undefined, pinned)} className={cx("sidebar-drop flex shrink-0 flex-col gap-px", pinned.length === 0 && "min-h-2")}>
                  {/* A pinned project keeps a gap from a chat or folder after it; two projects share one. */}
                  {pinned.map((item, at) =>
                    "row" in item ? (
                      row(item.row, true)
                    ) : "group" in item ? (
                      <LaidGroup key={item.id} laid={item.group} className={cx("not-first:mt-2", !("group" in (pinned[at + 1] ?? item)) && "mb-2")} space={space.id} active={active} row={row} drop={drop} />
                    ) : (
                      <FolderItem key={item.id} entry={item.folder} depth={0} space={space.id} project={item.folder.folder.project} active={active} row={row} drop={drop} zone={`f:${item.id}`} />
                    ),
                  )}
                </ul>
                <ClearLine rows={each.rows} />
                <Groups groups={groups} add={!each.projects?.length} space={space.id} active={active} row={row} drop={drop} under={(project) => <AddStrip project={project} />} />
                {/* Room below to right-click for the space's menu. */}
                <div aria-hidden className="min-h-8 flex-1" />
              </>
            )}
          </>
        )}
      </div>
    </SpaceContextMenu>
  );
}

/** Rows to come, until the first list arrives. */
function Loading() {
  return (
    <div role="status" aria-label="Loading sessions" className="flex flex-col gap-1 px-2 pt-2">
      {[0, 1, 2].map((each) => (
        <Skeleton key={each} className="h-6" />
      ))}
    </div>
  );
}
