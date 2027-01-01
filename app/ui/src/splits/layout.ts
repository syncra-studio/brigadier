import { createContext, useSyncExternalStore } from "react";

import { store } from "../onboarding/api";
import type { Row } from "../daemon";
import { CHAT, isMoved, keepTab, rawOf, selectTab, subscribe } from "../shell/tab-store";
import { change, splitsNow } from "../sidebar/spaces";
import { blocksOf, chatOf, chatsOf, fit, isGroup, keepIn, leastOf, newSplitId, paneOf, panesOf, type Split, SPLIT_MOST, splitCommands, type SplitNode, tabOf, withBlocks } from "../../../shared/splits";
import { SIDEBAR_WORDS } from "../../../shared/words";

/*
 * Two to four panes together in the main area (shared/splits.ts): chats, and tabs joined with their chat, all of one chat's
 * in its block under its one tab bar. The hash is the chat last used, `#thread/<id>` as for a chat on its own, and what the
 * window's own parts act on; a saved split with that chat in it is the split on screen. A joined tab is the pane in use
 * while it's the chat's front tab; with one that's not joined in front, that shows alone over its chat's block. Only its
 * chats' panes are drawn: what fills the main area hides the others, and one taken out unmounts.
 */

/** The split whose session last used fills the main area, or of it only the `part` in use, the others hidden behind it. */
export const filled = store<{ split: string; part: boolean } | null>(null);
/** Whether the chat around this is one of those hidden. */
export const Covered = createContext(false);
/** What's dragged, by its pane's id: a `whole` session with its joined tabs, or one part of its own session's block. */
type Moving = { id: string; whole: boolean };
/** Where what's dragged over the main area would land, `beside` a pane already there. */
export const aim = store<(Moving & { space: string; beside: string; spot: Spot }) | null>(null);
/** A tab or a part held, and the pointer; `out` of its strip, it's shown where it would land. */
export const tabHeld = store<(Moving & { title: string; x: number; y: number; out: boolean }) | null>(null);
/** The pane last used in each split, which opening it goes back to: this run of the app's. */
const lastIn = new Map<string, string>();
export const used = (split: Split, id: string) => void lastIn.set(split.id, id);

type Side = "left" | "right" | "top" | "bottom";
/** In half of pane `beside`, or of that chat's block for a whole session, at that side of it; null: along that whole side of all there is. */
export type Spot = { beside: string | null; side: Side };
/** A part of the main area, each number 0 to 1. */
export type Rect = { x: number; y: number; w: number; h: number };
/** The line after a node of a row or column, that node by its `path` and where it starts, in thousandths; `chat`: inside its block. */
export type Gap = Rect & { dir: "row" | "col"; path: number[]; from: number; chat?: string };

export const splitOf = (splits: readonly Split[], id: string | null): Split | undefined => splits.find((each) => panesOf(each.layout).includes(id!));
export const isFull = (split: Split | undefined): boolean => split !== undefined && panesOf(split.layout).length >= SPLIT_MOST;
/** Whether pane `id` fits beside `beside`, four parts in all: beside another chat its session comes, with its joined tabs. */
export function hasRoom(splits: readonly Split[], id: string, beside: string): boolean {
  const chat = chatOf(id);
  const whole = chat !== chatOf(beside);
  const partsBy = (pane: string) => panesOf(splitOf(splits, pane)?.layout ?? pane);
  const others = partsBy(beside).filter((each) => (whole ? chatOf(each) !== chat : each !== id));
  return others.length + (whole ? partsBy(chat).filter((each) => chatOf(each) === chat).length : 1) <= SPLIT_MOST;
}
/** Whether a chat can stand in one at all: not an archived one, a worker's, a note's or one still making a schedule. */
export const canSplit = <R extends Partial<Pick<Row, "archived" | "worker" | "noteChat" | "scheduling">>>(row: R | undefined): row is R => Boolean(row && !row.archived && !row.worker && !row.noteChat && !row.scheduling);
export const titleOf = (row: Pick<Row, "title">): string => row.title || SIDEBAR_WORDS.untitled;

