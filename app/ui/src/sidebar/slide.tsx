import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { Skeleton } from "../components/skeleton";
import { AddStrip } from "../projects/next-space";
import type { Project, Shown } from "../projects/projects";
import { needsYou } from "../../../shared/rows";
import { byLastSend, type DropZone } from "./drop";
import { FolderItem, type FolderEntry, nest, pluck, visible } from "./folders";
import { ScheduledFolder, SessionPullsFolder } from "./live";
import { Groups, type Laid, LaidGroup, layGroup, NewChatRow } from "./groups";
import { nameOf, PinsLine, SectionLabel, type Space } from "./space";
import { SpaceContextMenu, SpacesHint } from "./space-menu";
import { newSpace, type Spaces } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

/*
 * One slide of the sidebar's track, a space's: New chat, its pinned (chats, whole projects and folders) over the Pins
 * line, its Scheduled, Pull requests and folders, then the rest of its chats as its view has them: the Inbox view by what
 * needs you, works and is quiet, or the Projects view with Chats and each project a group. Snoozed stands at the foot.
 */

/** One of a space's pinned, by its pin's order (`key`, high first). */
export type Pinned = { id: string; key: number } & ({ row: SessionRow } | { group: Laid } | { folder: FolderEntry });
export type Lay = { pinned: Pinned[]; sections: [string, SessionRow[]][]; folders: FolderEntry[]; groups: Laid[]; order: SessionRow[]; snoozed: SessionRow[] };

/** A folder of a space's slide: one tied to a project out of the sidebar stays out with it. */
const ownedBy = (slide: Space, folder: Folder) => folder.space === slide.id && (!folder.project || Boolean(slide.projects?.some((project) => project.id === folder.project)));

/** A slide's sorted parts and its keyboard order, top to bottom as drawn. */
export function lay(each: Space, active: string | null, more: string[], seen: Spaces): Lay {
  const sorted = each.rows.toSorted(byLastSend);
  // In the Projects view a waiting run stays in the Scheduled folder, unless that's hidden or it's in a folder of its own.
  const inScheduled = (row: SessionRow) => each.space?.view === "projects" && row.schedule && !seen.within(row) && !each.space.hidden_live?.includes("runs");
  const unpinned = sorted.filter((row) => !row.pinned && !inScheduled(row));
  // A snoozed chat waits in Snoozed, the soonest back first; a pinned one stays pinned.
  const snoozed = unpinned.filter((row) => row.snoozed).toSorted((a, b) => a.snoozed! - b.snoozed!);
  const rest = unpinned.filter((row) => !row.snoozed);
  // Every folder stands at the space's top, a pinned one, however deep, among the pinned; what's below has the chats in
  // none.
  const own = seen.folders.filter((folder) => ownedBy(each, folder));
  const pinnedFolders: FolderEntry[] = [];
  const top = pluck(nest(rest, own, seen.within), pinnedFolders);
  const folders = top.flatMap((entry) => (entry.row ? [] : [entry]));
  const outside = top.flatMap((entry) => (entry.row ? [entry.row] : []));
  const group = (key: string, project: Project | null, open: boolean) => layGroup(key, project, outside.filter((row) => row.project === (project?.id ?? null)), open, active, more);
  const projects = (each.projects ?? []).map((project) => group(project.id, project, !seen.folded(project)));
  const pinned: Pinned[] = [
    ...sorted.filter((row) => row.pinned).map((row) => ({ id: row.id, key: row.pinned!, row })),
    ...projects.filter((laid) => laid.project!.pinned).map((laid) => ({ id: laid.key, key: laid.project!.pinned!, group: laid })),
    ...pinnedFolders.map((folder) => ({ id: folder.folder.id, key: folder.folder.pinned!, folder })),
  ].sort((a, b) => b.key - a.key);
  const first = pinned.flatMap((item) => ("row" in item ? [item.row] : "group" in item ? item.group.shown : visible([item.folder], active)));
  const loose = group(`chats:${each.id}`, null, !each.space?.folded);
  let groups = [...(loose.rows.length > 0 ? [loose] : []), ...projects.filter((laid) => !laid.project!.pinned)];
  let sections: [string, SessionRow[]][] = [];
  if (each.space?.view !== "projects") {
    // A project still being added shows what it's doing; the chats of the others go by where they stand.
    groups = groups.filter((laid) => (laid.project as Shown | null)?.pending);
    const listed = outside.filter((row) => !projects.some((laid) => laid.project!.pinned && laid.key === row.project));
    sections = [
      ["Needs you", listed.filter(needsYou)],
      ["Working", listed.filter((row) => row.mark === "working")],
      ["Quiet", listed.filter((row) => !needsYou(row) && row.mark !== "working")],
    ];
  }
  return { sections, snoozed, pinned, folders, groups, order: [...first, ...visible(folders, active), ...sections.flatMap(([, rows]) => rows), ...groups.flatMap((laid) => laid.shown), ...snoozed] };
}

export function Slide({ each, laid, here, slides, active, loading, row, zone }: {
  each: Space;
  laid: Lay;
  /** The slide showing, whose lists take drops. */
  here: boolean;
  slides: Space[];
  active: string | null;
  loading: boolean;
  row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode;
  zone: DropZone;
}) {
  const { pinned, sections, folders, groups, snoozed } = laid;
  const drop: DropZone = (...args) => (here ? zone(...args) : {});
  const only = slides.length === 1;
  const level = { space: each.id, active, row, drop };
  const onNewSpace = () => newSpace(slides.flatMap((slide) => (slide.space ? [slide.space] : [])));
  return (
    <SpaceContextMenu
      space={each.space}
      only={only}
      onNewSpace={onNewSpace}
      render={<div data-space-id={each.id} data-space-active={here || undefined} inert={!here} className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4" />}
    >
      <div data-space-list className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <Loading />
        ) : (
          <>
            <NewChatRow space={each.id} />
            <SpacesHint only={only} name={nameOf(each)} />
            {/* With none pinned, a thin place between its neighbours to drop the first. */}
            <ul {...drop("pin", [], true, () => true, undefined, pinned)} className={cx("sidebar-drop flex shrink-0 flex-col gap-px", pinned.length === 0 && "-my-1 min-h-2")}>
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
            {pinned.length > 0 && <PinsLine pinned={pinned} />}
            <ScheduledFolder space={each.id} active={active} row={row} />
            <SessionPullsFolder space={each.id} here={here} />
            {folders.length > 0 && (
              <ul {...drop("folders", [], false, () => true, { parent: null, entries: folders, space: each.id })} className="sidebar-drop flex shrink-0 flex-col gap-px">
                {folders.map((entry) => (
                  <FolderItem key={entry.folder.id} entry={entry} depth={0} {...level} />
                ))}
              </ul>
            )}
            <Groups groups={groups} {...level} under={(project) => <AddStrip project={project} />}>
              {sections.map(([title, items]) => items.length > 0 && (
                <section key={title}>
                  <SectionLabel>{title}</SectionLabel>
                  <ul {...drop(title, items, false)} className="sidebar-drop flex flex-col gap-px">
                    {items.map((item) => row(item, true))}
                  </ul>
                </section>
              ))}
            </Groups>
          </>
        )}
      </div>
      {snoozed.length > 0 && (
        <section className="hide-scrollbar max-h-1/3 shrink-0 overflow-y-auto">
          <SectionLabel>Snoozed</SectionLabel>
          <ul className="flex flex-col gap-px">{snoozed.map((item) => row(item, true))}</ul>
        </section>
      )}
    </SpaceContextMenu>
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
