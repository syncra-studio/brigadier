import { type ReactElement, type ReactNode, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { ArrowLeft, ArrowRight, ChatCompose, Check, FolderPlus, Plus, SettingsSlider, Trash, X } from "../icons";
import { Folders, Tray } from "../icons/sidebar";
import { newSession } from "../home/start";
import { store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { NewFolderItem } from "./folders";
import { goSpace, keepLeft, setSpaceHere, spaceHere } from "./here";
import { activeSpace, shownSpace, spaceProject } from "./active";
import { LiveFolderItems } from "./live";
import { SpaceMark } from "./space-mark";
import { deleteSpace, editedSpace, editSpace, newFolder, newSpace, putProject, removeAllSpaces, removingAll, spaceStep, useSpaces } from "./spaces";
import { deleteSpaceWords, deleteTarget } from "../../../shared/sidebar";
import { ALL_SPACES, type Space } from "../../../shared/spaces";

/*
 * A space's menu (add a project, its settings, its view, delete with its one-line ask), a project's Move to space,
 * and the one line after the update saying + makes a space.
 */

/** The space whose Delete asks. */
export const deleting = store<string | null>(null);

/** How a space's list can show its chats: by what they need, or by project. */
const VIEWS = [
  ["inbox", "Inbox view", Tray],
  ["projects", "Projects view", Folders],
] as const;

/** A space's own actions, in the pill's menu, its right-click and its icon's at the foot (its settings show it first): add a project, its settings, its view, a move one place left or right, then Delete unless it's the only one. All spaces has no settings page or place to move to, and is removed. */
export function SpaceMenuItems({ space, only }: { space: Space; only: boolean }) {
  const { list, all } = useSpaces();
  const isAll = space.id === ALL_SPACES;
  const left = spaceStep(list, space.id, -1);
  const right = spaceStep(list, space.id, 1);
  const view = (isAll ? all : list.find((each) => each.id === space.id))?.view ?? "inbox";
  return (
    <>
      <DropdownMenuItem onClick={() => openAddProject("", isAll ? undefined : space.id)}>
        <FolderPlus />
        Add a project…
      </DropdownMenuItem>
      {!isAll && (
        <DropdownMenuItem onClick={() => (setSpaceHere(space.id), editedSpace.set(space))}>
          <SettingsSlider />
          Space settings…
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {VIEWS.map(([id, name, Icon]) => (
        <DropdownMenuItem key={id} aria-current={id === view || undefined} onClick={() => id !== view && void editSpace(space.id, { view: id })}>
          <Icon />
          <span className="flex-1">{name}</span>
          {id === view && <Check />}
        </DropdownMenuItem>
      ))}
      {(left || right) && <DropdownMenuSeparator />}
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
      {isAll && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => removingAll.set(true)}>
            <X />
            Remove All spaces…
          </DropdownMenuItem>
        </>
      )}
      {!isAll && !only && list.length > 1 && (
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
 * chat, folder or project there, its own actions, then New space.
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
            <DropdownMenuItem onClick={() => (shownSpace() !== space.id && goSpace(space.id), newSession(spaceProject(space.id)))}>
              <ChatCompose />
              New chat
            </DropdownMenuItem>
            {space.id !== ALL_SPACES && (
              <>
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
  const space = list.find((each) => each.id === id);
  const to = id ? deleteTarget(list, id) : undefined;
  const { projects, chats } = id ? counts(id) : { projects: 0, chats: 0 };
  const words = deleteSpaceWords(space?.name ?? "", projects, chats, to?.name ?? "");
  return (
    <ConfirmDialog
      open={Boolean(space && to)}
      onOpenChange={(open) => !open && deleting.set(null)}
      title={space && to ? words.title : null}
      description={words.description}
      confirm={words.confirm}
      destructive
      onConfirm={() => {
        deleting.set(null);
        if (!space) return;
        // Showing it, the window goes where its chats go, the open one still open.
        if (to && spaceHere() === space.id) setSpaceHere(to.id);
        keepLeft(space.id, null);
        deleteSpace(space.id, list);
      }}
    />
  );
}

/** Remove All spaces' ask, mounted once: nothing in it goes. */
export function RemoveAllSpacesAsk() {
  return (
    <ConfirmDialog
      open={removingAll.use()}
      onOpenChange={(open) => !open && removingAll.set(false)}
      title="Remove All spaces?"
      description="Your spaces, projects and chats all stay. You can add All spaces back from + at the bottom."
      confirm="Remove"
      onConfirm={() => {
        removingAll.set(false);
        // Showing it, the window goes to its last space first.
        if (shownSpace() === ALL_SPACES) goSpace(activeSpace());
        removeAllSpaces();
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
              <SpaceMark space={each} />
              {each.name}
            </DropdownMenuItem>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => newSpace(spaces.list, [project.id])}>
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
