import { type DragEvent, useEffect, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Plus } from "../icons";
import { Tray, TrayFilled } from "../icons/sidebar";
import { Stack } from "../icons/tab";
import { keysOf } from "../shortcuts";
import { FootButton, openLibrary } from "./library";
import { held, ProjectBadge, ROW_DRAG } from "./row";
import { INBOX, type Space, SpaceBadge } from "./space";
import { useUpdatesWaiting } from "./updates";
import { attentionOf } from "../../../shared/rows";

/*
 * The sidebar's foot (oRRjI, erUtr, aE7YA): the Library, every space's icon (plus the New project
 * page's dashed + ring while open), and the + button opening New project directly.
 */

/** The Library: it comes in over the sidebar (RH2Xw); ⇧⌘L does the same. */
function LibraryButton() {
  const sidebar = useSidebar();
  const updates = useUpdatesWaiting();
  return (
    <FootButton tip={updates ? "Library · Updates available" : "Library"} shortcut={keysOf("library")[0]} className="relative" onClick={() => openLibrary(sidebar)}>
      <Stack />
      {/* An update waits at the Library's foot: the spaces' blue dot. */}
      {updates && <span aria-hidden className="sidebar-space-dot" />}
    </FootButton>
  );
}

/** What a dragged project icon carries: its id, let go beside another to go there. */
const SPACE_DRAG = "application/x-brigadier-project";

/**
 * Each space's icon, the one showing lit and the rest dimmed; a blue dot where something waits on you (erUtr). The Inbox
 * comes first, a tray counting what waits where a project shows its dot. A project's drags to
 * its place among them; a chat let go on one joins it, and a session in a repository is refused with its tip saying why.
 * While the New project page is open, its dashed + ring joins the end of the row.
 */
function SpaceIcons({
  spaces,
  current,
  active,
  newActive,
  newTint,
  onSpace,
  onNewProject,
  onOrder,
  onJoin,
}: {
  spaces: Space[];
  current: string;
  active: string | null;
  newActive: boolean;
  newTint: number;
  onSpace: (id: string) => void;
  onNewProject: () => void;
  onOrder: (ids: string[]) => void;
  onJoin: (session: string, project: string) => void;
}) {
  const [drop, setDrop] = useState<{ id: string; as: "join" | "before" | "after" | "refused" } | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [current, newActive]);
  const ids = spaces.flatMap((each) => (each.project ? [each.id] : []));
  const over = (id: string) => (event: DragEvent<HTMLElement>) => {
    const types = event.dataTransfer.types;
    let as: "join" | "before" | "after" | "refused";
    if (types.includes(SPACE_DRAG)) {
      const box = event.currentTarget.getBoundingClientRect();
      as = event.clientX < box.left + box.width / 2 ? "before" : "after";
    } else if (types.includes(ROW_DRAG)) as = held.chat ? "join" : "refused";
    else return;
    if (as !== "refused") event.preventDefault();
    if (drop?.id !== id || drop.as !== as) {
      if (as !== "refused") window.brigadier?.haptic("generic");
      setDrop({ id, as });
    }
  };
  const dropped = (id: string) => (event: DragEvent) => {
    setDrop(null);
    const moved = event.dataTransfer.getData(SPACE_DRAG);
    if (moved && moved !== id) {
      const rest = ids.filter((each) => each !== moved);
      const at = rest.indexOf(id) + (drop?.as === "after" ? 1 : 0);
      onOrder(rest.toSpliced(at, 0, moved));
    }
    const session = event.dataTransfer.getData(ROW_DRAG);
    if (session && held.chat) onJoin(session, id);
  };
  return (
    <div ref={strip} className="hide-scrollbar scroll-edge-fade-x flex h-7.5 min-w-0 items-center gap-0.75 overflow-x-auto motion-safe:scroll-smooth">
      {spaces.map((each) => {
        const project = each.project && each.id;
        const pressed = !newActive && each.id === current;
        const refused = drop?.id === each.id && drop.as === "refused";
        const waiting = pressed ? 0 : each.rows.filter((row) => attentionOf([row], active)).length;
        return (
          // The one left closes after the next opens: it clears only its own tip.
          <Tooltip key={each.id} open={tip === each.id || refused} onOpenChange={(open) => setTip((was) => (open ? each.id : was === each.id ? null : was))}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={each.project?.name ?? INBOX}
                  aria-pressed={pressed}
                  data-drop={(!refused && drop?.id === each.id && drop.as) || undefined}
                  data-space-icon={each.id}
                  className="sidebar-space-icon"
                  onClick={() => onSpace(each.id)}
                  {...(project && {
                    draggable: true,
                    onDragStart: (event: DragEvent) => event.dataTransfer.setData(SPACE_DRAG, project),
                    onDragOver: over(project),
                    onDragLeave: () => setDrop(null),
                    onDrop: dropped(project),
                  })}
                />
              }
            >
              {each.project ? <SpaceBadge space={each} size="size-4.25 text-badge" /> : pressed ? <TrayFilled className="size-4.25" /> : <Tray className="size-4.25" />}
              {waiting > 0 && (each.project ? <span aria-hidden className="sidebar-space-dot" /> : <span className="sidebar-space-count">{waiting > 9 ? "9+" : waiting}</span>)}
            </TooltipTrigger>
            <TooltipContent side="top">{refused ? "It works in its own repository" : (each.project?.name ?? INBOX)}</TooltipContent>
          </Tooltip>
        );
      })}
      {newActive && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label="New project"
                aria-pressed
                className="sidebar-space-icon"
                onClick={onNewProject}
              />
            }
          >
            <ProjectBadge name="N" icon={`tag:${newTint}`} size="size-4.25 text-badge" />
          </TooltipTrigger>
          <TooltipContent side="top">New project</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

export function SidebarBottom({
  spaces,
  current,
  active,
  newActive,
  newTint,
  onSpace,
  onNewProject,
  onOrder,
  onJoin,
}: {
  spaces: Space[];
  current: string;
  active: string | null;
  newActive: boolean;
  newTint: number;
  onSpace: (id: string) => void;
  onNewProject: () => void;
  onOrder: (ids: string[]) => void;
  onJoin: (session: string, project: string) => void;
}) {
  return (
    // The Library and + out at the sidebar's edges, the spaces centred between them.
    <div className="-mx-2 flex h-7.5 shrink-0 items-center">
      <LibraryButton />
      <span className="min-w-2.5 flex-1" />
      <SpaceIcons
        spaces={spaces}
        current={current}
        active={active}
        newActive={newActive}
        newTint={newTint}
        onSpace={onSpace}
        onNewProject={onNewProject}
        onOrder={onOrder}
        onJoin={onJoin}
      />
      <span className="min-w-2.5 flex-1" />
      <FootButton
        tip="New project"
        data-hidden={newActive || undefined}
        tabIndex={newActive ? -1 : undefined}
        aria-hidden={newActive || undefined}
        className="sidebar-plus-btn"
        onClick={onNewProject}
      >
        <Plus />
      </FootButton>
    </div>
  );
}