/** The pane of chat `id` in use: its own, or its moved tab's while that's in front. */
export const paneNow = (id: string): string => {
  const { active } = rawOf(id);
  return isMoved(id, active) ? paneOf(id, active) : id;
};
export const usePaneNow = (id: string): string => useSyncExternalStore(subscribe, () => paneNow(id));
/** Of its chat's panes, `id` is the one in use. */
export function bring(id: string): void {
  const chat = chatOf(id);
  if (paneNow(chat) !== id) selectTab(chat, tabOf(id) ?? CHAT);
}
/** Whether chat `id`'s front tab is one that isn't joined: it shows alone over the chat's whole block. */
export const isAlone = (id: string): boolean => {
  const { active } = rawOf(id);
  return active !== CHAT && !isMoved(id, active);
};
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
      const next = node.of[at + 1];
      if (next) {
        const [chat, ...more] = new Set([each, next].flatMap(panesOf).map(chatOf));
        gaps.push({ dir: node.dir, path: [...path, at], from, chat: more.length ? undefined : chat, ...(row ? part(to, y) : part(x, to)) });
      }
      from = to;
    });
  };
  walk(layout, 0, 0, 1000, 1000, []);
  return { panes, gaps };
}
export const rectOf = (layout: SplitNode, id: string): Rect => drawn(layout).panes.find((each) => each.id === id) ?? { x: 0, y: 0, w: 1, h: 1 };
/** Where chat `id`'s whole block stands. */
export function blockRect(layout: SplitNode, id: string): Rect {
  const its = drawn(layout).panes.filter((each) => chatOf(each.id) === id);
  if (!its.length) return { x: 0, y: 0, w: 1, h: 1 };
  const [x, y] = [Math.min(...its.map((each) => each.x)), Math.min(...its.map((each) => each.y))];
  return { x, y, w: Math.max(...its.map((each) => each.x + each.w)) - x, h: Math.max(...its.map((each) => each.y + each.h)) - y };
}
/** Part `part` of the main area as a part of `of`, which it's in. */
export const within = (part: Rect, of: Rect): Rect => ({ x: (part.x - of.x) / of.w, y: (part.y - of.y) / of.h, w: part.w / of.w, h: part.h / of.h });
export const blockOf = (layout: SplitNode, chat: string): SplitNode => blocksOf(layout).find((each) => chatOf(panesOf(each)[0]!) === chat) ?? chat;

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
function roomIn(panes: (Rect & { id: string })[]): Spot {
  const { id, w, h } = panes.reduce((most, each) => (each.w * each.h >= most.w * most.h ? each : most));
  const area = document.querySelector("[data-slot=split-panes]") ?? document.querySelector("[data-slot=tabbed-main]");
  const [width, height] = area?.clientWidth ? [area.clientWidth, area.clientHeight] : [innerWidth, innerHeight];
  return { beside: id, side: panes.length < 2 || w * width >= h * height ? "right" : "bottom" };
}

/** `layout` as what's moving is placed in it: each session by its chat alone, or its own chat's parts, without itself. */
export function around(layout: SplitNode, { id, whole }: Moving): SplitNode {
  const chat = chatOf(id);
  if (!whole) return keepIn(blockOf(layout, chat), (each) => each !== id) ?? id;
  const rest = keepIn(layout, (each) => chatOf(each) !== chat) ?? layout;
  return withBlocks(rest, (block) => chatOf(panesOf(block)[0]!));
}

/** `layout` with what's moving in it as `as`, at `spot`, else where there's room. */
function placed(layout: SplitNode, moving: Moving, as: SplitNode, spot?: Spot): SplitNode {
  const chat = chatOf(moving.id);
  const base = around(layout, moving);
  if (moving.whole) {
    const mark = "";
    const next = place(base, mark, spot ?? roomIn(drawn(base).panes));
    return fit(withBlocks(next, (one) => (one === mark ? as : blockOf(layout, one as string))));
  }
  const at = spot ?? roomIn(drawn(layout).panes.filter((each) => chatOf(each.id) === chat && each.id !== moving.id));
  return fit(withBlocks(layout, (block) => (chatOf(panesOf(block)[0]!) === chat ? place(base, as as string, at) : block)));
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
  const [x0, y0] = [pane.x * width, Math.max(pane.y * height, strip)];
  return { beside: pane.id, side: nearest(px - x0, py - y0, (pane.x + pane.w) * width - px, (pane.y + pane.h) * height - py).side };
}

