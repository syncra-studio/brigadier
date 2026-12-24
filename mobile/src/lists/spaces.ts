// Mobile Space & Folder mutations matching desktop app/ui/src/sidebar/spaces.ts.
import { failure } from "../../../app/shared/session/run";
import { ALL_SPACES, type AllSpaces, type Folder, type FolderSpot, type Live, newFolderId, newSpaceId, type Space, type SpaceChange, type SpaceCommand, spaceCommands } from "../../../app/shared/spaces";
import { store } from "../../../app/shared/store";
import { askText } from "../ask";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { computers, type Listed, type ListedFolder, type ListedProject, type ListedSpace, show } from "../mac/mac";
import { unanswered } from "../mac/pending";
import { NOT_CONNECTED } from "../powers/powers";
import { type Choice, say } from "./actions";
import { activeSpace, allSpacesMacs, INBOX_SPACE, ownSpace } from "./ground";

export type SpaceSheetReq =
  | { mode: "menu"; space: ListedSpace }
  | { mode: "look"; space: ListedSpace }
  | { mode: "create"; mac: string; initialProjects?: string[] };

/** Opens the Space options, look editor, or create-space sheet from header pill, dock, or row menus. */
export const spaceSheetAsk = store<SpaceSheetReq | null>(null);

/** Computer `mac` shows `what` till its `answer`, the push with it having come first; refused, only that one goes [D98]. */
function showTill<T>(mac: string, what: SpaceChange, answer: Promise<T>): Promise<T> {
  const set = (to: SpaceChange[]) => (unanswered.set(mac, to), show(mac));
  set([...(unanswered.get(mac) ?? []), what]);
  return answer.finally(() => set(unanswered.get(mac)!.filter((each) => each !== what)));
}

/** Sends a change to the spaces or folders, shown at once; refused, only it goes, and Rust's words say why. */
export const change = (mac: string, [args, what]: SpaceCommand, failed: string): Promise<boolean> =>
  showTill(mac, what, forMac(mac).run(args)).then(
    (reply) => (reply.ok || say(`${failed}: ${failure(reply)}`), reply.ok),
    (error) => (say(`${failed}: ${error instanceof Error ? error.message : "failed"}`), false),
  );

export async function addSpace(mac: string, space: Omit<Space, "id"> & { id?: string }, projects: string[] = []): Promise<string | null> {
  const id = space.id ?? newSpaceId();
  const payload: Space = { ...space, id, name: space.name.trim() || "Space" };
  haptic.light();
  const ok = await change(mac, spaceCommands.add(payload, projects), "Couldn't create space");
  if (!ok) return null;
  activeSpace.set(`${mac}:${id}`);
  return id;
}

/** All spaces is one on the phone: changed on every computer shown, so none says otherwise. */
export async function editSpace(mac: string, id: string, patch: Partial<Omit<AllSpaces, "id">>): Promise<boolean> {
  haptic.select();
  if (id === ALL_SPACES) {
    const macs = allSpacesMacs();
    if (!macs.length) return (say(`Couldn't update space: ${NOT_CONNECTED}`), false);
    return (await Promise.all(macs.map((each) => change(each, spaceCommands.edit(id, patch), "Couldn't update space")))).every(Boolean);
  }
  return change(mac, spaceCommands.edit(id, patch), "Couldn't update space");
}

/** All spaces brought back and shown. */
export function addAllSpaces() {
  void editSpace("", ALL_SPACES, { off: false });
  activeSpace.set(INBOX_SPACE);
}
/** All spaces taken away: nothing in it goes, and the last space shows. */
export function removeAllSpaces() {
  activeSpace.set(ownSpace());
  void editSpace("", ALL_SPACES, { off: true });
}

/** Where new things from `space` go: All spaces holds nothing of its own, so the last of the user's own `spaces` shown, on a computer that's `on`. */
export function ownHome(space: ListedSpace, spaces: readonly ListedSpace[], on: ReadonlySet<string>): ListedSpace {
  if (space.id !== ALL_SPACES) return space;
  const near = spaces.filter((each) => on.has(each.mac));
  return near.find((each) => `${each.mac}:${each.id}` === ownSpace()) ?? near[0] ?? spaces[0] ?? space;
}
/** Whether `space` can be changed now. */
export const reaches = (space: ListedSpace) => (space.id === ALL_SPACES ? allSpacesMacs().length > 0 : Boolean(computers.get()[space.mac]?.ready));

/** A project's group closed (`on`) or open, in every window. */
export function foldProject(project: ListedProject, on: boolean) {
  haptic.soft();
  return change(project.mac, spaceCommands.fold(project.id, on), `Couldn't ${on ? "close" : "open"} ${project.name}`);
}

/** The live folders open on this phone: a kept one by `mac:id`, one that shows by itself by `live:kind:slide`. Each starts folded. */
export const openLive = store<string[]>([]);
export const foldLive = (key: string, open: boolean) => openLive.set([...openLive.get().filter((each) => each !== key), ...(open ? [key] : [])]);

/** Hides a live folder that shows by itself in `space`, or shows it again. */
export const hideLive = (space: ListedSpace, kind: Live["kind"], hidden: boolean) =>
  editSpace(space.mac, space.id, { hidden_live: [...(space.hidden_live ?? []).filter((each) => each !== kind), ...(hidden ? [kind] : [])] });

export async function orderSpaces(mac: string, ids: string[]): Promise<boolean> {
  haptic.select();
  return change(mac, spaceCommands.order(ids), "Couldn't reorder spaces");
}

