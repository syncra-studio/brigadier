import { useMemo } from "react";

import { showToast } from "../components/toast";
import { useDaemon, type Project, type Row } from "../daemon";
import { run, store } from "../onboarding/api";
import { nextProjectTint } from "../projects/adding";
import { setSpaceHere } from "./here";
import { type Folder, type FolderSpot, type Live, newFolderId, newSpaceId, type Space } from "../../../shared/spaces";

/*
 * The user's spaces and folders as Rust sends them (shared/spaces.ts), with this window's unanswered changes on top so
 * each shows at once; a change goes when its reply comes, the list frame with it having come first. Rust alone decides
 * what is where: these only guess the same till then.
 */

type Change = {
  spaces?: (list: Space[]) => Space[];
  folders?: (list: Folder[]) => Folder[];
  /** A project's or a loose chat's space, by its id. */
  at?: Record<string, string>;
  /** A deleted space's things, to the space they go to. */
  moved?: Record<string, string>;
  folded?: Record<string, boolean>;
  /** A chat's folder, by its id. */
  within?: Record<string, string | null>;
};
const changes = store<Change[]>([]);

/** Sends `args`, showing `what` till Rust answers; a refusal says `failed` with Rust's words. */
export function change(args: string[], what: Change, failed: string): Promise<boolean> {
  changes.set([...changes.get(), what]);
  return run(args)
    .then(
      () => true,
      (error: Error) => (showToast(`${failed}: ${error.message || "it failed"}`, { tone: "error" }), false),
    )
    .finally(() => changes.set(changes.get().filter((each) => each !== what)));
}

/** A daemon from before spaces: everything in one Default. */
const ONE: Space[] = [{ id: "main", name: "Default" }];
const NONE: Folder[] = [];

/** A chat as far as where it is goes. */
type Placed = Pick<Row, "id" | "project" | "space" | "within">;

export type Spaces = {
  list: Space[];
  folders: Folder[];
  /** Where a project shows, or a chat (its project's space, a loose chat's own). */
  ofProject: (project: Project) => string;
  ofRow: (row: Placed) => string;
  folded: (project: Project) => boolean;
  within: (row: Placed) => string | null;
};

export function useSpaces(): Spaces {
  const { spaces, folders, projects } = useDaemon();
  const pending = changes.use();
  return useMemo(() => {
    let list = spaces?.length ? spaces : ONE;
    let held = folders ?? NONE;
    const at: Record<string, string> = {}, moved: Record<string, string> = {}, folded: Record<string, boolean> = {}, within: Record<string, string | null> = {};
    for (const each of pending) {
      if (each.spaces) list = each.spaces(list);
      if (each.folders) held = each.folders(held);
      Object.assign(at, each.at);
      Object.assign(moved, each.moved);
      Object.assign(folded, each.folded);
      Object.assign(within, each.within);
    }
    const ids = new Set(list.map((each) => each.id));
    const settle = (id: string | undefined) => {
      const to = id && (moved[id] ?? id);
      return to && ids.has(to) ? to : list[0]!.id;
    };
    const byId = new Map(projects?.map((each) => [each.id, each]));
    const ofProject = (project: Project) => settle(at[project.id] ?? project.space);
    return {
      list,
      folders: held,
      ofProject,
      ofRow: (row) => {
        const project = row.project ? byId.get(row.project) : undefined;
        return project ? ofProject(project) : settle(at[row.id] ?? row.space);
      },
      folded: (project) => folded[project.id] ?? Boolean(project.folded),
      within: (row) => (row.id in within ? within[row.id]! : (row.within ?? null)),
    };
  }, [spaces, folders, projects, pending]);
}

/** A new space showing before it's kept: named, given a project or a chat, it's added; left untouched, it goes. */
export const draftSpace = store<Space | null>(null);
/** The space whose name shows as a field, selected to type over: one just made, or Rename's. */
export const namingSpace = store<string | null>(null);

/** New space: Untitled, in the next free colour, showing at once with its name selected; kept by its first change. */
export function newSpace(list: Space[]): Space {
  const space = { id: newSpaceId(), name: "Untitled", icon: null, colour: nextProjectTint(list) };
  draftSpace.set(space);
  namingSpace.set(space.id);
  setSpaceHere(space.id);
  return space;
}

