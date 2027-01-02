// Splits: two to four panes of one space together in the main area, in rows and columns inside one another. A pane is a
// chat, by its id, or one tab of a chat that has a pane there too, `<chat>/<tab>`: a chat's panes stand together, under
// one tab bar.
// Rust keeps them in `spaces.json` with the spaces (core's spaces/splits.rs) and pushes them whole, as `splits`, in the
// list frames. A chat is in one split at most; one deleted, archived or moved to another space leaves it, its tabs with
// it, as does a tab closed, and a split with one pane left is gone. The phone shows such chats as plain ones.
import type { SpaceCommand } from "./spaces";

/** A pane, or a row or column of nodes, from its start or top, each `sizes` thousandths of the main area along it. */
export type SplitNode = string | { dir: "row" | "col"; of: SplitNode[]; sizes: number[] };

export type Split = {
  id: string;
  /** The user's own name; null: its chats' titles. */
  name: string | null;
  /** Its chats' space, given by Rust. */
  space: string;
  layout: SplitNode;
};

export const SPLIT_MOST = 4;
export const SPLIT_FULL = "A split holds four sessions or tabs";

/** The chat a pane is, or is a tab of. */
export const chatOf = (pane: string): string => pane.split("/")[0]!;
/** The tab a pane is; undefined: a chat's own. */
export const tabOf = (pane: string): string | undefined => pane.split("/")[1];
export const paneOf = (chat: string, tab: string): string => `${chat}/${tab}`;
/** A layout's panes, a column's from the top, a row's from its start. */
export const panesOf = (node: SplitNode): string[] => (typeof node === "string" ? [node] : node.of.flatMap(panesOf));
/** A split's chats, each once. */
export const chatsOf = (split: Split): string[] => [...new Set(panesOf(split.layout).map(chatOf))];
/** Whether it holds two or more chats: the sidebar's group. One chat's own tabs side by side are no group. */
export const isGroup = (split: Split): boolean => chatsOf(split).length > 1;
/** `node` with each chat's part of it, its block, made into what `to` gives: a chat's own panes stand together. */
export function withBlocks(node: SplitNode, to: (block: SplitNode) => SplitNode): SplitNode {
  const only = (each: SplitNode) => {
    const chats = new Set(panesOf(each).map(chatOf));
    return chats.size === 1 ? [...chats][0] : undefined;
  };
  if (typeof node === "string" || only(node)) return to(node);
  const of: SplitNode[] = [];
  const sizes: number[] = [];
  for (let at = 0; at < node.of.length; ) {
    const chat = only(node.of[at]!);
    let end = at + 1;
    while (chat && end < node.of.length && only(node.of[end]!) === chat) end++;
    const its = node.sizes.slice(at, end);
    of.push(end - at > 1 ? to({ dir: node.dir, of: node.of.slice(at, end), sizes: its }) : withBlocks(node.of[at]!, to));
    sizes.push(sum(its));
    at = end;
  }
  return { dir: node.dir, of, sizes };
}
/** A layout's blocks, in its panes' order. */
export function blocksOf(node: SplitNode): SplitNode[] {
  const blocks: SplitNode[] = [];
  withBlocks(node, (block) => (blocks.push(block), block));
  return blocks;
}

export const newSplitId = () => `split-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

// `leastOf`, `fit` and `keepIn` are core's spaces/splits.rs over again, to the last thousandth: what shows at once is what it keeps.
const WHOLE = 1000;
/** A pane's least width and height, in thousandths of the main area: four still stand in one row or column. */
const LEAST = 200;
const sum = (sizes: number[]) => sizes.reduce((all, each) => all + each, 0);

/** The least a node takes along `dir`. */
export function leastOf(node: SplitNode, dir: "row" | "col"): number {
  if (typeof node === "string") return LEAST;
  const each = node.of.map((one) => leastOf(one, dir));
  return node.dir === dir ? sum(each) : Math.max(...each);
}

/** `node` filling `w` by `h`: its sizes in proportion, none under its least, and a row in a row, or a column in a column, one with it. */
export function fit(node: SplitNode, w = WHOLE, h = WHOLE): SplitNode {
  if (typeof node === "string") return node;
  const { dir } = node;
  const room = dir === "row" ? w : h;
  const all = sum(node.sizes);
  const least = node.of.map((each) => leastOf(each, dir));
  // What each has over its least gives way to those under theirs.
  const over = node.sizes.map((size, at) => Math.max(Math.floor((size * room) / all) - least[at]!, 0));
  const left = room - sum(least);
  const given = Math.max(sum(over), 1);
  const sizes = least.map((each, at) => each + Math.floor((over[at]! * left) / given));
  sizes[sizes.length - 1]! += room - sum(sizes);
  const parts = node.of.map((each, at) => {
    const one = dir === "row" ? fit(each, sizes[at], h) : fit(each, w, sizes[at]);
    return typeof one !== "string" && one.dir === dir ? one : { of: [one], sizes: [sizes[at]!] };
  });
  return { dir, of: parts.flatMap((each) => each.of), sizes: parts.flatMap((each) => each.sizes) };
}

function without(node: SplitNode, keep: (id: string) => boolean): SplitNode | null {
  if (typeof node === "string") return keep(node) ? node : null;
  const of: SplitNode[] = [];
  const sizes: number[] = [];
  let free = 0;
  node.of.forEach((each, at) => {
    const one = without(each, keep);
    if (one === null) return void (free += node.sizes[at]!);
    const before = of.length ? Math.floor(free / 2) : 0;
    if (before) sizes[sizes.length - 1]! += before;
    of.push(one);
    sizes.push(node.sizes[at]! + free - before);
    free = 0;
  });
  if (!of.length) return null;
  sizes[sizes.length - 1]! += free;
  return of.length === 1 ? of[0]! : { dir: node.dir, of, sizes };
}

/** `layout` with only the panes `keep` takes: one gone leaves its room to the nodes either side of it in its row or column. */
export function keepIn(layout: SplitNode, keep: (id: string) => boolean): SplitNode | null {
  const left = without(layout, keep);
  return left && fit(left);
}

/** Each split without the panes `keep` refuses, nor a tab of a chat it does; those with one left are gone. */
export const settled = (splits: Split[], keep: (id: string, split: Split) => boolean): Split[] =>
  splits.flatMap((split) => {
    const stays = (id: string) => keep(id, split) && keep(chatOf(id), split);
    if (panesOf(split.layout).every(stays)) return [split];
    const layout = keepIn(split.layout, stays);
    return layout && typeof layout !== "string" ? [{ ...split, layout }] : [];
  });

/**
 * `run [...]`, each answering `{ ok, rev }` after the push:
 *   ["split", "put", <Split json>]   made, or the one with its id laid out again; its panes leave any other split
 *   ["split", "delete", id]          its chats stay, each on its own
 */
export const splitCommands = {
  put: (split: Split): SpaceCommand => [
    ["split", "put", JSON.stringify(split)],
    {
      splits: (list) => {
        const mine = panesOf(split.layout);
        const others = settled(list, (id, each) => each.id === split.id || !mine.includes(id));
        return others.some((each) => each.id === split.id) ? others.map((each) => (each.id === split.id ? split : each)) : [...others, split];
      },
    },
  ],
  delete: (id: string): SpaceCommand => [["split", "delete", id], { splits: (list) => list.filter((each) => each.id !== id) }],
};
