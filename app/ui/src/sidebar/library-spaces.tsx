import { type DragEvent, type ReactNode, useState } from "react";

import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { DotsHorizontal } from "../icons";
import { Move } from "../icons/move";
import type { Project } from "../projects/projects";
import { CardButton } from "./card-button";
import { heldProject, PROJECT_DRAG } from "./drop";
import { heldLabel } from "./held";
import { held, ProjectBadge, ROW_DRAG, SessionRowItem } from "./row";
import { nameOf, type Space, useSpaceDrag } from "./space";
import { SpaceMenuItems } from "./space-menu";
import { SpaceMark, spaceTint } from "./space-mark";
import { putChat, putProject } from "./spaces";
import type { SessionRow } from "./words";

/*
 * Spaces, every one side by side, each a card in its colour: its projects, opened to their chats, then the chats in none.
 * A card's name goes to its space; a project, or a chat in none, dragged onto another card moves there. A card itself
 * moves by the handle at its foot, the others sliding to make room (tile-drag.ts).
 */
export function SpacesPane({ spaces, current, active, offline, onOpen, onRename, onSpace, onClose }: {
  spaces: Space[];
  /** The space showing. */
  current: string;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  onClose: () => void;
}) {
  const { nav, zone, shown, own } = useSpaceDrag(spaces);
  // The card what's held would move to.
  const [onto, setOnto] = useState<string | null>(null);
  const leave = () => {
    setOnto(null);
    heldLabel.set(null);
  };
  const homeOf = (id: string) => spaces.find((each) => each.rows.some((row) => row.id === id));
  const over = (space: Space) => (event: DragEvent) => {
    const { types } = event.dataTransfer;
    const project = types.includes(PROJECT_DRAG) && heldProject.id ? heldProject : null;
    const from = project ? spaces.find((each) => each.id === project.space) : types.includes(ROW_DRAG) ? homeOf(held.id) : undefined;
    if (!from || from.id === space.id) return;
    const moves = project !== null || !from.rows.find((row) => row.id === held.id)?.project;
    if (moves) event.preventDefault();
    heldLabel.set(moves ? `Move ${project ? `${project.name} ` : ""}to ${nameOf(space)}` : "It goes with its project");
    if (moves && onto !== space.id) {
      window.brigadier?.haptic("generic");
      setOnto(space.id);
    }
  };
  const dropped = (space: Space) => (event: DragEvent) => {
    leave();
    const id = event.dataTransfer.getData(PROJECT_DRAG);
    const project = spaces.flatMap((each) => each.projects ?? []).find((each) => each.id === id);
    if (project) return void putProject(project, space.id);
    const chat = event.dataTransfer.getData(ROW_DRAG);
    const row = homeOf(chat)?.rows.find((each) => each.id === chat);
    if (row && !row.project) void putChat(row, space.id);
  };
  const rowOf = (row: SessionRow, project?: Project) => (
    <SessionRowItem
      key={row.id}
      row={row}
      project={project}
      active={row.id === active}
      indent={project ? 1 : 0}
      offline={offline}
      onOpen={(id) => (onOpen(id), onClose())}
      onRename={onRename}
    />
  );
  return (
    <div ref={nav} {...zone} className="app-no-drag scroll-edge-fade-x hide-scrollbar flex min-h-0 flex-1 gap-2.5 overflow-x-auto px-3 py-2.5">
      {shown.map((each) => {
        const loose = each.rows.filter((row) => !row.project);
        const go = () => (onSpace(each.id), onClose());
        // Its handle, not its slot, starts the card's drag, so its projects and chats still drag as their own.
        const { draggable, onDragStart, onDragEnd, ...slot } = own(each);
        return (
          <div key={each.id} {...slot} className="flex w-62 shrink-0 data-lifted:*:invisible">
            <section
              aria-label={nameOf(each)}
              data-tint={spaceTint(each.space!)}
              data-intensity={each.space!.intensity ?? undefined}
              data-drop={onto === each.id || undefined}
              className="library-space flex h-full w-full flex-col p-2"
              onDragOver={over(each)}
              onDragLeave={(event) => event.currentTarget.contains(event.relatedTarget as Node | null) || leave()}
              onDrop={dropped(each)}
            >
              <header className="flex h-9.5 shrink-0 items-center gap-1 pe-1">
                <button
                  type="button"
                  aria-current={each.id === current || undefined}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.25 rounded-control px-2 text-start text-sm font-semibold hover:bg-fill focus-visible:focus-ring"
                  onClick={go}
                >
                  <SpaceMark space={each.space!} size="size-5.5 text-badge" />
                  <span className="min-w-0 truncate">{nameOf(each)}</span>
                  {each.id === current && <span className="shrink-0 text-2xs font-medium text-faint-foreground">Showing</span>}
                </button>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<CardButton tip="More" />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    <SpaceMenuItems space={each.space!} only={spaces.length === 1} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </header>
              <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-px overflow-y-auto pt-0.5">
                {each.projects?.map((project) => (
                  <ProjectRow key={project.id} project={project} space={each.id} rows={each.rows.filter((row) => row.project === project.id)} draw={rowOf} />
                ))}
                {loose.length > 0 && <ul className={cx("flex flex-col gap-px", Boolean(each.projects?.length) && "pt-2")}>{loose.map((row) => rowOf(row))}</ul>}
                {!each.projects?.length && !loose.length && <p className="px-2.5 py-1.5 text-xs text-faint-foreground">Nothing here yet.</p>}
              </div>
              {draggable && (
                <footer className="flex shrink-0 pt-1">
                  <CardButton tip="Drag to move" className="cursor-grab! active:cursor-grabbing!" draggable onDragStart={onDragStart} onDragEnd={onDragEnd}>
                    <Move />
                  </CardButton>
                </footer>
              )}
            </section>
          </div>
        );
      })}
    </div>
  );
}

/** A project on its space's card: dragged to another, or opened to its chats. */
function ProjectRow({ project, space, rows, draw }: { project: Project; space: string; rows: SessionRow[]; draw: (row: SessionRow, project: Project) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-px">
      <NavRow
        aria-expanded={open}
        draggable
        onDragStart={(event: DragEvent) => {
          event.dataTransfer.setData(PROJECT_DRAG, project.id);
          Object.assign(heldProject, { id: project.id, name: project.name, space, pinned: Boolean(project.pinned) });
        }}
        onClick={() => setOpen(!open)}
      >
        <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        <span className="shrink-0 text-2xs text-faint-foreground">{rows.length || ""}</span>
      </NavRow>
      {open && rows.length > 0 && <ul className="flex flex-col gap-px">{rows.map((row) => draw(row, project))}</ul>}
    </div>
  );
}
