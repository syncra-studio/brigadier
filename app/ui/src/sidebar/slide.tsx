import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { ChevronDown } from "../icons";
import { store } from "../onboarding/api";
import { Skeleton } from "../components/skeleton";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { needsYou } from "../../../shared/rows";
import { byLastSend, byPin, type DropZone } from "./drop";
import { FolderItem, type FolderEntry, nest, pluck, visible } from "./folders";
import { ScheduledFolder, SessionPullsFolder } from "./live";
import { Groups, type Laid, LaidGroup, layGroup, NewChatRow } from "./groups";
import { ClearLine, SectionLabel, type Space } from "./space";
import { ALL } from "./here";
import { SpaceContextMenu, SpacesHint } from "./space-menu";
import { newSpace, type Spaces } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

/*
 * One slide of the sidebar's track: the Inbox, the pinned (its spaces' pinned live folders too) and New chat, every space's
 * Scheduled and Pull requests, then every chat by what needs you, each badged with
 * its space; or one of the
 * user's spaces, the Groups layout (the pinned over the Clear line: chats, whole projects and folders; New chat with Add project at its end; its
 * folders; Chats while it has any outside them, each project a group), or while it holds nothing, New chat alone.
 */

/** One of a space's pinned, by its pin's order (`key`, high first). */
export type Pinned = { id: string; key: number } & ({ row: SessionRow } | { group: Laid } | { folder: FolderEntry });
export type Lay = { pinned: Pinned[]; sections: [string, SessionRow[]][]; folders: FolderEntry[]; groups: Laid[]; order: SessionRow[]; snoozed: SessionRow[] };

/** The Inbox's Snoozed open, in this window; folded till opened. */
export const snoozedOpen = store(false);

/** A folder of a space's slide: one tied to a project out of the sidebar stays out with it. */
const ownedBy = (slide: Space, folder: Folder) => Boolean(slide.space) && folder.space === slide.id && (!folder.project || Boolean(slide.projects?.some((project) => project.id === folder.project)));

/**
 * A slide's sorted parts and its keyboard order, top to bottom as drawn; the Inbox's Snoozed in it while `open`, and
 * the pinned live folders of the other `slides`, whose chats it doesn't list again. In
 * a space a waiting run is marked by the Scheduled folder, not listed, unless pinned or put in a folder.
 */
