import type { DragEvent, ReactNode } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { newSession } from "../home/start";
import { Chat, ChevronDown, DotsHorizontal, FolderPlus, Plus } from "../icons";
import { store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { pinProject } from "../projects/projects";
import { type DropZone, heldProject, PROJECT_DRAG } from "./drop";
import { ProjectMenuItems } from "./project-row";
import { type Entry, holds, Level, type LevelProps, Rolled, visible } from "./folders";
import { HIDE_ON_HOVER, PinAction, ProjectBadge, stepIn } from "./row";
import { editSpace, foldProject } from "./spaces";
import type { SessionRow } from "./words";

/*
 * Inside a space (the Groups layout): New chat, the pinned over the Clear line, then Chats (the loose chats and
 * their folders) and each project as a group (badge, name, count, + and a project's menu; N more where some are left
 * out; closed, only the open chat and what's hidden rolled into one mark), every group's rows a step in, then Add project.
 */

/** How many of a group's chats show before "N more". */
const FIRST = 5;
/** The groups whose "N more" was opened, in this window. */
export const expanded = store<string[]>([]);

/** A group: a project's, or (`project` null) the space's Chats; `key` its own, as "N more" and FLIP know it. */
export type Laid = { key: string; project: Project | null; rows: SessionRow[]; entries: Entry[]; shown: SessionRow[]; more: number; open: boolean };

/** A group's chats and folders showing: open, the first five (and what holds the open chat) unless "N more" was pressed; closed, the open chat only. */
export function layGroup(key: string, project: Project | null, rows: SessionRow[], entries: Entry[], open: boolean, active: string | null, more: string[]): Laid {
  if (!open) {
    const shown = rows.filter((each) => each.id === active);
    return { key, project, rows, open, entries: shown.map((row) => ({ row })), shown, more: 0 };
  }
  const kept = more.includes(key) ? entries : entries.filter((each, at) => at < FIRST || holds(each, active));
  return { key, project, rows, open, entries: kept, shown: visible(kept, active), more: entries.length - kept.length };
}

/** Pointed at, a group's chevron: down open, right closed. */
export function Chevron({ open }: { open: boolean }) {
  return <ChevronDown className={cx("size-icon-xs! text-faint-foreground opacity-0 transition-all group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 motion-reduce:transition-none", !open && "-rotate-90")} />;
}

/** A space's New chat, Add project a quiet folder-plus at its end: always there while the space has no project
 *  (`shown`), else while the row is pointed at or focused. */
export function NewChatRow({ space, shown }: { space: string; shown: boolean }) {
  return (
    <div className="group/row relative shrink-0">
      <NavRow className="pe-8 text-faint-foreground hover:text-foreground group-hover/row:text-foreground" onClick={() => newSession(null)}>
        <Plus />
        New chat
      </NavRow>
      <span className={cx("absolute end-1 top-1/2 flex -translate-y-1/2", !shown && "pointer-events-none opacity-0 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100")}>
        <Tooltip>
          <TooltipTrigger render={<RowAction thread aria-label="Add project" onClick={() => openAddProject("", space)} />}>
            <FolderPlus />
          </TooltipTrigger>
          <TooltipContent side="right">Add project</TooltipContent>
        </Tooltip>
      </span>
    </div>
  );
}

/** A quiet row a list ends with: the Inbox's New chat. */
export function QuietRow({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <NavRow className="shrink-0 text-faint-foreground hover:text-foreground" onClick={onClick}>
      <Plus />
      {children}
    </NavRow>
  );
}

/** A group: its header (a click closes or opens it; a project's dragged goes to another space's icon), its chats. */
export function Group({ laid, space, active, under, className, children }: { laid: Laid; space: string; active: string | null; under?: ReactNode; className?: string; children: ReactNode }) {
  const { key, project, rows, open, more } = laid;
  const name = project?.name ?? "Chats";
  const newChat = project ? `New chat in ${project.name}` : "New chat, no project";
  const menu = project && <ProjectMenuItems project={project} chats={rows} />;
  return (
    <section className={cx("flex flex-col gap-px", className)} data-group-id={key}>
      {/* Chats has no menu of its own: a right-click there is the space's. */}
      <ContextMenu disabled={!project}>
        <ContextMenuTrigger render={<div data-flip={`g:${key}`} className="group/row relative" />}>
          <NavRow
            aria-expanded={open}
            draggable={Boolean(project)}
            onDragStart={(event: DragEvent) => {
              if (!project) return;
              event.dataTransfer.setData(PROJECT_DRAG, project.id);
              Object.assign(heldProject, { id: project.id, name: project.name, space, pinned: Boolean(project.pinned) });
            }}
            onClick={() => void (project ? foldProject(project, open) : editSpace(space, { folded: open }))}
            className={cx(
              project?.pinned ? "group-hover/row:pe-22 group-has-data-popup-open/row:pe-22 group-has-focus-visible/row:pe-22" : project ? "group-hover/row:pe-15 group-has-data-popup-open/row:pe-15 group-has-focus-visible/row:pe-15" : "group-hover/row:pe-8 group-has-data-popup-open/row:pe-8 group-has-focus-visible/row:pe-8",
            )}
          >
            {project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat aria-hidden className="size-icon-md shrink-0" />}
            <span className="min-w-0 truncate text-xs font-semibold">{name}</span>
            <Chevron open={open} />
            <span className="flex-1" />
            <span className={cx("me-0.5 flex shrink-0 items-center gap-1", HIDE_ON_HOVER)}>
              <span className="text-2xs text-faint-foreground">{rows.length || ""}</span>
              {!open && <Rolled rows={rows} active={active} />}
            </span>
          </NavRow>
          <RowActionsSlot thread className="end-1">
            {project?.pinned && <PinAction pinned onClick={() => void pinProject(project, false)} />}
            <Tooltip>
              <TooltipTrigger render={<RowAction thread aria-label={newChat} onClick={() => newSession(project?.id ?? null)} />}>
                <Plus />
              </TooltipTrigger>
              <TooltipContent side="bottom">{newChat}</TooltipContent>
            </Tooltip>
            {project && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger render={<RowAction thread aria-label={`${project.name} actions`} />}>
                  <DotsHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
              </DropdownMenu>
            )}
          </RowActionsSlot>
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenu>
      {under}
      {laid.entries.length > 0 && children}
      {more > 0 && (
        <NavRow className="text-xs text-faint-foreground hover:text-foreground" {...stepIn(1)} onClick={() => expanded.set([...expanded.get(), key])}>
          {more} more
        </NavRow>
      )}
    </section>
  );
}

/** A group with its chats and folders, a step in: below the Clear line, or pinned. */
export function LaidGroup({ laid, under, className, ...level }: Omit<LevelProps, "project" | "zone"> & { laid: Laid; under?: ReactNode; className?: string }) {
  return (
    <Group laid={laid} space={level.space} active={level.active} under={under} className={className}>
      <Level entries={laid.entries} parent={null} depth={1} project={laid.project?.id ?? null} zone={laid.project ? `g:${laid.project.id}` : "loose"} {...level} />
    </Group>
  );
}

/** The space's groups, Chats first, each with what's `under` a project's header (a new one's add). A pinned project let go here is unpinned. */
export function Groups({ groups, under, ...level }: Omit<LevelProps, "project" | "zone"> & { groups: Laid[]; under: (project: Project) => ReactNode; drop: DropZone }) {
  return (
    <div {...level.drop("groups", [], false, (row) => Boolean(row.pinned))} className="sidebar-drop flex flex-col gap-2 pb-2">
      {groups.map((laid) => (
        <LaidGroup key={laid.key} laid={laid} under={laid.project && under(laid.project)} {...level} />
      ))}
    </div>
  );
}
