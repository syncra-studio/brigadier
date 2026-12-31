import { useSyncExternalStore } from "react";

import { store } from "../onboarding/api";
import type { Row } from "../daemon";
import { isMoved, keepTab, rawOf, selectTab, shownOf, subscribe } from "../shell/tab-store";
import { change, splitsNow } from "../sidebar/spaces";
import { chatOf, chatsOf, fit, keepIn, leastOf, newSplitId, paneOf, panesOf, type Split, SPLIT_MOST, splitCommands, type SplitNode, tabOf } from "../../../shared/splits";
import { SIDEBAR_WORDS } from "../../../shared/words";

/*
 * Two to four panes together in the main area (shared/splits.ts): chats, each with its own tabs, and tabs moved out
 * of their chat's strip beside it. The hash is the chat last used, `#thread/<id>` as for a chat on its own, and what the
 * window's own parts act on; a saved split with that chat in it is the split on screen. Its moved tab is the pane in use
 * while it's the chat's front tab. Only its chats' panes are drawn: one filling the main area hides the others, and one taken
 * out unmounts.
 */

/** The split whose pane last used fills the main area, the others hidden behind it. */
export const filled = store<string | null>(null);
/** The row or tab dragged over the main area, by its pane's id, and where it would land. */
export const aim = store<{ id: string; space: string; spot: Spot } | null>(null);
/** A tab dragged along its strip, by its pane's id, and the pointer; `out` of the strip, it's shown where it would land. */
export const tabHeld = store<{ id: string; title: string; x: number; y: number; out: boolean } | null>(null);
/** The pane last used in each split, which opening it goes back to: this run of the app's. */
const lastIn = new Map<string, string>();
export const used = (split: Split, id: string) => void lastIn.set(split.id, id);

type Side = "left" | "right" | "top" | "bottom";
/** In half of pane `beside`, at that side of it; null: along that whole side of the main area. */
export type Spot = { beside: string | null; side: Side };
/** A part of the main area, each number 0 to 1. */
export type Rect = { x: number; y: number; w: number; h: number };
/** The line after a node of a row or column, that node by its `path` and where it starts, in thousandths. */
export type Gap = Rect & { dir: "row" | "col"; path: number[]; from: number };
/** Stands for what's dragged, where it would land. */
export const SLOT = "";

export const splitOf = (splits: readonly Split[], id: string | null): Split | undefined => splits.find((each) => panesOf(each.layout).includes(id!));
export const isFull = (split: Split | undefined): boolean => split !== undefined && panesOf(split.layout).length >= SPLIT_MOST;
/** Whether a chat can stand in one at all: not an archived one, a worker's, a note's or one still making a schedule. */
export const canSplit = <R extends Partial<Pick<Row, "archived" | "worker" | "noteChat" | "scheduling">>>(row: R | undefined): row is R => Boolean(row && !row.archived && !row.worker && !row.noteChat && !row.scheduling);
export const titleOf = (row: Pick<Row, "title">): string => row.title || SIDEBAR_WORDS.untitled;

/** The pane of chat `id` in use: its own, or its moved tab's while that's in front. */
const paneNow = (id: string): string => {
  const { active } = rawOf(id);
  return isMoved(id, active) ? paneOf(id, active) : id;
};
export const usePaneNow = (id: string): string => useSyncExternalStore(subscribe, () => paneNow(id));
/** Of its chat's panes, `id` is the one in use. */
export function bring(id: string): void {
  const chat = chatOf(id);
  if (paneNow(chat) !== id) selectTab(chat, tabOf(id) ?? shownOf(chat).active);
}
export function goTo(id: string): void {
  bring(id);
  window.location.hash = `#thread/${encodeURIComponent(chatOf(id))}`;
}

