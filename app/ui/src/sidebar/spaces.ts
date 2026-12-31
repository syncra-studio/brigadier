import { useMemo } from "react";

import { showToast } from "../components/toast";
import { type Project, type Row, useDaemonProjects, useDaemonSpaces, view } from "../daemon";
import { onSplits } from "../daemon-hooks";
import { run, store } from "../onboarding/api";
import { setSpaceHere, spaceHere } from "./here";
import { kept, nextLook } from "./look";
import { deleteTarget, placing } from "../../../shared/sidebar";
import { type LivePull, PULL_PREFS } from "../../../shared/live-folders";
import { pullCommands } from "../../../shared/live-pulls";
import { FIRST_SPACE, type Folder, type FolderSpot, type Live, newFolderId, newSpaceId, pendingSpaces, type PullFolderPrefs, type Space, type SpaceChange, type SpaceCommand, spaceCommands } from "../../../shared/spaces";
import type { Split } from "../../../shared/splits";

/*
 * The user's spaces and folders as Rust sends them (shared/spaces.ts), with this window's unanswered changes on top so
 * each shows at once; a change goes when its reply comes, the list frame with it having come first. Rust alone decides
 * what is where: these only guess the same till then.
 */

const changes = store<SpaceChange[]>([]);

/** The live folders open: a kept one by its id, one that shows by itself by `kind:space`. Each starts folded, every run. */
export const openLive = store<string[]>([]);
export const foldLive = (key: string, open: boolean) => openLive.set([...openLive.get().filter((each) => each !== key), ...(open ? [key] : [])]);

/** Sends `args`, showing `what` till Rust answers; a refusal throws Rust's words. */
function send(args: string[], what: SpaceChange): Promise<unknown> {
  changes.set([...changes.get(), what]);
  return run(args).finally(() => changes.set(changes.get().filter((each) => each !== what)));
}

/** `send`, a refusal said as `failed` with Rust's words, once however often it repeats. */
export const change = (args: string[], what: SpaceChange, failed: string): Promise<boolean> =>
  send(args, what).then(
    () => true,
    (error: Error) => (showToast(`${failed}: ${error.message || "it failed"}`, { tone: "error", id: failed }), false),
  );

/** A daemon from before spaces: everything in one Default. */
const ONE: Space[] = [FIRST_SPACE];
const NONE: Folder[] = [];
const NO_PREFS: Record<string, PullFolderPrefs> = {};
const NO_SPLITS: Split[] = [];

/** A chat as far as where it is goes. */
type Placed = Pick<Row, "id" | "project" | "space" | "within">;

export type Spaces = {
  /** The user's own, in order. */
  list: Space[];
  folders: Folder[];
  /** The pull requests folders' filters and dismissed ones (shared/spaces.ts). */
  pullPrefs: Record<string, PullFolderPrefs>;
  /** The chats shown side by side (shared/splits.ts). */
  splits: Split[];
  /** Where a project shows, or a chat (its project's space, a loose chat's own). */
  ofProject: (project: Project) => string;
  ofRow: (row: Placed) => string;
  folded: (project: Project) => boolean;
  within: (row: Placed) => string | null;
};

/** The splits as they show now, outside React. */
export const splitsNow = (): Split[] => pendingSpaces({ spaces: view.spaces ?? ONE, folders: view.folders ?? NONE, splits: view.splits }, changes.get()).splits ?? NO_SPLITS;
/** Calls `listener` now and as `splitsNow` may have changed. */
export const followSplits = (listener: () => void) => (listener(), changes.subscribe(listener), onSplits(listener));

export function useSpaces(): Spaces {
  const { spaces, folders, pullPrefs = NO_PREFS, splits = NO_SPLITS } = useDaemonSpaces();
  const projects = useDaemonProjects();
  const pending = changes.use();
  const opened = openLive.use();
  return useMemo(() => {
    const { spaces: list, folders: held, pullPrefs: pulls = NO_PREFS, splits: side = NO_SPLITS, at, moved, folded, within } = pendingSpaces({ spaces: spaces?.length ? spaces : ONE, folders: folders ?? NONE, pullPrefs, splits }, pending);
    const { ofProject, ofRow } = placing(list, projects, at, moved);
    return {
      list,
      folders: held.map((each) => (each.live ? { ...each, open: opened.includes(each.id) } : each)),
      pullPrefs: pulls,
      splits: side,
      ofProject,
      ofRow,
      folded: (project) => folded[project.id] ?? Boolean(project.folded),
      within: (row) => (row.id in within ? within[row.id]! : (row.within ?? null)),
    };
  }, [spaces, folders, pullPrefs, splits, projects, pending, opened]);
}

