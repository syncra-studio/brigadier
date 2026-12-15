// Mobile Space & Folder mutations matching desktop app/ui/src/sidebar/spaces.ts.
import { failure } from "../../../app/shared/session/run";
import { type FolderSpot, newFolderId, newSpaceId, type Space } from "../../../app/shared/spaces";
import { store } from "../../../app/shared/store";
import { askText } from "../ask";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { signed } from "../act/act";
import { focus } from "../link";
import type { Listed, ListedFolder, ListedProject, ListedSpace } from "../mac/mac";
import { type Choice, noted } from "./actions";
import { activeSpace, INBOX_SPACE } from "./ground";

export type SpaceSheetReq =
  | { mode: "menu"; space: ListedSpace }
  | { mode: "look"; space: ListedSpace }
  | { mode: "create"; mac: string; initialProjects?: string[] };

/** Opens the Space options, look editor, or create-space sheet from header pill, dock, or row menus. */
export const spaceSheetAsk = store<SpaceSheetReq | null>(null);

async function sendSpaceCmd(mac: string, args: string[], failLabel: string): Promise<boolean> {
  try {
    const reply = await forMac(mac).run(args);
    if (reply.ok) return true;
    noted.set(`${failLabel}: ${failure(reply)}`);
    return false;
  } catch (err) {
    noted.set(`${failLabel}: ${err instanceof Error ? err.message : "failed"}`);
    return false;
  }
}

export async function addSpace(mac: string, space: Omit<Space, "id"> & { id?: string }, projects: string[] = []): Promise<string | null> {
  const id = space.id ?? newSpaceId();
  const payload: Space = { id, name: space.name.trim() || "Space", icon: space.icon ?? null, colour: space.colour ?? null, intensity: space.intensity ?? null };
  haptic.light();
  const ok = await sendSpaceCmd(mac, ["space", "add", JSON.stringify(payload), ...projects], "Couldn't create space");
  if (!ok) return null;
  activeSpace.set(`${mac}:${id}`);
  return id;
}

export async function editSpace(mac: string, id: string, patch: Partial<Pick<Space, "name" | "icon" | "colour" | "intensity" | "folded">>): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["space", "edit", id, JSON.stringify(patch)], "Couldn't update space");
}

export async function orderSpaces(mac: string, ids: string[]): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["space", "order", ...ids], "Couldn't reorder spaces");
}

export async function deleteSpace(mac: string, id: string, fallbackKey = INBOX_SPACE): Promise<boolean> {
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
  return sendSpaceCmd(mac, ["folder", "edit", id, JSON.stringify(patch)], "Couldn't update folder");
}

export async function deleteFolder(mac: string, id: string): Promise<boolean> {
  haptic.warning();
  return sendSpaceCmd(mac, ["folder", "delete", id], "Couldn't delete folder");
}

export async function putChatInFolder(mac: string, chatId: string, folderId: string | null): Promise<boolean> {
  haptic.select();
  return sendSpaceCmd(mac, ["folder", "put", folderId ?? "--out", chatId], "Couldn't move chat");
}

export async function toggleProjectPin(project: ListedProject): Promise<boolean> {
  haptic.select();
  focus(project.mac);
  const args = project.pinned ? ["projects", "pin", project.id, "--off"] : ["projects", "pin", project.id];
  const reply = await signed(args);
  if (!reply || !reply.ok) {
    if (reply) noted.set(`Couldn't ${project.pinned ? "unpin" : "pin"} project: ${failure(reply)}`);
    return false;
  }
  return true;
}

export function nextSpaceColour(spaces: readonly Space[]): number {
  const used = new Set(spaces.map((s) => s.colour).filter((c): c is number => typeof c === "number"));
  for (let i = 0; i < 10; i++) if (!used.has(i)) return i;
  return spaces.length % 10;
}

/** Space & folder choices added to a Project row's long-press menu (desktop sidebar/project-row.tsx + space-menu.tsx). */
export function projectSpaceChoices(project: ListedProject, spaces: readonly ListedSpace[]): Choice[] {
  const sameMac = spaces.filter((s) => s.mac === project.mac);
  const currentId = project.space ?? sameMac[0]?.id;
  const others = sameMac.filter((s) => s.id !== currentId);
  const moveSub: Choice[] = [
    ...others.map((s): Choice => ({ label: s.name, icon: "arrow.right", run: () => void putProjectInSpace(project.mac, project.id, s.id) })),
    { label: "New space", icon: "plus", cut: others.length > 0, run: () => spaceSheetAsk.set({ mode: "create", mac: project.mac, initialProjects: [project.id] }) },
  ];
  return [
    { label: project.pinned ? "Unpin project" : "Pin project", icon: project.pinned ? "pin.slash" : "pin", run: () => void toggleProjectPin(project) },
    { label: "New folder", icon: "folder.badge.plus", run: () => void askText("New folder", "", { confirm: "Create" }).then((name) => name?.trim() && void addFolder(project.mac, name, { space: currentId ?? "main", project: project.id, parent: null, place: Date.now() })) },
    { label: "Move to space", icon: "arrow.right.square", run: () => {}, sub: moveSub },
  ];
}

/** Folder row's long-press menu (desktop sidebar/folders.tsx): Rename, Pin/Unpin, Delete. */
export function folderChoices(folder: ListedFolder): Choice[] {
  return [
    { label: "Rename folder", icon: "pencil", run: () => void askText("Rename folder", folder.name, { confirm: "Rename" }).then((name) => name?.trim() && name.trim() !== folder.name && void editFolder(folder.mac, folder.id, { name: name.trim() })) },
    { label: folder.pinned ? "Unpin folder" : "Pin folder", icon: folder.pinned ? "pin.slash" : "pin", run: () => void editFolder(folder.mac, folder.id, { pinned: folder.pinned ? null : Date.now() }) },
    { label: "Delete folder", icon: "trash", destructive: true, cut: true, run: () => void deleteFolder(folder.mac, folder.id) },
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
        icon: "arrow.right.square",
        run: () => {},
        sub: others.map((s): Choice => ({ label: s.name, icon: "arrow.right", run: () => void putChatInSpace(row.mac, row.id, s.id) })),
      });
    }
  }
  const eligibleFolders = folders.filter((f) => f.mac === row.mac && (row.project ? f.project === row.project : !f.project && f.space === rowSpaceId));
  if (eligibleFolders.length || row.within) {
    const sub: Choice[] = [
      ...eligibleFolders.filter((f) => f.id !== row.within).map((f): Choice => ({ label: f.name, icon: "folder", run: () => void putChatInFolder(row.mac, row.id, f.id) })),
      ...(row.within ? [{ label: "Remove from folder", icon: "folder.badge.minus", cut: eligibleFolders.length > 1, run: () => void putChatInFolder(row.mac, row.id, null) }] : []),
    ];
    if (sub.length) out.push({ label: "Move to folder", icon: "folder", run: () => {}, sub });
  }
  return out;
}
