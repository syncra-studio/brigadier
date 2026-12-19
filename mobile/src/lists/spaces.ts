// Mobile Space & Folder mutations matching desktop app/ui/src/sidebar/spaces.ts.
import { failure } from "../../../app/shared/session/run";
import { type FolderSpot, type Live, newFolderId, newSpaceId, type Space } from "../../../app/shared/spaces";
import { store } from "../../../app/shared/store";
import { askText } from "../ask";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { type Listed, type ListedFolder, type ListedProject, type ListedSpace, showProject, showSpaces } from "../mac/mac";
import { type Choice, say } from "./actions";
import { activeSpace } from "./ground";

export type SpaceSheetReq =
  | { mode: "menu"; space: ListedSpace }
  | { mode: "look"; space: ListedSpace }
  | { mode: "create"; mac: string; initialProjects?: string[] };

/** Opens the Space options, look editor, or create-space sheet from header pill, dock, or row menus. */
export const spaceSheetAsk = store<SpaceSheetReq | null>(null);

export async function sendSpaceCmd(mac: string, args: string[], failLabel: string): Promise<boolean> {
  try {
    const reply = await forMac(mac).run(args);
    if (reply.ok) return true;
    say(`${failLabel}: ${failure(reply)}`);
    return false;
  } catch (err) {
    say(`${failLabel}: ${err instanceof Error ? err.message : "failed"}`);
    return false;
  }
}

export async function addSpace(mac: string, space: Omit<Space, "id"> & { id?: string }, projects: string[] = []): Promise<string | null> {
  const id = space.id ?? newSpaceId();
  const payload: Space = { ...space, id, name: space.name.trim() || "Space" };
  haptic.light();
  const ok = await sendSpaceCmd(mac, ["space", "add", JSON.stringify(payload), ...projects], "Couldn't create space");
  if (!ok) return null;
  activeSpace.set(`${mac}:${id}`);
  return id;
}

/** Shown at once; refused, put back. */
const shownTill = (undo: () => void, sent: Promise<boolean>) => sent.then((ok) => (ok || undo(), ok));

export async function editSpace(mac: string, id: string, patch: Partial<Omit<Space, "id">>): Promise<boolean> {
  haptic.select();
  return shownTill(showSpaces(mac, "spaces", id, patch), sendSpaceCmd(mac, ["space", "edit", id, JSON.stringify(patch)], "Couldn't update space"));
}

/** A project's group closed (`on`) or open, in every window. */
export function foldProject(project: ListedProject, on: boolean) {
  haptic.soft();
  return shownTill(showProject(project.mac, project.id, { folded: on }), sendSpaceCmd(project.mac, ["space", "fold", project.id, on ? "on" : "off"], `Couldn't ${on ? "close" : "open"} ${project.name}`));
}

/** The live folders open on this phone: a kept one by `mac:id`, one that shows by itself by `live:kind:slide`. Each starts folded. */
export const openLive = store<string[]>([]);
export const foldLive = (key: string, open: boolean) => openLive.set([...openLive.get().filter((each) => each !== key), ...(open ? [key] : [])]);

/** Hides a live folder that shows by itself in `space`, or shows it again. */
export const hideLive = (space: ListedSpace, kind: Live["kind"], hidden: boolean) =>
  editSpace(space.mac, space.id, { hidden_live: [...(space.hidden_live ?? []).filter((each) => each !== kind), ...(hidden ? [kind] : [])] });

export async function orderSpaces(mac: string, ids: string[]): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["space", "order", ...ids], "Couldn't reorder spaces");
}

export async function deleteSpace(mac: string, id: string, fallbackKey: string): Promise<boolean> {
  haptic.warning();
  const ok = await sendSpaceCmd(mac, ["space", "delete", id], "Couldn't delete space");
  if (ok && activeSpace.get() === `${mac}:${id}`) activeSpace.set(fallbackKey);
  return ok;
}

export async function putProjectInSpace(mac: string, projectId: string, spaceId: string): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["space", "put", spaceId, "project", projectId], "Couldn't move project");
}

export async function putChatInSpace(mac: string, chatId: string, spaceId: string): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["space", "put", spaceId, "chat", chatId], "Couldn't move chat");
}

export async function addFolder(mac: string, name: string, spot: FolderSpot, chats: string[] = []): Promise<boolean> {
  haptic.light();
  const payload = { id: newFolderId(), name: name.trim() || "Folder", ...spot };
  return sendSpaceCmd(mac, ["folder", "add", JSON.stringify(payload), ...chats], "Couldn't create folder");
}

export async function editFolder(mac: string, id: string, patch: { name?: string; open?: boolean; pinned?: number | null }): Promise<boolean> {
  haptic.select();
  return shownTill(showSpaces(mac, "folders", id, patch), sendSpaceCmd(mac, ["folder", "edit", id, JSON.stringify(patch)], "Couldn't update folder"));
}

export async function deleteFolder(mac: string, id: string): Promise<boolean> {
  haptic.warning();
  return sendSpaceCmd(mac, ["folder", "delete", id], "Couldn't delete folder");
}

export async function putChatInFolder(mac: string, chatId: string, folderId: string | null): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["folder", "put", folderId ?? "--out", chatId], "Couldn't move chat");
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
    { label: "Delete folder", icon: "Trash", destructive: true, cut: true, run: () => void deleteFolder(folder.mac, folder.id) },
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
