import { type ReactElement, type ReactNode, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { ArrowRight, ChatCompose, Folder, FolderPlus, Pencil, Plus, Trash, X } from "../icons";
import { SimpleSmile } from "../icons/note";
import { newSession } from "../home/start";
import { store } from "../onboarding/api";
import { IconPicker } from "../projects/icon-picker";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { NewFolderItem } from "./folders";
import { setSpaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { ProjectBadge } from "./row";
import { SectionLabel } from "./space";
import { deleteSpace, editSpace, keepDraft, newFolder, newSpace, putProject, useSpaces } from "./spaces";
import type { Space } from "../../../shared/spaces";

/*
 * A space's menu (rename, icon and colour, delete with its one-line ask), a project's Move to space, a new space's empty
 * list, and the one line after the update saying + makes a space.
 */

/** The space whose icon picker shows, from its menu's Change icon and colour. */
export const iconing = store<string | null>(null);
/** The space whose Delete asks. */
const deleting = store<string | null>(null);

const SpaceBadge = ({ space }: { space: Space }) => <ProjectBadge name={space.name} icon={space.icon} colour={space.colour} />;

/** A space's "…": add a project, its name, its icon and colour, then Delete unless it's the only one. */
export function SpaceMenuItems({ space, only, onRename }: { space: Space; only: boolean; onRename: () => void }) {
  return (
    <>
      <DropdownMenuItem onClick={() => openAddProject("", space.id)}>
        <FolderPlus />
        Add a project…
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onRename}>
        <Pencil />
        Rename space
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => iconing.set(space.id)}>
        <SimpleSmile />
        Change icon and colour
      </DropdownMenuItem>
      {!only && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => deleting.set(space.id)}>
            <Trash />
            Delete space…
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

/**
 * Right-clicked anywhere in a space a row's own menu doesn't take (its header, the gaps, New chat, Add project): a new
 * chat, folder or project there, its "⋯" items, then New space. The Inbox's: New space only.
 */
export function SpaceContextMenu({ space, only, onRename, onNewSpace, render, children }: {
  space?: Space;
  only: boolean;
  onRename: () => void;
  onNewSpace: () => void;
  render: ReactElement;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {space && (
          <>
            <DropdownMenuItem onClick={() => newSession(null)}>
              <ChatCompose />
              New chat
            </DropdownMenuItem>
            <NewFolderItem onClick={() => void newFolder({ space: space.id, project: null, parent: null, place: Date.now() }, [])} />
            <LiveFolderItems space={space.id} />
            <SpaceMenuItems space={space} only={only} onRename={onRename} />
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onClick={onNewSpace}>
          <Plus />
          New space
        </DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The icon picker over the space's badge, open, as its menu asked. */
export function SpaceIconAsk({ space }: { space: Space }) {
  return (
    <div className="absolute inset-y-0 start-0 flex items-center">
      <IconPicker
        defaultOpen
        images={false}
        id=""
        name={space.name}
        icon={space.icon}
        colour={space.colour}
        resetLabel="Use initials"
        onChange={(icon) => void editSpace(space.id, icon.startsWith("tag:") ? { colour: Number(icon.slice(4)) } : { icon: icon || null })}
        onOpenChange={(open) => !open && iconing.set(null)}
      />
    </div>
  );
}

/** Delete's ask, mounted once: where the space's projects and chats go, in one line. */
export function DeleteSpaceAsk({ counts }: { counts: (id: string) => { projects: number; chats: number } }) {
  const id = deleting.use();
  const { list } = useSpaces();
  const at = list.findIndex((each) => each.id === id);
  const space = list[at];
  const to = list[at === 0 ? 1 : at - 1];
  const { projects, chats } = id ? counts(id) : { projects: 0, chats: 0 };
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  return (
    <ConfirmDialog
      open={Boolean(space && to)}
      onOpenChange={(open) => !open && deleting.set(null)}
      title={space && to ? `Delete ${space.name}?` : null}
      description={projects + chats === 0 ? "It holds nothing." : `Its ${[projects && plural(projects, "project"), chats && plural(chats, "chat")].filter(Boolean).join(" and ")} move to ${to?.name}.`}
      confirm="Delete space"
      destructive
      onConfirm={() => {
        deleting.set(null);
        if (!space) return;
        if (to) setSpaceHere(to.id);
        deleteSpace(space.id, list);
      }}
    />
  );
}

/** A project's Move to another space: the user's other spaces, then a new one holding it. */
export function MoveToSpaceItems({ project }: { project: Project }) {
  const spaces = useSpaces();
  const here = spaces.ofProject(project);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ArrowRight />
        Move to another space
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {spaces.list
          .filter((each) => each.id !== here)
          .map((each) => (
            <DropdownMenuItem key={each.id} onClick={() => void putProject(project, each.id)}>
              <SpaceBadge space={each} />
              {each.name}
            </DropdownMenuItem>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            const made = newSpace(spaces.list);
            void keepDraft().then((kept) => kept && putProject(project, made.id));
          }}
        >
          <Plus />
          New space
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A new space's list while it holds nothing: Add a project, with the projects in other spaces to move in, then a folder. */
export function EmptyNewSpace({ space, projects }: { space: string; projects: Project[] }) {
  const spaces = useSpaces();
  const nameOf = (id: string) => spaces.list.find((each) => each.id === id)?.name ?? "";
  const others = projects.filter((each) => !each.out_of_sidebar && spaces.ofProject(each) !== space);
  return (
    <div className="flex flex-col gap-px">
      <SectionLabel>Add a project</SectionLabel>
      {others.map((project) => (
        <NavRow key={project.id} onClick={() => void keepDraft().then((kept) => kept && putProject(project, space))}>
          <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
          <span className="shrink-0 text-2xs text-faint-foreground">from {nameOf(spaces.ofProject(project))}</span>
        </NavRow>
      ))}
      <NavRow className="text-muted-foreground" onClick={() => openAddProject()}>
        <Folder />
        Choose a folder…
      </NavRow>
      <p role="status" className="px-2 pt-1.5 text-2xs text-faint-foreground">Or just start a chat on the right: it stays here, no project needed.</p>
    </div>
  );
}

const HINT = "sidebar.spacesHint";

/** After the update, while there's one space: one line saying + makes a space, until dismissed. */
export function SpacesHint({ only, name }: { only: boolean; name: string }) {
  const [gone, setGone] = useState(() => localStorage.getItem(HINT) !== null);
  if (gone || !only) return null;
  return (
    <div role="status" className="flex shrink-0 items-start gap-1 ps-2 pe-0.5 pt-0.5 pb-1.5">
      <p className="min-w-0 flex-1 pt-0.5 text-2xs text-faint-foreground">All your projects are here, in {name}. Press + at the bottom to make a space and split them up.</p>
      <TooltipIconButton
        tooltip="Dismiss"
        size="icon-xs"
        className="text-faint-foreground"
        onClick={() => {
          localStorage.setItem(HINT, "1");
          setGone(true);
        }}
      >
        <X />
      </TooltipIconButton>
    </div>
  );
}
