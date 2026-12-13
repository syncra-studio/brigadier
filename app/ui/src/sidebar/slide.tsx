import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { Skeleton } from "../components/skeleton";
import { newChat, newSession } from "../home/start";
import { AddStrip } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { needsYou } from "../../../shared/rows";
import { byLastSend, byPin, type DropZone } from "./drop";
import { type Entry, Level, nest, visible } from "./folders";
import { Groups, type Laid, layGroup, QuietRow } from "./groups";
import { ClearLine, EmptySpace, SectionLabel, type Space, SpaceHeader } from "./space";
import { EmptyNewSpace, iconing, SpaceContextMenu, SpaceIconAsk, SpaceMenuItems, SpacesHint } from "./space-menu";
import { draftSpace, editSpace, keepDraft, namingSpace, newSpace, type Spaces } from "./spaces";
import type { SessionRow } from "./words";

/*
 * One slide of the sidebar's track: the Inbox, every chat by what needs you, each badged with its space; or one of the
 * user's spaces, the Groups layout (New chat, favourites over the Clear line, the loose chats, each project a group,
 * Add project), or while it holds nothing, what to put in it.
 */

export type Lay = { favourites: SessionRow[]; sections: [string, SessionRow[]][]; loose: Entry[]; groups: Laid[]; order: SessionRow[] };

/** A slide's sorted parts and its keyboard order, top to bottom as drawn. */
export function lay(each: Space, active: string | null, more: string[], seen: Spaces): Lay {
  const sorted = each.rows.toSorted(byLastSend);
  const favourites = sorted.filter((row) => row.pinned).toSorted(byPin);
  const rest = sorted.filter((row) => !row.pinned);
  if (!each.space) {
    const needs = rest.filter(needsYou);
    const working = rest.filter((row) => row.mark === "working");
    const quiet = rest.filter((row) => !needsYou(row) && row.mark !== "working");
    const sections: [string, SessionRow[]][] = [
      ["Needs you", needs],
      ["Working", working],
      ["Quiet", quiet],
    ];
    return { sections, favourites, loose: [], groups: [], order: [...favourites, ...needs, ...working, ...quiet] };
  }
  const nested = (project: string | null) => nest(rest.filter((row) => row.project === project), seen.folders, seen.within, each.id, project);
  const loose = nested(null);
  const groups = (each.projects ?? []).map((project) => layGroup(project, rest.filter((row) => row.project === project.id), nested(project.id), !seen.folded(project), active, more));
  return { sections: [], favourites, loose, groups, order: [...favourites, ...visible(loose, active), ...groups.flatMap((group) => group.shown)] };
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
  row: (each: SessionRow, badged: boolean, indent?: boolean) => ReactNode;
  zone: DropZone;
}) {
  const { favourites, sections, loose, groups } = laid;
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
              {favourites.length > 0 && (
                <ul {...drop("pin", favourites, true)} className="sidebar-drop flex flex-col gap-px">
                  {favourites.map((item) => row(item, true))}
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
              <QuietRow onClick={newChat}>New chat</QuietRow>
            </>
          )
        ) : (
          <>
            <SpacesHint only={only} name={space.name} />
            {each.rows.length === 0 && groups.length === 0 && loose.length === 0 ? (
              <EmptyNewSpace space={space.id} projects={projects} />
            ) : (
              <>
                <QuietRow onClick={() => newSession(null)}>New chat</QuietRow>
                <ul {...drop("pin", favourites, true, () => true)} className={cx("sidebar-drop flex shrink-0 flex-col gap-px", favourites.length === 0 && "min-h-2")}>
                  {favourites.map((item) => row(item, true))}
                </ul>
                <ClearLine rows={each.rows} />
                <Level entries={loose} parent={null} depth={0} space={space.id} project={null} active={active} row={row} drop={drop} zone="loose" className="min-h-2 shrink-0 pb-2" />
                <Groups groups={groups} space={space.id} active={active} row={row} drop={drop} under={(project) => <AddStrip project={project} />} />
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
