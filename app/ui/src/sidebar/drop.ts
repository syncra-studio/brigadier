import { type CSSProperties, type DragEvent, useEffect, useRef, useState } from "react";

import { view } from "../daemon";
import { store } from "../onboarding/api";
import { pinProject } from "../projects/projects";
import { pin, place } from "./actions";
import type { Entry } from "./folders";
import { held, PIN_DRAG, ROW_DRAG } from "./row";
import { grab, land } from "./motion";
import { editFolder, moveFolder, putInFolder, splitsNow } from "./spaces";
import type { SessionRow } from "./words";
import { chatInFront } from "../shell/tab-strip";
import { reorder } from "../splits/arrange";
import { canSplit, join, rectOf, splitOf, takeOut } from "../splits/layout";
import { heldLabel } from "./held";
import { blocksOf, chatOf, chatsOf, isGroup, panesOf, type Split, SPLIT_FULL, SPLIT_MOST } from "../../../shared/splits";
import type { Folder } from "../../../shared/spaces";

/*
 * Where a dragged row drops within the space showing: among the pinned (`pinned`) it's pinned there, in a list it's placed
 * there, unpinned (iKtFT); a line shows where. A list takes the rows `takes` says (a group its project's, the loose list
 * those without one, a folder those it may hold), else only its own: the Inbox's sections keep theirs. A space's folders
 * (the zones "folders" and "folders:live", its kept live ones) and what's in one (`level`) take folders too: held over a folder's middle, the folder lights and
 * takes what drops; at its top or bottom, the line goes beside it, for a chat only inside a folder. The pinned take a
 * space's projects and folders as well, and the groups below anything pinned back, unpinned, to its own place, and what's
 * in a folder out of it (its list may be closed, or gone while all it held is elsewhere). A group (`split`) takes any
 * chat that can stand in one while it has room, its order the layout's; let go in any other list, a chat leaves its group.
 */

// A drag's place, else the last send; pinned chats by their pin, which a drag sets too.
import { needsYou } from "../../../shared/rows";
import { placeOf, SECTIONS, type SideRow } from "../../../shared/sidebar";
export { byLastSend, byPin, placeOf } from "../../../shared/sidebar";

/** What a dragged folder carries: its id, let go in a level of its own list. */
export const FOLDER_DRAG = "application/x-brigadier-folder";
/** The folder being dragged, which a drag's own data won't tell until it drops. `autoSpace` is set for the auto Pull requests folder. */
export const heldFolder = { id: "", space: "", project: null as string | null, parent: null as string | null, place: 0, pinned: false, autoSpace: "" };
/** What a dragged project carries: its id, let go on a space's foot icon to move there, in the pinned to pin it, out to unpin it. */
export const PROJECT_DRAG = "application/x-brigadier-project";
/** The project being dragged, which a drag's own data won't tell until it drops. */
export const heldProject = { id: "", name: "", space: "", pinned: false };
/** The folder a drop would go into, lit. */
export const litFolder = store<string | null>(null);

type Item = { id: string; key: number };

// A drag's end as the page sees it: let go anywhere, or, when its source went mid-drag and its dragend with it, the
// next plain mouse or key event (none comes while a drag lasts).
const ENDS = ["drop", "dragend", "mousemove", "mousedown", "keydown"] as const;

/** While `on`, calls `done` once the drag ends however it ends, after whatever its drop does. */
export function useDragEnd(on: boolean, done: () => void): void {
  const latest = useRef(done);
  latest.current = done;
  useEffect(() => {
    if (!on) return;
    const end = () => setTimeout(() => latest.current());
    for (const each of ENDS) window.addEventListener(each, end, true);
    return () => {
      for (const each of ENDS) window.removeEventListener(each, end, true);
    };
  }, [on]);
}

/** The key that sorts what's dropped `before` the item of that id (null: last) among `items`, sorted high first. */
function keyAt(items: Item[], before: string | null) {
  const at = before === null ? items.length : items.findIndex((each) => each.id === before);
  const above = items[at - 1]?.key;
  const below = items[at]?.key;
  if (above === undefined) return Math.max(Date.now(), (below ?? 0) + 1);
  // Last: a day below, so later drops between have room.
  return below === undefined ? above - 86_400_000 : Math.floor((above + below) / 2);
}

/** A level of a space's list: what's in `parent`, or (null) its folders or a group's chats. */
export type Level = { parent: Folder | null; entries: Entry[]; space: string };
export type DropZone = (zone: string, rows: SessionRow[], pinning: boolean, takes?: (row: SessionRow) => boolean, level?: Level, pinned?: Item[], split?: Split) => object;

/** The group a chat stands in. */
const groupOf = (id: string) => splitsNow().find((each) => isGroup(each) && chatsOf(each).includes(id));

/** Takes a chat let go elsewhere out of its group. */
export function leaveGroup(id: string): void {
  const group = groupOf(id);
  if (group) takeOut(group, id, chatInFront());
}