export const addSpace = (space: Space) => change(["space", "add", JSON.stringify(space)], { spaces: (list) => (list.some((each) => each.id === space.id) ? list : [...list, space]) }, "Couldn't make the space");

export const editSpace = (id: string, part: Partial<Space>) =>
  change(["space", "edit", id, JSON.stringify(part)], { spaces: (list) => list.map((each) => (each.id === id ? { ...each, ...part } : each)) }, "Couldn't change the space");

export const orderSpaces = (ids: string[]) =>
  change(["space", "order", ...ids], { spaces: (list) => list.toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) }, "Couldn't move the space");

/** Its projects and chats go to the space before it, the first one's to the next. */
export function deleteSpace(id: string, list: Space[]) {
  const at = list.findIndex((each) => each.id === id);
  const to = list[at === 0 ? 1 : at - 1]?.id;
  if (!to) return;
  void change(["space", "delete", id], { spaces: (all) => all.filter((each) => each.id !== id), moved: { [id]: to } }, "Couldn't delete the space");
}

export const putProject = (project: Pick<Project, "id" | "name">, space: string) => change(["space", "put", space, "project", project.id], { at: { [project.id]: space } }, `Couldn't move ${project.name}`);

/** A loose chat; one in a project goes with its project. */
export const putChat = (row: Placed, space: string) => change(["space", "put", space, "chat", row.id], { at: { [row.id]: space } }, "Couldn't move the chat");

export const foldProject = (project: Project, on: boolean) => change(["space", "fold", project.id, on ? "on" : "off"], { folded: { [project.id]: on } }, `Couldn't ${on ? "close" : "open"} ${project.name}`);

/** A draft space kept, as its first real change asks (a name, a project, a chat): one call, however many ask. */
let keeping: Promise<boolean> | null = null;
export function keepDraft(): Promise<boolean> {
  const draft = draftSpace.get();
  if (!draft) return keeping ?? Promise.resolve(true);
  draftSpace.set(null);
  keeping = addSpace(draft).finally(() => (keeping = null));
  return keeping;
}

/** The folder whose name shows as a field, selected to type over: one just made, or Rename's. */
export const namingFolder = store<string | null>(null);

const intoFolder = (ids: string[], folder: string | null) => Object.fromEntries(ids.map((id) => [id, folder]));

/** New Folder: Untitled at `spot`, holding `chats`, showing at once with its name selected; a live one named already. */
export function newFolder(spot: FolderSpot, chats: string[], made?: { name: string; live: Live }) {
  const folder: Folder = { id: newFolderId(), name: "Untitled", ...spot, open: true, ...made };
  if (!made) namingFolder.set(folder.id);
  const { open: _, ...asked } = folder;
  // On a new space not kept yet, kept first: the folder is its first change.
  const kept = draftSpace.get()?.id === spot.space ? keepDraft() : Promise.resolve(true);
  return kept.then((ok) => ok && change(["folder", "add", JSON.stringify(asked), ...chats], { folders: (list) => (list.some((each) => each.id === folder.id) ? list : [...list, folder]), within: intoFolder(chats, folder.id) }, "Couldn't make the folder"));
}

export const editFolder = (id: string, part: Partial<Pick<Folder, "name" | "open" | "pinned">>) =>
  change(["folder", "edit", id, JSON.stringify(part)], { folders: (list) => list.map((each) => (each.id === id ? { ...each, ...part } : each)) }, "Couldn't change the folder");

export const moveFolder = (id: string, spot: FolderSpot) =>
  change(["folder", "move", id, JSON.stringify(spot)], { folders: (list) => list.map((each) => (each.id === id ? { ...each, ...spot } : each)) }, "Couldn't move the folder");

/** Its chats (`chats`, those right in it) and folders go up a level. */
export const deleteFolder = (folder: Folder, chats: string[]) =>
  change(
    ["folder", "delete", folder.id],
    { folders: (list) => list.flatMap((each) => (each.id === folder.id ? [] : each.parent === folder.id ? [{ ...each, parent: folder.parent }] : [each])), within: intoFolder(chats, folder.parent) },
    "Couldn't delete the folder",
  );

/** Chats into a folder, or (null) out to their level's list. */
export const putInFolder = (folder: string | null, chats: string[]) => change(["folder", "put", folder ?? "--out", ...chats], { within: intoFolder(chats, folder) }, "Couldn't move the chat");
