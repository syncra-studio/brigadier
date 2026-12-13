import type { DragEvent, ReactNode } from "react";

import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { newSession } from "../home/start";
import { ChevronDown, DotsHorizontal, Plus } from "../icons";
import { store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { ProjectMenuItems } from "./project-row";
import { HIDE_ON_HOVER, ProjectBadge, SidebarMark } from "./row";
import { foldProject } from "./spaces";
import type { SessionRow } from "./words";

/*
 * Inside a space (the Groups layout): New chat, the favourites over the Clear line, the loose chats, then each project
 * as a group (badge, name, count, + and its menu; N more where some are left out; closed, only the open chat and what's
 * hidden rolled into one mark), then Add project.
 */

/** What a dragged project carries: its id, let go on a space's foot icon to move there. */
export const PROJECT_DRAG = "application/x-brigadier-project";
/** The project being dragged, which a drag's own data won't tell until it drops. */
export const heldProject = { id: "", name: "", space: "" };
/** How many of a group's chats show before "N more". */
const FIRST = 5;
/** The groups whose "N more" was opened, in this window. */
export const expanded = store<string[]>([]);

export type Laid = { project: Project; rows: SessionRow[]; shown: SessionRow[]; more: number; open: boolean };

/** A group's rows showing: open, the first five (and the open chat) unless "N more" was pressed; closed, the open chat only. */
export function layGroup(project: Project, rows: SessionRow[], open: boolean, active: string | null, more: string[]): Laid {
  if (!open) return { project, rows, open, shown: rows.filter((each) => each.id === active), more: 0 };
  const shown = more.includes(project.id) ? rows : rows.filter((each, at) => at < FIRST || each.id === active);
  return { project, rows, open, shown, more: rows.length - shown.length };
}

/** What's hidden in a closed group, rolled into one mark: what waits on you first, else a spinner. */
function Rolled({ rows, active }: { rows: SessionRow[]; active: string | null }) {
  const hidden = rows.filter((each) => each.id !== active);
  const top = ["needs", "amber", "working", "unread"].map((mark) => hidden.find((each) => each.mark === mark)).find(Boolean);
  return top ? <SidebarMark mark={top.mark} label={`${hidden.length} hidden`} row={top} /> : null;
}

/** Pointed at, a group's chevron: down open, right closed. */
export function Chevron({ open }: { open: boolean }) {
  return <ChevronDown className={cx("size-icon-xs! text-faint-foreground opacity-0 transition-all group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 motion-reduce:transition-none", !open && "-rotate-90")} />;
}

/** A quiet row a list starts or ends with: New chat, Add project. */
export function QuietRow({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <NavRow className="shrink-0 text-faint-foreground hover:text-foreground" onClick={onClick}>
      <Plus />
      {children}
    </NavRow>
  );
}

/** A project's group: its header (a click closes or opens it; dragged, it goes to another space's icon), its chats. */
export function Group({ laid, space, active, drop, under, children }: { laid: Laid; space: string; active: string | null; drop?: object; under?: ReactNode; children: ReactNode }) {
  const { project, rows, open, more } = laid;
  return (
    <section className="flex flex-col gap-px" data-group-id={project.id}>
      <div className="group/row relative">
        <NavRow
          aria-expanded={open}
          draggable
          onDragStart={(event: DragEvent) => {
            event.dataTransfer.setData(PROJECT_DRAG, project.id);
            Object.assign(heldProject, { id: project.id, name: project.name, space });
          }}
          onClick={() => void foldProject(project, open)}
          className="group-hover/row:pe-15 group-has-data-popup-open/row:pe-15 group-has-focus-visible/row:pe-15"
        >
          <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />
          <span className="min-w-0 truncate text-xs font-semibold">{project.name}</span>
          <Chevron open={open} />
          <span className="flex-1" />
          <span className={cx("me-0.5 flex shrink-0 items-center gap-1", HIDE_ON_HOVER)}>
            <span className="text-2xs text-faint-foreground">{rows.length || ""}</span>
            {!open && <Rolled rows={rows} active={active} />}
          </span>
        </NavRow>
        <RowActionsSlot thread className="end-1">
          <Tooltip>
            <TooltipTrigger render={<RowAction thread aria-label={`New chat in ${project.name}`} onClick={() => newSession(project.id)} />}>
              <Plus />
            </TooltipTrigger>
            <TooltipContent side="bottom">New chat in {project.name}</TooltipContent>
          </Tooltip>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${project.name} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <ProjectMenuItems project={project} chats={rows} />
            </DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </div>
      {under}
      {laid.shown.length > 0 && (
        <ul {...drop} className="sidebar-drop flex flex-col gap-px">
          {children}
        </ul>
      )}
      {more > 0 && (
        <NavRow className="text-xs text-faint-foreground hover:text-foreground" onClick={() => expanded.set([...expanded.get(), project.id])}>
          {more} more
        </NavRow>
      )}
    </section>
  );
}

/** The space's projects as groups, each with what's `under` its header (a new one's add), then Add project. */
export function Groups({ groups, space, active, dropOf, row, under }: {
  groups: Laid[];
  space: string;
  active: string | null;
  dropOf: (laid: Laid) => object | undefined;
  row: (each: SessionRow) => ReactNode;
  under: (project: Project) => ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 pb-2">
      {groups.map((laid) => (
        <Group key={laid.project.id} laid={laid} space={space} active={active} drop={dropOf(laid)} under={under(laid.project)}>
          {laid.shown.map((each) => row(each))}
        </Group>
      ))}
      <QuietRow onClick={() => openAddProject()}>Add project</QuietRow>
    </div>
  );
}