/** Whether a group has no room for a chat and its tabs that come along. */
function fullFor(split: Split, id: string): boolean {
  const own = splitOf(splitsNow(), id);
  if (own?.id === split.id) return false;
  const parts = own ? panesOf(own.layout).filter((each) => chatOf(each) === id).length : 1;
  return panesOf(split.layout).length + parts > SPLIT_MOST;
}

/** Puts a chat in a group `before` one of its chats (null: last): one of its own moves, any other comes in at that chat's side. */
function putInGroup(split: Split, id: string, before: string | null): void {
  const chats = chatsOf(split);
  const others = chats.filter((each) => each !== id);
  const at = before === null ? others.length : others.indexOf(before);
  if (others.length < chats.length) {
    const next = others.toSpliced(at, 0, id);
    if (next.join() !== chats.join()) reorder(split, next);
    return;
  }
  // Along that chat's own panes, so they stay together, else along its pane's longer side.
  const block = blocksOf(split.layout)[Math.min(at, chats.length - 1)]!;
  const beside = chatOf(panesOf(block)[0]!);
  const { w, h } = rectOf(split.layout, beside);
  const across = typeof block === "string" ? w >= h : block.dir === "row";
  join(splitsNow(), split.space, id, beside, { beside, side: before === null ? (across ? "right" : "bottom") : across ? "left" : "top" });
}

// A folder's row: its top 22% puts the line above it, its bottom 21% below it (into it when open), the rest drops in (Arc's).
const INTO = [0.22, 0.79] as const;

