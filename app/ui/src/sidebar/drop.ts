import { type CSSProperties, type DragEvent, useEffect, useRef, useState } from "react";

import { view } from "../daemon";
import { pinProject } from "../projects/projects";
import { pin, place } from "./actions";
import type { FolderEntry } from "./folders";
import { held, PIN_DRAG, ROW_DRAG } from "./row";
import { grab, land } from "./motion";
import { editFolder, moveFolder, splitsNow } from "./spaces";
import type { SessionRow } from "./words";
import { chatInFront } from "../shell/tab-strip";
import { reorder } from "../splits/arrange";
import { canSplit, join, rectOf, splitOf, takeOut } from "../splits/layout";
import { heldLabel } from "./held";
import { blocksOf, chatOf, chatsOf, isGroup, panesOf, type Split, SPLIT_FULL, SPLIT_MOST } from "../../../shared/splits";

/*
 * Where a dragged row drops within the space showing: among the pinned (`pinned`) it's pinned there, in a list it's placed
 * there, unpinned (iKtFT); a line shows where. A list takes the rows `takes` says (a group its project's, the loose list
 * those without one), else only its own: the Inbox's sections keep theirs. A space's kept live folders (`folders`) take
 * folders only. The pinned take a space's projects and folders as well, and the groups below anything pinned back,
 * unpinned, to its own place. A group (`split`) takes any chat that can stand in one while it has room, its order the
 * layout's; let go in any other list, a chat leaves its group.
 */

// A drag's place, else the last send; pinned chats by their pin, which a drag sets too.
import { needsYou } from "../../../shared/rows";
import { placeOf, SECTIONS, type SideRow } from "../../../shared/sidebar";
export { byLastSend, byPin, placeOf } from "../../../shared/sidebar";

/** What a dragged folder carries: its id, let go among its space's folders or the pinned. */
export const FOLDER_DRAG = "application/x-brigadier-folder";
/** The folder being dragged, which a drag's own data won't tell until it drops. `autoSpace` is set for the auto Pull requests folder. */
export const heldFolder = { id: "", space: "", project: null as string | null, pinned: false, autoSpace: "" };
/** What a dragged project carries: its id, let go on a space's foot icon to move there, in the pinned to pin it, out to unpin it. */
export const PROJECT_DRAG = "application/x-brigadier-project";
/** The project being dragged, which a drag's own data won't tell until it drops. */
export const heldProject = { id: "", name: "", space: "", pinned: false };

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

export type DropZone = (zone: string, rows: SessionRow[], pinning: boolean, takes?: (row: SessionRow) => boolean, folders?: { entries: FolderEntry[]; space: string }, pinned?: Item[], split?: Split) => object;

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

/** The props that make a list a drop zone, for the rows of the space showing (`all`). */
export function useDropZones(all: SessionRow[]): DropZone {
  // The list a dragged row would drop in, the row it goes before (null: last), and where its line draws.
  const [drop, setDrop] = useState<{ zone: string; before: string | null; y: number } | null>(null);
  const show = (next: typeof drop) => {
    // A tap on the trackpad at each new place it would drop.
    if (next && (drop?.zone !== next.zone || drop.before !== next.before)) window.brigadier?.haptic("generic");
    if (next?.zone !== drop?.zone || next?.before !== drop?.before || next?.y !== drop?.y) setDrop(next);
  };
  useDragEnd(drop !== null, () => show(null));
  return (zone, rows, pinning, takes, folders, pinned, split) => {
    const items: Item[] = pinned
      ? pinned
      : folders
        ? folders.entries.map(({ folder }) => ({ id: folder.id, key: folder.place }))
        : rows.map((each) => ({ id: each.id, key: pinning ? each.pinned! : placeOf(each) }));
    // What's held, if this list takes it: a chat; among a space's pinned, a project or folder; on the groups, a pinned
    // one; among its folders, a folder of the same space.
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
      if (!types.includes(FOLDER_DRAG) || heldFolder.autoSpace) return null;
      return (pinned && takes) || (zone === "groups" && heldFolder.pinned) || folders?.space === heldFolder.space ? heldFolder.id : null;
    };
    return {
      "data-drop": drop?.zone === zone || undefined,
      style: (drop?.zone === zone ? { "--drop-y": `${drop.y}px` } : undefined) as CSSProperties | undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        const id = taken(event);
        if (!id) return;
        // The innermost list takes it.
        event.stopPropagation();
        // Over itself there's nowhere to go: no line, and let go it flies back.
        if (grab.el?.contains(event.target as Node)) return show(null);
        if (split && fullFor(split, id)) return heldLabel.set(SPLIT_FULL);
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
          if (dropped) void (dropped.pinned && pin(dropped, false));
          else if (project) void pinProject(view.projects!.find((each) => each.id === project)!, false);
          else void editFolder(id, { pinned: null });
          return;
        }
        if (!id || drop.before === id) return;
        const others = items.filter((each) => each.id !== id);
        const from = items.findIndex((each) => each.id === id);
        if (from !== -1 && others[from]?.id === (drop.before ?? undefined)) return;
        const at = keyAt(others, drop.before);
        if (pinning && !dropped) {
          if (project) return void pinProject(view.projects!.find((each) => each.id === project)!, true, at);
          return void editFolder(id, { pinned: at });
        }
        if (!dropped) {
          if (folders) void moveFolder(id, { space: folders.space, project: heldFolder.project, place: at });
          if (folders && heldFolder.pinned) void editFolder(id, { pinned: null });
          return;
        }
        if (pinning) return pin(dropped, true, at);
        if (takes && dropped.pinned) pin(dropped, false);
        place(dropped, at);
      },
    };
  };
}