/** A new space on its own page, before it's made: Create adds it with the projects picked; leaving it, it goes. */
export const draftSpace = store<Space | null>(null);
/** The projects picked to move into it. */
export const draftPicks = store<string[]>([]);

/** New space: its page in the next free colour, showing at once with its name to type; `picks` start picked. */
let cameFrom: string | null = null;
export function newSpace(list: Space[], picks: string[] = []): Space {
  const space = { id: newSpaceId(), name: "", icon: null, ...kept(nextLook(list)) };
  if (!draftSpace.get()) cameFrom = spaceHere();
  draftSpace.set(space);
  draftPicks.set(picks);
  setSpaceHere(space.id);
  // Its page (settings-panel/store.ts), in the main area.
  window.location.hash = `#space/${space.id}`;
  return space;
}

/** Cancel, Esc: back where New space was asked, nothing made. */
export function cancelDraft() {
  const draft = draftSpace.get();
  if (cameFrom && cameFrom !== draft?.id) setSpaceHere(cameFrom);
  draftSpace.set(null);
  draftPicks.set([]);
}

/** Its Create: the space made, its picked projects moved in with it. */
export function createSpace(): Promise<boolean> {
  const draft = draftSpace.get();
  if (!draft?.name.trim()) return Promise.resolve(false);
  const picks = draftPicks.get();
  draftSpace.set(null);
  draftPicks.set([]);
  return change(...spaceCommands.add(draft, picks), "Couldn't make the space");
}

export const editSpace = (id: string, part: Partial<Space>) => change(...spaceCommands.edit(id, part), "Couldn't change the space");

/** Hides a live folder that shows by itself in `space`, or shows it again, open. */
export function hideLive(space: Space, kind: Live["kind"], hidden: boolean) {
  if (!hidden) foldLive(`${kind}:${space.id}`, true);
  return editSpace(space.id, { hidden_live: [...(space.hidden_live ?? []).filter((each) => each !== kind), ...(hidden ? [kind] : [])] });
}

/** What Space settings changed while a space's last save was on its way: shown at once, sent next as one. */
const waiting = new Map<string, { part: Partial<Space>; what: SpaceChange; sent: PromiseWithResolvers<unknown> } | null>();

/** Space settings' save as it's typed, picked or slid: one at a time for a space, so the last one made is the one kept. A refusal throws Rust's words. */
export function saveSpace(id: string, part: Partial<Space>): Promise<unknown> {
  const was = waiting.get(id);
  if (was !== undefined) {
    const all = { ...was?.part, ...part };
    const next = { part: all, what: spaceCommands.edit(id, all)[1], sent: was?.sent ?? Promise.withResolvers<unknown>() };
    waiting.set(id, next);
    changes.set([...changes.get().filter((each) => each !== was?.what), next.what]);
    return next.sent.promise;
  }
  waiting.set(id, null);
  const sent = send(...spaceCommands.edit(id, part));
  const then = () => {
    const next = waiting.get(id);
    waiting.delete(id);
    if (!next) return;
    changes.set(changes.get().filter((each) => each !== next.what));
    next.sent.resolve(saveSpace(id, next.part));
  };
  void sent.then(then, then);
  return sent;
}

export const orderSpaces = (ids: string[]) => change(...spaceCommands.order(ids), "Couldn't move the space");

/** Moves a kept space one place along; none at the end it would pass, or for one not kept yet. */
export function spaceStep(list: Space[], id: string | null, by: -1 | 1): (() => void) | undefined {
  const at = list.findIndex((each) => each.id === id);
  const space = list[at];
  if (!space || !list[at + by]) return undefined;
  return () => void orderSpaces(list.toSpliced(at, 1).toSpliced(at + by, 0, space).map((each) => each.id));
}