/** The props that make a list a drop zone, for the rows of the space showing (`all`). */
export function useDropZones(all: SessionRow[]): DropZone {
  // The list a dragged row would drop in, the row it goes before (null: last), and where its line draws; or the folder it'd go in.
  const [drop, setDrop] = useState<{ zone: string; before: string | null; y: number; into?: string } | null>(null);
  const show = (next: typeof drop) => {
    // A tap on the trackpad at each new place it would drop.
    if (next && (drop?.zone !== next.zone || drop.before !== next.before || drop.into !== next.into)) window.brigadier?.haptic("generic");
    if (next?.zone !== drop?.zone || next?.before !== drop?.before || next?.y !== drop?.y || next?.into !== drop?.into) setDrop(next);
    if (litFolder.get() !== (next?.into ?? null)) litFolder.set(next?.into ?? null);
  };
  useDragEnd(drop !== null, () => show(null));
  return (zone, rows, pinning, takes, level, pinned, split) => {
    const items: Item[] = pinned
      ? pinned
      : level
        ? level.entries.map((each) => (each.row ? { id: each.row.id, key: placeOf(each.row) } : { id: each.folder.id, key: each.folder.place }))
        : rows.map((each) => ({ id: each.id, key: pinning ? each.pinned! : placeOf(each) }));
    const folderAt = (id: string | undefined) => level?.entries.find((each) => each.folder?.id === id)?.folder;
    // What's held, if this list takes it: a chat; among a space's pinned, a project or folder; on the groups, a pinned
    // one, or a folder in another; among folders or in one, a folder of the same space and not this one's own. Folders
    // only nest inside folders with the same project scope, so project-bound folders keep their project and loose chats
    // never fall out.
    const taken = (event: DragEvent<HTMLElement>) => {
      const types = event.dataTransfer.types;
      // A favorite comes into a group as its chat does.
      if (split && types.includes(PIN_DRAG)) return canSplit(view.rows?.find((each) => each.id === held.id)) ? held.id : null;
      if (types.includes(ROW_DRAG)) {
        const row: (SessionRow & Pick<SideRow, "stands">) | undefined = all.find((each) => each.id === held.id);
        // A grouped chat has no list of its own while it's in there: the Inbox's section it'd be in takes it, as `lay` sorts them.
        const mark = row?.stands === undefined ? row?.mark : row.stands;
        const section = mark && needsYou({ mark }) ? SECTIONS.needs : mark === "working" ? SECTIONS.working : SECTIONS.quiet;
        const its = row && zone === section && !row.pinned && !row.within;
        return row && ((takes ? takes(row) : rows.includes(row)) || ((its || zone === "groups") && groupOf(row.id))) ? row.id : null;
      }
      if (types.includes(PROJECT_DRAG)) return (pinned && takes) || (zone === "groups" && heldProject.pinned) ? heldProject.id : null;
      if (types.includes(FOLDER_DRAG) && !heldFolder.autoSpace && ((pinned && takes) || (zone === "groups" && (heldFolder.pinned || heldFolder.parent)))) return heldFolder.id;
      const inside = event.currentTarget.closest(`[data-folder-id="${CSS.escape(heldFolder.id)}"]`);
      const fits = level?.parent ? level.parent.project === heldFolder.project : zone.startsWith("folders");
      return level && fits && types.includes(FOLDER_DRAG) && !heldFolder.autoSpace && heldFolder.space === level.space && !inside ? heldFolder.id : null;
    };
    return {
      "data-drop": (drop?.zone === zone && !drop.into) || undefined,
      style: (drop?.zone === zone ? { "--drop-y": `${drop.y}px` } : undefined) as CSSProperties | undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        const id = taken(event);
        if (!id) return;
        // The innermost level takes it.
        event.stopPropagation();
        // Over itself there's nowhere to go: no line, and let go it flies back.
        if (grab.el?.contains(event.target as Node)) return show(null);
        if (split && fullFor(split, id)) return heldLabel.set(SPLIT_FULL);
        const row = event.dataTransfer.types.includes(ROW_DRAG) ? all.find((each) => each.id === id) : undefined;
        // A chat goes in one of the space's folders, never between them.
        const among = row && zone.startsWith("folders");
        const head = (event.target as Element).closest<HTMLElement>("[data-folder-head]");
        const folder = head?.parentElement;
        const into = folder?.parentElement === event.currentTarget && folder.dataset.live === undefined ? folderAt(folder.dataset.folderId) : undefined;
        if (head && into && into.id !== id && (row ? into.project === null || into.project === row.project : heldFolder.project === into.project)) {
          const box = head.getBoundingClientRect();
          const at = (event.clientY - box.top) / box.height;
          if (among || (at > INTO[0] && (at < INTO[1] || head.querySelector("[aria-expanded=true]")))) {
            event.preventDefault();
            return show({ zone, before: null, y: 0, into: into.id });
          }
        }
        if (among) return show(null);
        event.preventDefault();
        const children = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-row-id], :scope > [data-folder-id], :scope > [data-group-id]")];
        // A folder or group by its own row, not what's open under it.
        const next = children.find((each) => {
          const box = (each.dataset.rowId ? each : each.firstElementChild!).getBoundingClientRect();
          return box.top + box.height / 2 > event.clientY;
        });
        const last = children.at(-1);
        const y = next ? next.offsetTop : last ? last.offsetTop + last.offsetHeight : 0;
        show({ zone, before: next ? (next.dataset.rowId ?? next.dataset.folderId ?? next.dataset.groupId!) : null, y });
      },
      onDragLeave: (event: DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        if (split) heldLabel.set(null);
        if (drop?.zone === zone) show(null);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!drop || drop.zone !== zone) return;
        // A favorite let go in a group stops being one, as anywhere in the list (pinOut).
        if (split && event.dataTransfer.types.includes(PIN_DRAG)) return show(null), putInGroup(split, held.id, drop.before);
        event.stopPropagation();
        show(null);
        const project = event.dataTransfer.getData(PROJECT_DRAG);
        const id = event.dataTransfer.getData(ROW_DRAG) || project || event.dataTransfer.getData(FOLDER_DRAG);
        const dropped = all.find((each) => each.id === id);
        const list = event.currentTarget;
        const key = CSS.escape(id);
        land(() => list.querySelector<HTMLElement>(`[data-row-id="${key}"], [data-folder-id="${key}"], [data-group-id="${key}"]`), event);
        if (split) return dropped && drop.before !== id && putInGroup(split, id, drop.before);
        if (dropped) leaveGroup(id);
        if (zone === "groups") {
          if (dropped) void (dropped.pinned ? pin(dropped, false) : dropped.within && putInFolder(null, [id]));
          else if (project) void pinProject(view.projects!.find((each) => each.id === project)!, false);
          else if (heldFolder.pinned) void editFolder(id, { pinned: null });
          else void moveFolder(id, { space: heldFolder.space, project: heldFolder.project, parent: null, place: heldFolder.place });
          return;
        }
        if (!id || drop.before === id) return;
        const others = items.filter((each) => each.id !== id);
        const from = items.findIndex((each) => each.id === id);
        if (!drop.into && from !== -1 && others[from]?.id === (drop.before ?? undefined)) return;
        const at = keyAt(others, drop.before);
        if (pinning && !dropped) {
          if (project) return void pinProject(view.projects!.find((each) => each.id === project)!, true, at);
          return void editFolder(id, { pinned: at });
        }
        if (!dropped) {
          // A folder: into the one lit, keeping its place, or to the line in this level; at the top it stays tied to its project.
          const to = drop.into ? folderAt(drop.into) : level?.parent;
          if (level) void moveFolder(id, { space: level.space, project: to ? to.project : heldFolder.project, parent: to?.id ?? null, place: drop.into ? heldFolder.place : at });
          if (level && heldFolder.pinned) void editFolder(id, { pinned: null });
          return;
        }
        if (pinning) return pin(dropped, true, at);
        if (takes && dropped.pinned) pin(dropped, false);
        const to = drop.into ?? level?.parent?.id ?? null;
        if (level && (drop.into || from === -1) && (dropped.within ?? null) !== to) void putInFolder(to, [dropped.id]);
        if (!drop.into) place(dropped, at);
      },
    };
  };
}