/** Its projects and chats go to space `to`, which shows in its place. */
export async function deleteSpace(mac: string, id: string, to: string): Promise<boolean> {
  haptic.warning();
  const here = activeSpace.get() === `${mac}:${id}`;
  if (here) activeSpace.set(`${mac}:${to}`);
  const ok = await change(mac, spaceCommands.delete(id, to), "Couldn't delete space");
  if (!ok && here && activeSpace.get() === `${mac}:${to}`) activeSpace.set(`${mac}:${id}`);
  return ok;
}

export async function putProjectInSpace(mac: string, projectId: string, spaceId: string): Promise<boolean> {
  haptic.select();
  return change(mac, spaceCommands.put("project", projectId, spaceId), "Couldn't move project");
}

export async function putChatInSpace(mac: string, chatId: string, spaceId: string): Promise<boolean> {
  haptic.select();
  return change(mac, spaceCommands.put("chat", chatId, spaceId), "Couldn't move chat");
}

export async function addFolder(mac: string, name: string, spot: FolderSpot, chats: string[] = []): Promise<boolean> {
  haptic.light();
  return change(mac, spaceCommands.addFolder({ id: newFolderId(), name: name.trim() || "Folder", ...spot, open: true }, chats), "Couldn't create folder");
}

export async function editFolder(mac: string, id: string, patch: { name?: string; open?: boolean; pinned?: number | null }): Promise<boolean> {
  haptic.select();
  return change(mac, spaceCommands.editFolder(id, patch), "Couldn't update folder");
}

/** Its chats and folders go up a level. */
export async function deleteFolder(folder: ListedFolder): Promise<boolean> {
  haptic.warning();
  const chats = (computers.get()[folder.mac]?.rows ?? []).filter((row) => row.within === folder.id).map((row) => row.id);
  return change(folder.mac, spaceCommands.deleteFolder(folder, chats), "Couldn't delete folder");
}

export async function putChatInFolder(mac: string, chatId: string, folderId: string | null): Promise<boolean> {
  haptic.select();
  return change(mac, spaceCommands.putInFolder(folderId, [chatId]), "Couldn't move chat");
}

/** Space & folder choices added to a Project row's long-press menu (desktop sidebar/project-row.tsx + space-menu.tsx); its Pin is projectChoices'. */
export function projectSpaceChoices(project: ListedProject, spaces: readonly ListedSpace[]): Choice[] {
  const sameMac = spaces.filter((s) => s.mac === project.mac);
  const currentId = project.space ?? sameMac[0]?.id;
  const others = sameMac.filter((s) => s.id !== currentId);
  const moveSub: Choice[] = [
    ...others.map((s): Choice => ({ label: s.name, icon: "ArrowRight", run: () => void putProjectInSpace(project.mac, project.id, s.id) })),
    { label: "New space", icon: "Plus", cut: others.length > 0, run: () => spaceSheetAsk.set({ mode: "create", mac: project.mac, initialProjects: [project.id] }) },
  ];
  return [
    { label: "New folder", icon: "FolderPlus", run: () => void askText("New folder", "", { confirm: "Create" }).then((name) => name?.trim() && void addFolder(project.mac, name, { space: currentId ?? "main", project: project.id, parent: null, place: Date.now() })) },
    { label: "Move to space", icon: "ArrowUpRight", run: () => {}, sub: moveSub },
  ];
}

/** Folder row's long-press menu (desktop sidebar/folders.tsx): Rename, Pin/Unpin, Delete. */
export function folderChoices(folder: ListedFolder): Choice[] {
  return [
    { label: "Rename folder", icon: "Pencil", run: () => void askText("Rename folder", folder.name, { confirm: "Rename" }).then((name) => name?.trim() && name.trim() !== folder.name && void editFolder(folder.mac, folder.id, { name: name.trim() })) },
    { label: folder.pinned ? "Unpin folder" : "Pin folder", icon: folder.pinned ? "Unpin" : "Pin", run: () => void editFolder(folder.mac, folder.id, { pinned: folder.pinned ? null : Date.now() }) },
    { label: "Delete folder", icon: "Trash", destructive: true, cut: true, run: () => void deleteFolder(folder) },
  ];
}

/** Loose chat & folder-move choices added to a session row's long-press menu (desktop sidebar/row.tsx). */
export function rowSpaceChoices(row: Listed, spaces: readonly ListedSpace[], folders: readonly ListedFolder[]): Choice[] {
  const out: Choice[] = [];
  const sameMac = spaces.filter((s) => s.mac === row.mac);
  const rowSpaceId = row.space ?? sameMac[0]?.id;
  if (!row.project && sameMac.length > 1) {
    const others = sameMac.filter((s) => s.id !== rowSpaceId);
    if (others.length) {
      out.push({
        label: "Move to space",
        icon: "ArrowUpRight",
        run: () => {},
        sub: others.map((s): Choice => ({ label: s.name, icon: "ArrowRight", run: () => void putChatInSpace(row.mac, row.id, s.id) })),
      });
    }
  }
  const eligibleFolders = folders.filter((f) => f.mac === row.mac && !f.live && (f.project ? f.project === row.project : f.space === rowSpaceId));
  if (eligibleFolders.length || row.within) {
    const sub: Choice[] = [
      ...eligibleFolders.filter((f) => f.id !== row.within).map((f): Choice => ({ label: f.name, icon: "Folder", run: () => void putChatInFolder(row.mac, row.id, f.id) })),
      ...(row.within ? [{ label: "Remove from folder", icon: "ArrowLeft", cut: eligibleFolders.length > 1, run: () => void putChatInFolder(row.mac, row.id, null) }] : []),
    ];
    if (sub.length) out.push({ label: "Move to folder", icon: "Folder", run: () => {}, sub });
  }
  return out;
}