/** Its projects and chats go to the space before it, the first one's to the next. */
export function deleteSpace(id: string, list: Space[]) {
  const to = deleteTarget(list, id)?.id;
  if (!to) return;
  void change(...spaceCommands.delete(id, to), "Couldn't delete the space");
}

export const putProject = (project: Pick<Project, "id" | "name">, space: string) => change(...spaceCommands.put("project", project.id, space), `Couldn't move ${project.name}`);
/** Its settings' Space, which says a refusal itself. */
export const moveProject = (id: string, space: string) => send(...spaceCommands.put("project", id, space));

/** A loose chat; one in a project goes with its project. */
export const putChat = (row: Placed, space: string) => change(...spaceCommands.put("chat", row.id, space), "Couldn't move the chat");

export const foldProject = (project: Project, on: boolean) => change(...spaceCommands.fold(project.id, on), `Couldn't ${on ? "close" : "open"} ${project.name}`);

/** The new space made before Create, as something put in it asks (a project, a chat): one call, however many
 *  ask; still unnamed, it's Untitled. */
let keeping: Promise<boolean> | null = null;
export function keepDraft(): Promise<boolean> {
  const draft = draftSpace.get();
  if (!draft) return keeping ?? Promise.resolve(true);
  if (!draft.name.trim()) draftSpace.set({ ...draft, name: "Untitled" });
  keeping = createSpace().finally(() => (keeping = null));
  return keeping;
}

/** The folder whose name shows as a field, selected to type over: one just made, or Rename's. */
export const namingFolder = store<string | null>(null);

/** New Folder: Untitled at `spot`, holding `chats`, showing at once with its name selected; a live one named already. */
export function newFolder(spot: FolderSpot, chats: string[], made?: { id?: string; name: string; live: Live; prefs?: PullFolderPrefs }) {
  const { prefs, id: given, ...meta } = made ?? {};
  const folder: Folder = { id: given ?? newFolderId(), name: "Untitled", ...spot, open: true, ...meta };
  if (made) foldLive(folder.id, true);
  else namingFolder.set(folder.id);
  const [args, what] = spaceCommands.addFolder(folder, chats, prefs);
  // On a new space not kept yet, kept first: the folder is its first change.
  const kept = draftSpace.get()?.id === spot.space ? keepDraft() : Promise.resolve(true);
  return kept.then(
    (ok) =>
      ok &&
      change(args, prefs ? { ...what, pulls: (all) => ({ ...all, [folder.id]: { ...PULL_PREFS, ...prefs } }) } : what, "Couldn't make the folder"),
  );
}

/** Opens or folds a folder: a live one in this window only, till the app restarts. */
export const openFolder = (folder: Folder, open: boolean) => void (folder.live ? foldLive(folder.id, open) : editFolder(folder.id, { open }));

export const editFolder = (id: string, part: Partial<Pick<Folder, "name" | "open" | "pinned">>) => change(...spaceCommands.editFolder(id, part), "Couldn't change the folder");
export const moveFolder = (id: string, spot: FolderSpot) => change(...spaceCommands.moveFolder(id, spot), "Couldn't move the folder");
/** Its chats (`chats`, those right in it) and folders go up a level. */
export const deleteFolder = (folder: Folder, chats: string[]) => change(...spaceCommands.deleteFolder(folder, chats), "Couldn't delete the folder");
/** Chats into a folder, or (null) out to their level's list. */
export const putInFolder = (folder: string | null, chats: string[]) => change(...spaceCommands.putInFolder(folder, chats), "Couldn't move the chat");

/** A pull requests folder's own filter, drafts and dismissed ones: by its id, or its space's for the one that shows by itself. */
const changePulls = (command: SpaceCommand) => change(...command, "Couldn't change the folder");

export type PullPrefsPatch = Partial<Pick<PullFolderPrefs, "filter" | "includeDrafts" | "states" | "query" | "project" | "account">>;

export const setPullsPrefs = (id: string, patch: PullPrefsPatch) => changePulls(pullCommands.set(id, patch));
export const dismissPull = (id: string, pull: LivePull) => changePulls(pullCommands.dismiss(id, pull));
export const restorePulls = (id: string) => changePulls(pullCommands.restore(id));