/** What lands of what's moving: its session's block as it stands, or the one part. */
const landing = (splits: readonly Split[], { id, whole }: Moving): SplitNode => (whole ? blockOf(splitOf(splits, chatOf(id))?.layout ?? chatOf(id), chatOf(id)) : id);

/** `layout` as it would be with what's moving dropped at `spot`. */
export const making = (layout: SplitNode, moving: Moving, spot: Spot): SplitNode => placed(layout, moving, landing(splitsNow(), moving), spot);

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

/**
 * Pane `id` beside `beside`, in its split or a new one of `space`: at `spot`, else where there's room. Beside its own chat it's
 * one part of that; beside another, its whole session comes, its joined tabs with it. It's the one in front then.
 */
export function join(splits: readonly Split[], space: string, id: string, beside: string, spot?: Spot): void {
  const [chat, into] = [chatOf(id), splitOf(splits, beside)];
  const whole = chat !== chatOf(beside);
  if (!hasRoom(splits, id, beside)) return;
  const layout = placed(into?.layout ?? beside, { id, whole }, landing(splits, { id, whole }), spot);
  // A preview's next file would take its place.
  const tab = tabOf(id);
  if (tab && rawOf(chat).tabs.some((each) => each.id === tab && each.preview)) keepTab(chat, tab);
  save(into ? { ...into, layout } : { id: newSplitId(), name: null, space, layout });
  if (whole || filled.get()?.part) filled.set(null);
  // The chat's own part moved from under a tab that isn't joined comes forward too.
  if (id === chat && !whole) selectTab(chat, CHAT);
  goTo(whole ? paneNow(chat) : id);
}
/** What's dragged is let go: it goes where it's aimed. */
export function land(): void {
  const to = aim.get();
  aim.set(null);
  if (to) join(splitsNow(), to.space, to.id, to.beside, to.spot);
}

/** Takes pane `id` out: a chat of a group is on its own again, its joined tabs still beside it; a tab is a plain one in its
 *  strip, in front if it was the `front` pane. A split with one left is gone. */
export function takeOut(split: Split, id: string, front: string | null): void {
  const [chat, tab] = [chatOf(id), tabOf(id)];
  const layout = keepIn(split.layout, (each) => (tab ? each !== id : chatOf(each) !== chat));
  const its = blockOf(split.layout, chat);
  // Its panes leave the group with it (splitCommands.put).
  if (!tab && isGroup(split) && typeof its !== "string") save({ id: newSplitId(), name: null, space: split.space, layout: fit(its) });
  else if (layout && typeof layout !== "string") save({ ...split, layout });
  else separate(split);
  if (filled.get()?.split === split.id) filled.set(null);
  if (!front || (tab ? front !== id : chatOf(front) !== chat)) return;
  if (tab) goTo(id);
  else if (layout) goTo(paneNow(chatOf(panesOf(layout)[0]!)));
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
  return split && full?.split !== split.id ? chatsOf(split).join(" ") : (front ?? "");
}

/** Shows the split side by side again, on the pane last used in it. */
export function openSplit(split: Split): void {
  const ids = panesOf(split.layout);
  const last = lastIn.get(split.id);
  filled.set(null);
  goTo(last && ids.includes(last) ? last : ids[0]!);
}

/** Pane `id`'s session over the whole main area, or only that `part` of it, or back beside the others. */
export function fill(split: Split, id: string, on: boolean, part = !isGroup(split)): void {
  filled.set(on ? { split: split.id, part } : null);
  goTo(id);
}