/** Where each pane of a layout stands, and the lines between them. */
export function drawn(layout: SplitNode): { panes: (Rect & { id: string })[]; gaps: Gap[] } {
  const panes: (Rect & { id: string })[] = [];
  const gaps: Gap[] = [];
  const walk = (node: SplitNode, x: number, y: number, w: number, h: number, path: number[]) => {
    const part = (x: number, y: number): Rect => ({ x: x / 1000, y: y / 1000, w: w / 1000, h: h / 1000 });
    if (typeof node === "string") return void panes.push({ id: node, ...part(x, y) });
    const row = node.dir === "row";
    let from = row ? x : y;
    node.of.forEach((each, at) => {
      const size = node.sizes[at]!;
      const to = from + size;
      if (row) walk(each, from, y, size, h, [...path, at]);
      else walk(each, x, from, w, size, [...path, at]);
      if (at < node.of.length - 1) gaps.push({ dir: node.dir, path: [...path, at], from, ...(row ? part(to, y) : part(x, to)) });
      from = to;
    });
  };
  walk(layout, 0, 0, 1000, 1000, []);
  return { panes, gaps };
}
export const rectOf = (layout: SplitNode, id: string): Rect => drawn(layout).panes.find((each) => each.id === id) ?? { x: 0, y: 0, w: 1, h: 1 };

/** `layout` with pane `id` put in at `spot`. */
function place(layout: SplitNode, id: string, { beside, side }: Spot): SplitNode {
  const dir = side === "left" || side === "right" ? "row" : "col";
  const first = side === "left" || side === "top";
  const paired = (node: SplitNode): SplitNode => ({ dir, of: first ? [id, node] : [node, id], sizes: [500, 500] });
  // One gone from under the pointer leaves the whole side.
  if (beside === null || !panesOf(layout).includes(beside)) {
    if (typeof layout === "string" || layout.dir !== dir) return fit(paired(layout));
    // One more in that row or column: the same part of it as the others have on average.
    const size = Math.round(1000 / layout.of.length);
    return fit(first ? { dir, of: [id, ...layout.of], sizes: [size, ...layout.sizes] } : { dir, of: [...layout.of, id], sizes: [...layout.sizes, size] });
  }
  const put = (node: SplitNode): SplitNode => (typeof node !== "string" ? { ...node, of: node.of.map(put) } : node === beside ? paired(node) : node);
  return fit(put(layout));
}

/** Where one more goes when it's picked, not dragged: beside a lone one, else in half of the largest, along its longer side. */
function roomIn(layout: SplitNode): Spot {
  const { panes } = drawn(layout);
  const { id, w, h } = panes.reduce((most, each) => (each.w * each.h >= most.w * most.h ? each : most));
  const area = document.querySelector("[data-slot=split-panes], [data-slot=tabbed-main]");
  const [width, height] = area?.clientWidth ? [area.clientWidth, area.clientHeight] : [innerWidth, innerHeight];
  return { beside: id, side: panes.length < 2 || w * width >= h * height ? "right" : "bottom" };
}

/** The main area, from the window's top; `strip`: the height of the tabs over its first cards. */
export type Area = { left: number; top: number; width: number; height: number; strip: number };
/** How near an outer edge of the main area, or under its strip, takes that whole side. */
const BAND = 24;

function nearest(left: number, top: number, right: number, bottom: number): { side: Side; by: number } {
  const all: { side: Side; by: number }[] = [
    { side: "left", by: left },
    { side: "right", by: right },
    { side: "top", by: top },
    { side: "bottom", by: bottom },
  ];
  return all.reduce((least, each) => (each.by < least.by ? each : least));
}

/** Where one let go at `x`, `y` of the window lands in `layout`. */
export function spotAt(layout: SplitNode, { left, top, width, height, strip }: Area, x: number, y: number): Spot {
  const [px, py] = [x - left, y - top];
  const outer = nearest(px, py - strip, width - px, height - py);
  if (outer.by < BAND) return { beside: null, side: outer.side };
  // The last that starts before it, as panes are listed from the start and top.
  const pane = drawn(layout).panes.findLast((each) => each.x * width <= px && each.y * height <= py)!;
  // What the outer bands leave of it.
  const [x0, x1] = [Math.max(pane.x * width, BAND), Math.min((pane.x + pane.w) * width, width - BAND)];
  const [y0, y1] = [Math.max(pane.y * height, strip + BAND), Math.min((pane.y + pane.h) * height, height - BAND)];
  return { beside: pane.id, side: nearest((px - x0) / (x1 - x0), (py - y0) / (y1 - y0), (x1 - px) / (x1 - x0), (y1 - py) / (y1 - y0)).side };
}

