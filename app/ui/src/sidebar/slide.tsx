import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { Skeleton } from "../components/skeleton";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { lay as layOut, type Lay as SharedLay, type Pinned as SharedPinned } from "../../../shared/sidebar";
import type { DropZone } from "./drop";
import { FolderItem } from "./folders";
import { ScheduledFolder, SessionPullsFolder } from "./live";
import { Groups, LaidGroup, NewChatRow } from "./groups";
import { nameOf, PinsLine, SectionLabel, type Space } from "./space";
import { SpaceContextMenu, SpacesHint } from "./space-menu";
import { newSpace, type Spaces } from "./spaces";
import type { SessionRow } from "./words";

/*
 * One slide of the sidebar's track, a space's: New chat, its pinned (chats, whole projects and folders) over the Pins
 * line, its Scheduled, Pull requests and folders, then the rest of its chats as its view has them: the Inbox view by what
 * needs you, works and is quiet, or the Projects view with Chats and each project a group. Snoozed stands at the foot.
 */

export type Pinned = SharedPinned<SessionRow, Project>;
export type Lay = SharedLay<SessionRow, Project>;

/** A slide's sorted parts and its keyboard order, top to bottom as drawn (shared/sidebar.ts). */
export const lay = (each: Space, active: string | null, more: string[], seen: Spaces): Lay => layOut(each, active, more, seen);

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
