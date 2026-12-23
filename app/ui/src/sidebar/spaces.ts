import { useMemo } from "react";

import { showToast } from "../components/toast";
import { type Project, type Row, useDaemonProjects, useDaemonSpaces } from "../daemon";
import { run, store } from "../onboarding/api";
import { goSpace, setSpaceHere, spaceHere } from "./here";
import { deleteTarget, nextProjectTint, placing } from "../../../shared/sidebar";
import { dismissal, dismissArgs, type LivePull, PULL_PREFS } from "../../../shared/live-folders";
import { ALL_SPACES, type AllSpaces, type Folder, type FolderSpot, type Live, newFolderId, newSpaceId, type PullFilter, type PullFolderPrefs, type Space } from "../../../shared/spaces";

/*
 * The user's spaces and folders as Rust sends them (shared/spaces.ts), with this window's unanswered changes on top so
 * each shows at once; a change goes when its reply comes, the list frame with it having come first. Rust alone decides
 * what is where: these only guess the same till then.
 */

type Change = {
  spaces?: (list: Space[]) => Space[];
  all?: Partial<AllSpaces>;
  folders?: (list: Folder[]) => Folder[];
  /** A project's or a loose chat's space, by its id. */
  at?: Record<string, string>;
  /** A deleted space's things, to the space they go to. */
  moved?: Record<string, string>;
  folded?: Record<string, boolean>;
  /** A chat's folder, by its id. */
  within?: Record<string, string | null>;
  pulls?: (all: Record<string, PullFolderPrefs>) => Record<string, PullFolderPrefs>;
};
const changes = store<Change[]>([]);

/** The live folders open: a kept one by its id, one that shows by itself by `kind:space`. Each starts folded, every run. */
export const openLive = store<string[]>([]);
export const foldLive = (key: string, open: boolean) => openLive.set([...openLive.get().filter((each) => each !== key), ...(open ? [key] : [])]);

/** Sends `args`, showing `what` till Rust answers; a refusal throws Rust's words. */
function send(args: string[], what: Change): Promise<unknown> {
  changes.set([...changes.get(), what]);
  return run(args).finally(() => changes.set(changes.get().filter((each) => each !== what)));
}

/** `send`, a refusal said as `failed` with Rust's words, once however often it repeats. */
export const change = (args: string[], what: Change, failed: string): Promise<boolean> =>
  send(args, what).then(
    () => true,
    (error: Error) => (showToast(`${failed}: ${error.message || "it failed"}`, { tone: "error", id: failed }), false),
  );

/** A daemon from before spaces: everything in one Default. */
const ONE: Space[] = [{ id: "main", name: "Default" }];
const NONE: Folder[] = [];
const NO_PREFS: Record<string, PullFolderPrefs> = {};

/** A chat as far as where it is goes. */
type Placed = Pick<Row, "id" | "project" | "space" | "within">;

export type Spaces = {
  /** The user's own, in order. */
  list: Space[];
  /** All spaces, while it's on: first wherever spaces are listed, never in `list`. */
  all: Space | undefined;
  folders: Folder[];
  /** The pull requests folders' filters and dismissed ones (shared/spaces.ts). */
  pullPrefs: Record<string, PullFolderPrefs>;
  /** Where a project shows, or a chat (its project's space, a loose chat's own). */
  ofProject: (project: Project) => string;
  ofRow: (row: Placed) => string;
  folded: (project: Project) => boolean;
  within: (row: Placed) => string | null;
};

