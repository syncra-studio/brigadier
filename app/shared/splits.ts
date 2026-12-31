// Splits: two to four chats of one space shown side by side in the main area, in one or two columns of one or two.
// Rust keeps them in `spaces.json` with the spaces (core's spaces/splits.rs) and pushes them whole, as `splits`, in the
// list frames. A chat is in one split at most; one deleted, archived or moved to another space leaves it, and a split
// with one chat left is gone. The phone shows such chats as plain ones.
import type { SpaceCommand } from "./spaces";

export type Split = {
  id: string;
  /** The user's own name; null: its chats' titles. */
  name: string | null;
  /** Its chats' space, given by Rust. */
  space: string;
  /** Its chats by column, the left one first, each from the top. */
  cols: string[][];
  /** The left column's share of the width, in thousandths. */
  share: number;
  /** The top chat's share of the height in each column, in thousandths; null: half. */
  tops: [number | null, number | null];
};

export const SPLIT_MOST = 4;

export const newSplitId = () => `split-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** `cols` with only the chats `keep` takes; two left one above the other go side by side, as Rust leaves them. */
export function keepIn(cols: string[][], keep: (id: string) => boolean): string[][] {
  const left = cols.map((col) => col.filter(keep)).filter((col) => col.length);
  return left.length === 1 && left[0]!.length === 2 && left.flat().length < cols.flat().length ? left[0]!.map((id) => [id]) : left;
}

/** Each split without the chats `keep` refuses; those with one left are gone. */
export const settled = (splits: Split[], keep: (id: string, split: Split) => boolean): Split[] =>
  splits.flatMap((split) => {
    if (split.cols.flat().every((id) => keep(id, split))) return [split];
    const cols = keepIn(split.cols, (id) => keep(id, split));
    return cols.flat().length > 1 ? [{ ...split, cols }] : [];
  });

/**
 * `run [...]`, each answering `{ ok, rev }` after the push:
 *   ["split", "put", <Split json>]   made, or the one with its id laid out again; its chats leave any other split
 *   ["split", "delete", id]          its chats stay, each on its own
 */
export const splitCommands = {
  put: (split: Split): SpaceCommand => [
    ["split", "put", JSON.stringify(split)],
    {
      splits: (list) => {
        const mine = split.cols.flat();
        const others = settled(list, (id, each) => each.id === split.id || !mine.includes(id));
        return others.some((each) => each.id === split.id) ? others.map((each) => (each.id === split.id ? split : each)) : [...others, split];
      },
    },
  ],
  delete: (id: string): SpaceCommand => [["split", "delete", id], { splits: (list) => list.filter((each) => each.id !== id) }],
};
