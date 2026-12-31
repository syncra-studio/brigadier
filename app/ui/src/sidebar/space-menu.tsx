import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { ArrowLeft, ArrowRight, ChatCompose, Check, ExternalLink, FolderOpen, Plus, SettingsSlider, Trash, X } from "../icons";
import { SquarePlus } from "../icons/note";
import { Folders, Tray } from "../icons/sidebar";
import { newChat } from "../home/start";
import { newNote } from "../notes/route";
import { store } from "../onboarding/api";
import { openAddProject } from "../projects/store";
import type { Project } from "../projects/projects";
import { newSchedule } from "../scheduled/route";
import { openSpace } from "../settings-panel/store";
import { PAGES } from "../shell/tab-kinds";
import { keysOf } from "../shortcuts";
import { NewFolderItem } from "./folders";
import { keepLeft, setSpaceHere, spaceHere } from "./here";
import { LiveFolderItems } from "./live";
import { SpaceMark } from "./space-mark";
import { deleteSpace, editSpace, newFolder, newSpace, putProject, spaceStep, useSpaces } from "./spaces";
import { deleteSpaceWords, deleteTarget } from "../../../shared/sidebar";
import type { Space } from "../../../shared/spaces";

/*
 * What a right-click makes (NewItems), a space's menu (its view, its settings, delete with its one-line ask), a
 * project's Move to space, and the one line after the update saying where to make a space.
 */

/** The space whose Delete asks. */
export const deleting = store<string | null>(null);

/** How a space's list can show its chats: by what they need, or by project. */
const VIEWS = [
  ["inbox", "Inbox view", Tray],
  ["projects", "Projects view", Folders],
] as const;

const keys = (id: string) => <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>;

export const AddProjectItem = ({ space }: { space?: string }) => (
  <DropdownMenuItem onClick={() => openAddProject("", space)}>
    <FolderOpen />
    Add project…
    {keys("open-folder")}
  </DropdownMenuItem>
);

/** What you write first (a chat, a note, a schedule, a window), then what makes the sidebar (a space, a project, a folder, a live one), in the sidebar's right-click; `space`: the one showing. */
export function NewItems({ space, onNewSpace }: { space?: Space; onNewSpace: () => void }) {
  return (
    <>
      <DropdownMenuItem onClick={newChat}>
        <ChatCompose />
        New chat
        {keys("new-session")}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => newNote()}>
        <PAGES.notes.icon className={PAGES.notes.ink} />
        New note
        {keys("new-note")}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={newSchedule}>
        <PAGES.scheduled.icon className={PAGES.scheduled.ink} />
        New schedule
        {keys("new-schedule")}
      </DropdownMenuItem>
      {window.brigadier && (
        <DropdownMenuItem onClick={() => window.brigadier!.openWindow({ space: spaceHere() ?? undefined })}>
          <ExternalLink />
          New window
          {keys("new-window")}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onNewSpace}>
        <SquarePlus />
        New space
      </DropdownMenuItem>
      <AddProjectItem space={space?.id} />
      {space && (
        <>
          <NewFolderItem onClick={() => void newFolder({ space: space.id, project: null, parent: null, place: Date.now() }, [])} />
          <LiveFolderItems space={space.id} />
        </>
      )}
    </>
  );
}

/** A space's own actions, in the pill's menu, its right-click and its icon's at the foot: its view, its settings, a move one place left or right, then Delete unless it's the only one. */
export function SpaceMenuItems({ space, only }: { space: Space; only: boolean }) {
  const { list } = useSpaces();
  const left = spaceStep(list, space.id, -1);
  const right = spaceStep(list, space.id, 1);
  const view = list.find((each) => each.id === space.id)?.view ?? "inbox";
  return (
    <>
      {VIEWS.map(([id, name, Icon]) => (
        <DropdownMenuItem key={id} aria-current={id === view || undefined} onClick={() => id !== view && void editSpace(space.id, { view: id })}>
          <Icon />
          <span className="flex-1">{name}</span>
          {id === view && <Check />}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => openSpace(space.id)}>
        <SettingsSlider />
        Space settings…
      </DropdownMenuItem>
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
      {!only && list.length > 1 && (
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

/** Right-clicked anywhere in a space a row's own menu doesn't take (the pill, the gaps, New chat): what it can make, then the space's own actions. */
export function SpaceContextMenu({ space, only, onNewSpace, render, children }: {
  space?: Space;
  only: boolean;
  onNewSpace: () => void;
  render: ReactElement;
  children: ReactNode;
}) {
  // A picked item keeps the focus it moved.
  const picked = useRef(false);
  return (
    <ContextMenu onOpenChange={(open, { reason }) => void (picked.current = !open && reason === "item-press")}>
      <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60" finalFocus={() => document.getElementById("space-name") ?? !picked.current}>
        <NewItems space={space} onNewSpace={onNewSpace} />
        {space && (
          <>
            <DropdownMenuSeparator />
            <SpaceMenuItems space={space} only={only} />
          </>
        )}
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

/** After the update, while there's one space: one line saying where to make another, until dismissed. */
export function SpacesHint({ only, name }: { only: boolean; name: string }) {
  const [gone, setGone] = useState(() => localStorage.getItem(HINT) !== null);
  if (gone || !only) return null;
  return (
    <div role="status" className="flex shrink-0 items-start gap-1 ps-2 pe-0.5 pt-0.5 pb-1.5">
      <p className="min-w-0 flex-1 pt-0.5 text-2xs text-faint-foreground">All your projects are here, in {name}. Click the up and down arrows beside that name, then New space, to split them up.</p>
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