export function useSpaces(): Spaces {
  const { spaces, inbox, folders, pullPrefs = NO_PREFS } = useDaemonSpaces();
  const projects = useDaemonProjects();
  const pending = changes.use();
  const opened = openLive.use();
  return useMemo(() => {
    let list = spaces?.length ? spaces : ONE;
    let all = inbox;
    let held = folders ?? NONE;
    let pulls = pullPrefs;
    const at: Record<string, string> = {}, moved: Record<string, string> = {}, folded: Record<string, boolean> = {}, within: Record<string, string | null> = {};
    for (const each of pending) {
      if (each.spaces) list = each.spaces(list);
      if (each.all && all) all = { ...all, ...each.all };
      if (each.folders) held = each.folders(held);
      if (each.pulls) pulls = each.pulls(pulls);
      Object.assign(at, each.at);
      Object.assign(moved, each.moved);
      Object.assign(folded, each.folded);
      Object.assign(within, each.within);
    }
    const { ofProject, ofRow } = placing(list, projects, at, moved);
    return {
      list,
      all: all?.off ? undefined : all,
      folders: held.map((each) => (each.live ? { ...each, open: opened.includes(each.id) } : each)),
      pullPrefs: pulls,
      ofProject,
      ofRow,
      folded: (project) => folded[project.id] ?? Boolean(project.folded),
      within: (row) => (row.id in within ? within[row.id]! : (row.within ?? null)),
    };
  }, [spaces, inbox, folders, pullPrefs, projects, pending, opened]);
}

/** A new space in the settings panel, before it's made: Create adds it with the projects picked; leaving it, it goes. */
export const draftSpace = store<Space | null>(null);
/** The projects picked to move into it. */
export const draftPicks = store<string[]>([]);

/** New space: its page in the next free colour, showing at once with its name to type; `picks` start picked. */
let cameFrom: string | null = null;
export function newSpace(list: Space[], picks: string[] = []): Space {
  const space = { id: newSpaceId(), name: "", icon: null, colour: nextProjectTint(list) };
  if (!draftSpace.get()) cameFrom = spaceHere();
  draftSpace.set(space);
  draftPicks.set(picks);
  setSpaceHere(space.id);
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
  return change(["space", "add", JSON.stringify(draft), ...picks], { spaces: (list) => (list.some((each) => each.id === draft.id) ? list : [...list, draft]), at: Object.fromEntries(picks.map((id) => [id, draft.id])) }, "Couldn't make the space");
}

const edited = (id: string, part: Partial<AllSpaces>): Change => (id === ALL_SPACES ? { all: part } : { spaces: (list) => list.map((each) => (each.id === id ? { ...each, ...part } : each)) });
export const editSpace = (id: string, part: Partial<AllSpaces>) => change(["space", "edit", id, JSON.stringify(part)], edited(id, part), "Couldn't change the space");

/** All spaces brought back, in every window, and shown in this one. */
export function addAllSpaces() {
  void editSpace(ALL_SPACES, { off: false });
  goSpace(ALL_SPACES);
}
/** All spaces taken away in every window: nothing in it goes, and each window on it shows its last space. */
export const removeAllSpaces = () => void editSpace(ALL_SPACES, { off: true });
/** Remove All spaces asks first. */
export const removingAll = store(false);

/** Hides a live folder that shows by itself in `space`, or shows it again, open. */
export function hideLive(space: Space, kind: Live["kind"], hidden: boolean) {
  if (!hidden) foldLive(`${kind}:${space.id}`, true);
  return editSpace(space.id, { hidden_live: [...(space.hidden_live ?? []).filter((each) => each !== kind), ...(hidden ? [kind] : [])] });
}

/** What Space settings changed while a space's last save was on its way: shown at once, sent next as one. */
const waiting = new Map<string, { part: Partial<Space>; what: Change; sent: PromiseWithResolvers<unknown> } | null>();

/** Space settings' save as it's typed, picked or slid: one at a time for a space, so the last one made is the one kept. A refusal throws Rust's words. */
export function saveSpace(id: string, part: Partial<Space>): Promise<unknown> {
  const was = waiting.get(id);
  if (was !== undefined) {
    const all = { ...was?.part, ...part };
    const next = { part: all, what: edited(id, all), sent: was?.sent ?? Promise.withResolvers<unknown>() };
    waiting.set(id, next);
    changes.set([...changes.get().filter((each) => each !== was?.what), next.what]);
    return next.sent.promise;
  }
  waiting.set(id, null);
  const sent = send(["space", "edit", id, JSON.stringify(part)], edited(id, part));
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

export const orderSpaces = (ids: string[]) =>
  change(["space", "order", ...ids], { spaces: (list) => list.toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) }, "Couldn't move the space");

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
  void change(["space", "delete", id], { spaces: (all) => all.filter((each) => each.id !== id), moved: { [id]: to } }, "Couldn't delete the space");
}

