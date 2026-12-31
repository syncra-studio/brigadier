import { store } from "../onboarding/api";
import type { Row } from "../daemon";
import { change } from "../sidebar/spaces";
import { keepIn, newSplitId, type Split, SPLIT_MOST, splitCommands } from "../../../shared/splits";
import { SIDEBAR_WORDS } from "../../../shared/words";

/*
 * Two to four chats side by side in the main area (shared/splits.ts), each with its own tabs. The hash is the one last
 * used, `#thread/<id>` as for a chat on its own, and what the window's own parts act on; a saved split with that chat in
 * it is the split on screen. Only its chats' panes are drawn: one filling the main area hides the others, and one taken
 * out unmounts.
 */

/** The split whose chat last used fills the main area, the others hidden behind it. */
export const filled = store<string | null>(null);
/** The row dragged over the main area, and where it would land. */
export const aim = store<{ id: string; spot: Spot } | null>(null);
/** The chat last used in each split, which opening it goes back to: this run of the app's. */
const lastIn = new Map<string, string>();
export const used = (split: Split, id: string) => void lastIn.set(split.id, id);

export type Cols = string[][];
/** Among the columns, as one of its own (`row` null), or in column `col` above or below the chat there. */
export type Spot = { col: number; row: number | null };
export type Rect = { x: number; y: number; w: number; h: number };
/** Stands for what's dragged, where it would land. */
export const SLOT = "";

export const splitOf = (splits: readonly Split[], id: string | null): Split | undefined => splits.find((each) => each.cols.some((col) => col.includes(id!)));
export const isFull = (split: Split | undefined): boolean => (split?.cols.flat().length ?? 0) >= SPLIT_MOST;
/** Whether a chat can stand in one at all: not an archived one, a worker's, a note's or one still making a schedule. */
export const canSplit = <R extends Partial<Pick<Row, "archived" | "worker" | "noteChat" | "scheduling">>>(row: R | undefined): row is R => Boolean(row && !row.archived && !row.worker && !row.noteChat && !row.scheduling);
export const titleOf = (row: Pick<Row, "title">): string => row.title || SIDEBAR_WORDS.untitled;
export const goTo = (id: string) => void (window.location.hash = `#thread/${encodeURIComponent(id)}`);

export const place = (cols: Cols, id: string, { col, row }: Spot): Cols => (row === null ? cols.toSpliced(col, 0, [id]) : cols.map((each, at) => (at === col ? each.toSpliced(row, 0, id) : each)));

/** Where one more goes when it's picked, not dragged: beside a lone one, then under the right one, then the left. */
const roomIn = (cols: Cols): Spot | null => {
  if (cols.length < 2) return { col: cols.length, row: null };
  const col = cols[1]!.length === 1 ? 1 : cols[0]!.length === 1 ? 0 : -1;
  return col < 0 ? null : { col, row: 1 };
};

/** Where one let go at `x`, `y` (0 to 1) of the main area lands among `cols`, whose left one is `share` wide; null: full. */
export function spotAt(cols: Cols, share: number, x: number, y: number): Spot | null {
  if (cols.length < 2) return { col: x < 0.5 ? 0 : 1, row: null };
  const near = x * 1000 < share ? 0 : 1;
  const col = cols[near]!.length === 1 ? near : 1 - near;
  return cols[col]!.length === 1 ? { col, row: y < 0.5 ? 0 : 1 } : null;
}

/** `split` with `cols`: its sizes stay where the same chats still share the room. */
export const laid = (split: Split, cols: Cols): Split => ({
  ...split,
  cols,
  share: cols.length === split.cols.length ? split.share : 500,
  tops: [0, 1].map((at) => (cols[at]?.join() === split.cols[at]?.join() ? (split.tops[at] ?? null) : null)) as Split["tops"],
});

/** Chat `id`'s part of the main area, each number 0 to 1. */
export function rectOf({ cols, share, tops }: Split, id: string): Rect {
  const at = cols.findIndex((col) => col.includes(id));
  const col = cols[at];
  if (!col) return { x: 0, y: 0, w: 1, h: 1 };
  const left = cols.length < 2 ? 1 : share / 1000;
  const top = col.length < 2 ? 1 : (tops[at] ?? 500) / 1000;
  const low = col.indexOf(id) > 0;
  return { x: at ? left : 0, y: low ? top : 0, w: at ? 1 - left : left, h: low ? 1 - top : top };
}

/** `split` as it would be with chat `id` dropped at `spot`, SLOT in its place. */
export const making = (split: Split, id: string, spot: Spot): Split => laid(split, place(keepIn(split.cols, (each) => each !== id), SLOT, spot));

const save = (split: Split) => void change(...splitCommands.put(split), "Couldn't change the split");

/** Chat `id` beside `beside`, in its split or a new one of `space`: at `spot`, else where there's room. It's the one in front then. */
export function join(splits: readonly Split[], space: string, id: string, beside: string, spot?: Spot): void {
  const into = splitOf(splits, beside);
  const base = into ? keepIn(into.cols, (each) => each !== id) : [[beside]];
  const to = spot ?? roomIn(base);
  if (!to) return;
  const cols = place(base, id, to);
  save(into ? laid(into, cols) : { id: newSplitId(), name: null, space, cols, share: 500, tops: [null, null] });
  filled.set(null);
  goTo(id);
}

/** Takes chat `id` out: it stays in the sidebar on its own, and a split with one left is gone. */
export function takeOut(split: Split, id: string, front: string | null): void {
  const cols = keepIn(split.cols, (each) => each !== id);
  const left = cols.flat();
  if (left.length > 1) save(laid(split, cols));
  else separate(split);
  if (filled.get() === split.id) filled.set(null);
  if (front === id && left[0]) goTo(left[0]);
}

export const separate = (split: Split) => void change(...splitCommands.delete(split.id), "Couldn't separate the split");
export const rename = (split: Split, name: string) => (name.trim() || null) !== split.name && save({ ...split, name: name.trim() || null });
export const resize = (split: Split, sizes: Partial<Pick<Split, "share" | "tops">>) => save({ ...split, ...sizes });

/** The chats on screen, a space between: every one of the open one's split, or `front`, the only one. */
export function useOnScreen(split: Split | undefined, front: string | null): string {
  const full = filled.use();
  return split && full !== split.id ? split.cols.flat().join(" ") : (front ?? "");
}

/** Shows the split side by side again, on the chat last used in it. */
export function openSplit(split: Split): void {
  const ids = split.cols.flat();
  const last = lastIn.get(split.id);
  filled.set(null);
  goTo(last && ids.includes(last) ? last : ids[0]!);
}

/** One chat of the split over the whole main area, or back beside the others. */
export function fill(split: Split, id: string, on: boolean): void {
  filled.set(on ? split.id : null);
  goTo(id);
}
