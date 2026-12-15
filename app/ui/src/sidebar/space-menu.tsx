import { type ReactElement, type ReactNode, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { useSidebar } from "../components/sidebar";
import { ArrowLeft, ArrowRight, ChatCompose, FolderPlus, Plus, SettingsSlider, Trash, X } from "../icons";
import { newSession } from "../home/start";
import { store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { NewFolderItem } from "./folders";
import { ALL, setSpaceHere, spaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { SpaceMark } from "./space-mark";
import { deleteSpace, editedSpace, newFolder, newSpace, putProject, spaceStep, useSpaces } from "./spaces";
import type { Space } from "../../../shared/spaces";

/*
 * A space's menu (add a project, its settings, delete with its one-line ask), a project's Move to space,
 * and the one line after the update saying + makes a space.
 */

/** The space whose Delete asks. */
const deleting = store<string | null>(null);

/** A space's own actions, in the pill's menu, its right-click and its icon's at the foot (its settings show it first): add a project, its settings, a move one place left or right, then Delete unless it's the only one. The Inbox's: its settings alone. */
export function SpaceMenuItems({ space, only }: { space: Space; only: boolean }) {
  const { list } = useSpaces();
  const left = spaceStep(list, space.id, -1);
  const right = spaceStep(list, space.id, 1);
  const settings = (
    <DropdownMenuItem onClick={() => (setSpaceHere(space.id), editedSpace.set(space))}>
      <SettingsSlider />
      Space settings…
    </DropdownMenuItem>
  );
  if (space.id === ALL) return settings;
  return (
    <>
      <DropdownMenuItem onClick={() => openAddProject("", space.id)}>
        <FolderPlus />
        Add a project…
      </DropdownMenuItem>
      {settings}
      {left && (
        <DropdownMenuItem onClick={left}>
          <ArrowLeft />
          Move left
        </DropdownMenuItem>
      )}
      {right && (
        <DropdownMenuItem onClick={right}>
          <ArrowRight />
          Move right
        </DropdownMenuItem>
      )}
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
 * Right-clicked anywhere in a space a row's own menu doesn't take (the pill, the gaps, New chat): a new
 * chat, folder or project there, its own actions, then New space. The Inbox's: its settings, then New space.
 */
export function SpaceContextMenu({ space, only, onNewSpace, render, children }: {
  space?: Space;
  only: boolean;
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
            {space.id !== ALL && (
              <>
                <DropdownMenuItem onClick={() => newSession(null)}>
                  <ChatCompose />
                  New chat
                </DropdownMenuItem>
                <NewFolderItem onClick={() => void newFolder({ space: space.id, project: null, parent: null, place: Date.now() }, [])} />
                <LiveFolderItems space={space.id} />
              </>
            )}
            <SpaceMenuItems space={space} only={only} />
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
        if (to && spaceHere() === space.id) setSpaceHere(to.id);
        deleteSpace(space.id, list);
      }}
    />
  );
}

/** A project's Move to another space: the user's other spaces, then a new one holding it. */
export function MoveToSpaceItems({ project }: { project: Project }) {
  const spaces = useSpaces();
  const { setLibrary } = useSidebar();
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
              <SpaceMark space={each} />
              {each.name}
            </DropdownMenuItem>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            setLibrary(false);
            newSpace(spaces.list, [project.id]);
          }}
        >
          <Plus />
          New space
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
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