const put = (id: string, space: string): [string[], Change] => [["space", "put", space, "project", id], { at: { [id]: space } }];
export const putProject = (project: Pick<Project, "id" | "name">, space: string) => change(...put(project.id, space), `Couldn't move ${project.name}`);
/** Its settings' Space, which says a refusal itself. */
export const moveProject = (id: string, space: string) => send(...put(id, space));

/** A loose chat; one in a project goes with its project. */
export const putChat = (row: Placed, space: string) => change(["space", "put", space, "chat", row.id], { at: { [row.id]: space } }, "Couldn't move the chat");

export const foldProject = (project: Project, on: boolean) => change(["space", "fold", project.id, on ? "on" : "off"], { folded: { [project.id]: on } }, `Couldn't ${on ? "close" : "open"} ${project.name}`);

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

const intoFolder = (ids: string[], folder: string | null) => Object.fromEntries(ids.map((id) => [id, folder]));

/** New Folder: Untitled at `spot`, holding `chats`, showing at once with its name selected; a live one named already. */
export function newFolder(spot: FolderSpot, chats: string[], made?: { id?: string; name: string; live: Live; prefs?: PullFolderPrefs }) {
  const { prefs, id: given, ...meta } = made ?? {};
  const folder: Folder = { id: given ?? newFolderId(), name: "Untitled", ...spot, open: true, ...meta };
  if (made) foldLive(folder.id, true);
  else namingFolder.set(folder.id);
  const { open: _, ...asked } = folder;
  const payload = prefs ? { ...asked, prefs } : asked;
  // On a new space not kept yet, kept first: the folder is its first change.
  const kept = draftSpace.get()?.id === spot.space ? keepDraft() : Promise.resolve(true);
  return kept.then(
    (ok) =>
      ok &&
      change(
        ["folder", "add", JSON.stringify(payload), ...chats],
        {
          folders: (list) => (list.some((each) => each.id === folder.id) ? list : [...list, folder]),
          within: intoFolder(chats, folder.id),
          ...(prefs && { pulls: (all) => ({ ...all, [folder.id]: { ...PULL_PREFS, ...prefs } }) }),
        },
        "Couldn't make the folder",
      ),
  );
}

/** Opens or folds a folder: a live one in this window only, till the app restarts. */
export const openFolder = (folder: Folder, open: boolean) => void (folder.live ? foldLive(folder.id, open) : editFolder(folder.id, { open }));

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

/** A pull requests folder's own filter, drafts and dismissed ones: by its id, or its space's for the one that shows by itself. */
const editPulls = (id: string, args: string[], to: (prefs: PullFolderPrefs) => Partial<PullFolderPrefs>) =>
  change(["folder", "pulls", id, ...args], { pulls: (all) => ({ ...all, [id]: { ...PULL_PREFS, ...all[id], ...to(all[id] ?? PULL_PREFS) } }) }, "Couldn't change the folder");

export type PullPrefsPatch = Partial<Pick<PullFolderPrefs, "filter" | "includeDrafts" | "states" | "query" | "project" | "account">>;

export const filterPulls = (id: string, filter: PullFilter) => editPulls(id, ["filter", filter], () => ({ filter }));
export const draftPulls = (id: string, on: boolean) => editPulls(id, ["drafts", on ? "on" : "off"], () => ({ includeDrafts: on }));
export const setPullsPrefs = (id: string, patch: PullPrefsPatch) => editPulls(id, ["set", JSON.stringify(patch)], () => patch);
export const dismissPull = (id: string, pull: LivePull) => editPulls(id, dismissArgs(pull), (prefs) => ({ dismissed: { ...prefs.dismissed, [pull.ref]: dismissal(pull) } }));
export const restorePulls = (id: string) => editPulls(id, ["restore", "all"], () => ({ dismissed: {} }));