/** `layout` as it would be with pane `id` dropped at `spot`, SLOT in its place. */
export const making = (layout: SplitNode, id: string, spot: Spot): SplitNode => place(keepIn(layout, (each) => each !== id) ?? layout, SLOT, spot);

/** `layout` with the node at `path` `size` thousandths long, the one after it taking the rest of the two. */
export function sized(layout: SplitNode, path: number[], size: number): SplitNode {
  const set = (node: SplitNode, [at, ...rest]: number[]): SplitNode => {
    if (typeof node === "string") return node;
    const [one, next] = [node.of[at!], node.of[at! + 1]];
    if (rest.length) return one ? { ...node, of: node.of.with(at!, set(one, rest)) } : node;
    if (!one || !next) return node;
    const both = node.sizes[at!]! + node.sizes[at! + 1]!;
    const first = Math.min(Math.max(size, leastOf(one, node.dir)), both - leastOf(next, node.dir));
    return { ...node, sizes: node.sizes.with(at!, first).with(at! + 1, both - first) };
  };
  return fit(set(layout, path));
}

const save = (split: Split) => void change(...splitCommands.put(split), "Couldn't change the split");

/** Pane `id` beside `beside`, in its split or a new one of `space`: at `spot`, else where there's room. It's the one in front then. */
export function join(splits: readonly Split[], space: string, id: string, beside: string, spot?: Spot): void {
  const into = splitOf(splits, beside);
  const base = (into && keepIn(into.layout, (each) => each !== id)) ?? beside;
  if (panesOf(base).length >= SPLIT_MOST) return;
  const layout = place(base, id, spot ?? roomIn(base));
  // A preview's next file would take its place.
  const tab = tabOf(id);
  if (tab && rawOf(chatOf(id)).tabs.some((each) => each.id === tab && each.preview)) keepTab(chatOf(id), tab);
  save(into ? { ...into, layout } : { id: newSplitId(), name: null, space, layout });
  filled.set(null);
  goTo(id);
}

/** Takes pane `id` out: a chat stays in the sidebar on its own, its tabs back in its strip; a tab is back in its strip, in
 *  front if it was the `front` pane. A split with one left is gone. */
export function takeOut(split: Split, id: string, front: string | null): void {
  const layout = keepIn(split.layout, (each) => each !== id && chatOf(each) !== id);
  const left = layout ? panesOf(layout) : [];
  if (layout && left.length > 1) save({ ...split, layout });
  else separate(split);
  if (filled.get() === split.id) filled.set(null);
  if (front !== id) return;
  if (tabOf(id)) goTo(id);
  else if (left[0]) goTo(left[0]);
}

/** Tab `tab` of `chat` is closing: its pane goes. */
export function leaveSplit(chat: string, tab: string): void {
  const split = splitOf(splitsNow(), paneOf(chat, tab));
  if (split) takeOut(split, paneOf(chat, tab), null);
}

export const separate = (split: Split) => void change(...splitCommands.delete(split.id), "Couldn't separate the split");
export const rename = (split: Split, name: string) => (name.trim() || null) !== split.name && save({ ...split, name: name.trim() || null });
export const resize = (split: Split, layout: SplitNode) => save({ ...split, layout });

/** The chats on screen, a space between: each of the open one's split, or `front`, the only one. */
export function useOnScreen(split: Split | undefined, front: string | null): string {
  const full = filled.use();
  return split && full !== split.id ? chatsOf(split).join(" ") : (front ?? "");
}

/** Shows the split side by side again, on the pane last used in it. */
export function openSplit(split: Split): void {
  const ids = panesOf(split.layout);
  const last = lastIn.get(split.id);
  filled.set(null);
  goTo(last && ids.includes(last) ? last : ids[0]!);
}

/** One pane of the split over the whole main area, or back beside the others. */
export function fill(split: Split, id: string, on: boolean): void {
  filled.set(on ? split.id : null);
  goTo(id);
}
