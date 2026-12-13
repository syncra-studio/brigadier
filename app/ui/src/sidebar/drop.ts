import { type CSSProperties, type DragEvent, useState } from "react";

import { pin, place } from "./actions";
import { held, ROW_DRAG } from "./row";
import type { SessionRow } from "./words";

/*
 * Where a dragged row drops within the space showing: among the favourites it's pinned there, in a list it's placed
 * there, unpinned (iKtFT); a line shows where. A list takes the rows `takes` says (a group its project's, the loose list
 * those without one), else only its own: the Inbox's sections keep theirs.
 */

// A drag's place, else the last send; favourites by their pin, which a drag sets too.
export const placeOf = (row: SessionRow) => row.placed ?? row.sent;
export const byLastSend = (a: SessionRow, b: SessionRow) => placeOf(b) - placeOf(a) || b.id.localeCompare(a.id);
export const byPin = (a: SessionRow, b: SessionRow) => b.pinned! - a.pinned! || byLastSend(a, b);

/** The key that sorts a row dropped `before` the row of that id (null: last) among `rows`, sorted by `keyOf` high first. */
function keyAt(rows: SessionRow[], before: string | null, keyOf: (row: SessionRow) => number) {
  const at = before === null ? rows.length : rows.findIndex((each) => each.id === before);
  const above = rows[at - 1] && keyOf(rows[at - 1]!);
  const below = rows[at] && keyOf(rows[at]!);
  if (above === undefined) return Math.max(Date.now(), (below ?? 0) + 1);
  // Last: a day below, so later drops between have room.
  return below === undefined ? above - 86_400_000 : Math.floor((above + below) / 2);
}

export type DropZone = (zone: string, rows: SessionRow[], pinning: boolean, takes?: (row: SessionRow) => boolean) => object;

/** The props that make a list a drop zone, for the rows of the space showing (`all`). */
export function useDropZones(all: SessionRow[]): DropZone {
  // The list a dragged row would drop in, the row it goes before (null: last), and where its line draws.
  const [drop, setDrop] = useState<{ zone: string; before: string | null; y: number } | null>(null);
  return (zone, rows, pinning, takes) => ({
    "data-drop": drop?.zone === zone || undefined,
    style: (drop?.zone === zone ? { "--drop-y": `${drop.y}px` } : undefined) as CSSProperties | undefined,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      const row = all.find((each) => each.id === held.id);
      if (!event.dataTransfer.types.includes(ROW_DRAG) || !row || !(takes ? takes(row) : rows.includes(row))) return;
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-row-id]")];
      const next = items.find((each) => each.getBoundingClientRect().top + each.offsetHeight / 2 > event.clientY);
      const last = items.at(-1);
      const y = next ? next.offsetTop : last ? last.offsetTop + last.offsetHeight : 0;
      const before = next?.dataset.rowId ?? null;
      // A tap on the trackpad at each new place it would drop.
      if (drop?.zone !== zone || drop.before !== before) window.brigadier?.haptic("generic");
      if (drop?.zone !== zone || drop.before !== before || drop.y !== y) setDrop({ zone, before, y });
    },
    onDragLeave: (event: DragEvent) => !event.currentTarget.contains(event.relatedTarget as Node) && setDrop(null),
    onDrop: (event: DragEvent) => {
      setDrop(null);
      const dropped = all.find((each) => each.id === event.dataTransfer.getData(ROW_DRAG));
      if (!dropped || !drop) return;
      const others = rows.filter((each) => each.id !== dropped.id);
      const from = rows.indexOf(dropped);
      if (drop.before === dropped.id || (from !== -1 && others[from]?.id === (drop.before ?? undefined))) return;
      const at = keyAt(others, drop.before, pinning ? (each) => each.pinned! : placeOf);
      if (pinning) return pin(dropped, true, at);
      if (takes && dropped.pinned) pin(dropped, false);
      place(dropped, at);
    },
  });
}