export function lay(each: Space, active: string | null, more: string[], seen: Spaces, slides: Space[], open = false): Lay {
  const sorted = each.rows.toSorted(byLastSend);
  const chats = sorted.filter((row) => row.pinned).toSorted(byPin);
  if (!each.space) {
    const live = slides.flatMap((slide) =>
      seen.folders.filter((folder) => folder.live && folder.pinned && ownedBy(slide, folder)).map((folder): FolderEntry => {
        const rows = slide.rows.filter((row) => !row.pinned && seen.within(row) === folder.id).toSorted(byLastSend);
        return { folder, entries: rows.map((row) => ({ row })), rows };
      }),
    );
    const pinned: Pinned[] = [...chats.map((row) => ({ id: row.id, key: row.pinned!, row })), ...live.map((folder) => ({ id: folder.folder.id, key: folder.folder.pinned!, folder }))].sort((a, b) => b.key - a.key);
    const first = pinned.flatMap((item) => ("row" in item ? [item.row] : "folder" in item ? visible([item.folder], active) : []));
    // A snoozed chat waits in Snoozed, the soonest back first; a pinned one stays pinned.
    const rest = sorted.filter((row) => !row.snoozed && !first.some((each) => each.id === row.id));
    const snoozed = sorted.filter((row) => !row.pinned && row.snoozed).toSorted((a, b) => a.snoozed! - b.snoozed!);
    const needs = rest.filter(needsYou);
    const working = rest.filter((row) => row.mark === "working");
    const quiet = rest.filter((row) => !needsYou(row) && row.mark !== "working");
    const sections: [string, SessionRow[]][] = [
      ["Needs you", needs],
      ["Working", working],
      ["Quiet", quiet],
    ];
    return { sections, snoozed, pinned, folders: [], groups: [], order: [...first, ...needs, ...working, ...quiet, ...(open ? snoozed : [])] };
  }
  const rest = sorted.filter((row) => !row.pinned && (!row.schedule || seen.within(row)));
  // Every folder stands at the space's top, a pinned one, however deep, among the pinned; the groups have the chats in
  // none.
  const own = seen.folders.filter((folder) => ownedBy(each, folder));
  const pinnedFolders: FolderEntry[] = [];
  const top = pluck(nest(rest, own, seen.within), pinnedFolders);
  const folders = top.flatMap((entry) => (entry.row ? [] : [entry]));
  const outside = top.flatMap((entry) => (entry.row ? [entry.row] : []));
  const group = (key: string, project: Project | null, open: boolean) => layGroup(key, project, outside.filter((row) => row.project === (project?.id ?? null)), open, active, more);
  const loose = group(`chats:${each.id}`, null, !each.space.folded);
  const projects = (each.projects ?? []).map((project) => group(project.id, project, !seen.folded(project)));
  const groups = [...(loose.rows.length > 0 ? [loose] : []), ...projects.filter((laid) => !laid.project!.pinned)];
  const pinned: Pinned[] = [
    ...chats.map((row) => ({ id: row.id, key: row.pinned!, row })),
    ...projects.filter((laid) => laid.project!.pinned).map((laid) => ({ id: laid.key, key: laid.project!.pinned!, group: laid })),
    ...pinnedFolders.map((folder) => ({ id: folder.folder.id, key: folder.folder.pinned!, folder })),
  ].sort((a, b) => b.key - a.key);
  const first = pinned.flatMap((item) => ("row" in item ? [item.row] : "group" in item ? item.group.shown : visible([item.folder], active)));
  return { sections: [], snoozed: [], pinned, folders, groups, order: [...first, ...visible(folders, active), ...groups.flatMap((laid) => laid.shown)] };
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
  const snoozeOpen = snoozedOpen.use();
  const space = each.space;
  const drop: DropZone = (...args) => (here ? zone(...args) : {});
  const only = slides.length === 2;
  const onNewSpace = () => newSpace(slides.flatMap((slide) => (slide.space ? [slide.space] : [])));
  return (
    <SpaceContextMenu
      space={space ?? each.inbox}
      only={only}
      onNewSpace={onNewSpace}
      render={<div data-space-id={each.id} data-space-active={here || undefined} inert={!here} className="flex h-full w-full shrink-0 flex-col gap-1.5 px-4" />}
    >
      <div data-space-list className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <Loading />
        ) : !space ? (
          <>
            {/* Pinned chats and live folders sit under the header here too, each with its space's badge. */}
            {pinned.length > 0 && (
              <ul {...drop("pin", [], true, undefined, undefined, pinned)} className="sidebar-drop flex flex-col gap-px">
                {pinned.map((item) =>
                  "row" in item ? (
                    row(item.row, true)
                  ) : (
                    "folder" in item && <FolderItem key={item.id} entry={item.folder} depth={0} space={item.folder.folder.space} from={slides.find((slide) => slide.id === item.folder.folder.space)?.space} active={active} row={row} drop={drop} />
                  ),
                )}
              </ul>
            )}
            <NewChatRow />
            {each.rows.length === 0 && <p role="status" className="px-2 pt-1.5 text-2xs text-faint-foreground">Every chat from all your spaces shows up here. The ones that need you come first.</p>}
            <ScheduledFolder space={ALL} active={active} row={row} />
            <SessionPullsFolder space={ALL} here={here} />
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
                <button type="button" data-nav-row aria-expanded={snoozeOpen} onClick={() => snoozedOpen.set(!snoozeOpen)} className="flex w-full rounded-row focus-visible:focus-ring">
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
          </>
        ) : (
          <>
            <SpacesHint only={only} name={space.name} />
            {/* A space holding nothing has no line to clear: New chat alone. */}
            {(each.rows.length > 0 || folders.length > 0 || groups.length > 0 || pinned.length > 0) && (
              <>
                <ul {...drop("pin", [], true, () => true, undefined, pinned)} className={cx("sidebar-drop flex shrink-0 flex-col gap-px", pinned.length === 0 && "min-h-2")}>
                  {/* A pinned project keeps a gap from a chat or folder after it; two projects share one. */}
                  {pinned.map((item, at) =>
                    "row" in item ? (
                      row(item.row, true)
                    ) : "group" in item ? (
                      <LaidGroup key={item.id} laid={item.group} className={cx("not-first:mt-2", !("group" in (pinned[at + 1] ?? item)) && "mb-2")} space={space.id} active={active} row={row} drop={drop} />
                    ) : (
                      <FolderItem key={item.id} entry={item.folder} depth={0} space={space.id} active={active} row={row} drop={drop} />
                    ),
                  )}
                </ul>
                <ClearLine rows={each.rows} />
              </>
            )}
            <NewChatRow space={space.id} />
            <ScheduledFolder space={space.id} active={active} row={row} />
            <SessionPullsFolder space={space.id} here={here} />
            {folders.length > 0 && (
              <ul {...drop("folders", [], false, () => true, { parent: null, entries: folders, space: space.id })} className="sidebar-drop flex shrink-0 flex-col gap-px pb-2">
                {folders.map((entry) => (
                  <FolderItem key={entry.folder.id} entry={entry} depth={0} space={space.id} active={active} row={row} drop={drop} />
                ))}
              </ul>
            )}
            <Groups groups={groups} space={space.id} active={active} row={row} drop={drop} under={(project) => <AddStrip project={project} />} />
          </>
        )}
      </div>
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
