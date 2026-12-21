// The session's mockup board as Rust pushes it (`board` on each thread snapshot and change), and what only the canvas
// holds: its tool, the picks, play, the open comparison and a comment being written.
import { createContext, useContext, useSyncExternalStore } from "react";

import { featureId, features } from "../../../shared/board";
import { boardStatus, statusWaits, type Board, type BoardAgent, type BoardEl, type BoardFrame } from "../../../shared/mockup";

/** A picked thing of a frame's page; an empty selector is the whole frame. */
export type Chip = BoardEl;
export const sameChip = (a: Chip, b: Chip) => a.frame === b.frame && a.selector === b.selector;
export const wholeFrame = (frame: BoardFrame): Chip => ({ frame: frame.id, name: frame.name, selector: "" });

export type Device = "desktop" | "tablet" | "phone";
export type View = {
  /** The feature shown, by its number; null is the one being worked on. */
  feature: number | null;
  tool: "select" | "hand" | "comment";
  selection: Chip[];
  /** Lit from outside the canvas: a chip, a row, a named thing in a reply. */
  hover: Chip | null;
  play: { frame: string; device: Device } | null;
  /** The finding whose comparison is open. */
  compare: number | null;
  /** The minichat's mode, size and place on the canvas; kept per session. */
  minichat: Minichat;
  /** The lead's newest reply seen open: the logo and the bar count the ones after it; null until there's one to count from. */
  seenReply: string | null;
  /** The board came to wait on the user (ready, or findings to decide) since its tab was last in front. */
  unseen: boolean;
  /** A comment pin placed and being written. */
  draft: { frame: string; x: number; y: number; el: Chip | null } | null;
  /** Frames whose page's server is gone: they show their picture. */
  gone: Record<string, boolean>;
  /** Frames whose page shows an error instead of itself: they wait, quietly, for its fix. */
  broken: Record<string, boolean>;
  /** Frames loaded again, for a page that changed without reloading itself. */
  reloads: Record<string, number>;
};
/** Folded to the logo; the compact bar, its composer alone; or open, with the thread. */
export type MinichatMode = "bubble" | "bar" | "open";
export type Minichat = {
  mode: MinichatMode;
  /** What the bubble opens back to. */
  lastOpen: "bar" | "open";
  /** Its left edge, and its top or bottom one (`edge`): that one stays put as the bar grows, opens and folds. */
  x: number;
  y: number;
  edge: "top" | "bottom";
  /** The open window's size; the bar shares its width. */
  w: number;
  h: number;
  /** Moved or sized by hand; until then it keeps to the bottom centre. */
  placed: boolean;
  /** The folded logo's own top-left, once placed: the window's place stays as it was under it. */
  bubble: { x: number; y: number };
};
/** The window's least and most, in px. */
export const MINICHAT = { minW: 380, maxW: 840, minH: 260 };
const HOME: Minichat = { mode: "bar", lastOpen: "bar", x: 0, y: 0, edge: "bottom", w: 620, h: 500, placed: false, bubble: { x: 0, y: 0 } };
const kept = (session: string) => `board.minichat.${session}`;
function keptMinichat(session: string): Minichat {
  try {
    const was = JSON.parse(localStorage.getItem(kept(session)) ?? "null");
    // An older one was measured from the bottom centre: folded or not is kept, its place isn't.
    if (was?.size) return { ...HOME, mode: was.size === "circle" ? "bubble" : "bar" };
    if (["bubble", "bar", "open"].includes(was?.mode) && [was.x, was.y, was.w, was.h, was.bubble?.x, was.bubble?.y].every(Number.isFinite)) return { ...HOME, ...was };
  } catch {}
  return HOME;
}
/** The minichat's mode, size and place, kept for next time. */
export function setMinichat(session: string, change: Partial<Minichat>) {
  const next = { ...viewOf(session).minichat, ...change };
  localStorage.setItem(kept(session), JSON.stringify(next));
  setView(session, { minichat: next });
}
/** A pick for its field unfolds the logo to the bar, where the window was. */
export const unfoldMinichat = (session: string) => viewOf(session).minichat.mode === "bubble" && setMinichat(session, { mode: "bar" });
const fresh = (session: string): View => ({
  feature: null,
  tool: "select",
  selection: [],
  hover: null,
  play: null,
  compare: null,
  minichat: keptMinichat(session),
  seenReply: null,
  unseen: false,
  draft: null,
  gone: {},
  broken: {},
  reloads: {},
});

const boards = new Map<string, Board | null>();
const views = new Map<string, View>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** The builder's stand-in, from the pick until the real one joins the board: the Built frame is never still. */
export const standIn = (agent: BoardAgent) => agent.id.startsWith("stand-in:");
function staffed(board: Board): Board {
  const made = board.phase === "building" && board.frames.find((f) => f.kind === "built" && f.state === "drawing");
  const color = board.agents.find((a) => a.frame === board.picked)?.color;
  if (!made || !color || board.agents.some((a) => a.role === "builder")) return board;
  return { ...board, agents: [...board.agents, { id: `stand-in:${made.id}`, role: "builder", frame: made.id, name: "Builder", model: "", color, state: "working", line: made.step ?? "" }] };
}

/** Room between frame rows so fixed-size labels and size badges never overlap the row above at low zoom (e.g. 25%). */
const ROW_GAP = 300;
function spaced(board: Board): Board {
  if (board.frames.length < 2) return board;
  const rows = [...new Set(board.frames.map((f) => f.y))].sort((a, b) => a - b);
  if (rows.length < 2) return board;
  const shift = new Map<number, number>([[rows[0]!, 0]]);
  let moved = false;
  let bottom = Math.max(...board.frames.filter((f) => f.y === rows[0]).map((f) => f.y + f.h));
  for (let i = 1; i < rows.length; i++) {
    const y = rows[i]!;
    const next = Math.max(y, bottom + ROW_GAP);
    shift.set(y, next - y);
    if (next !== y) moved = true;
    bottom = Math.max(...board.frames.filter((f) => f.y === y).map((f) => next + f.h));
  }
  return moved ? { ...board, frames: board.frames.map((f) => ({ ...f, y: f.y + (shift.get(f.y) ?? 0) })) } : board;
}

const dressed = (board: Board): Board => ({ ...spaced(staffed(board)), ...(board.more && { more: board.more.map(dressed) }) });

const pushed = new Map<string, Board | null>();
/** Rust's push: a board, or null once there's none. Undefined is a frame that didn't carry one. */
export function setBoard(session: string, board: Board | null | undefined): void {
  if (board === undefined || pushed.get(session) === board) return;
  const was = boards.get(session);
  pushed.set(session, board);
  const now = board && dressed(board);
  boards.set(session, now);
  if (!was) return notify();
  // Its tab's blue dot: lit as a feature comes to wait on the user, out once none does or its tab is looked at.
  const before = new Map(features(was).map((each) => [featureId(each), boardStatus(each).phase]));
  const moved = features(now).filter((each) => boardStatus(each).phase !== before.get(featureId(each)));
  const gone = features(now).length < before.size;
  const change: Partial<View> = {};
  if (moved.some((each) => statusWaits(boardStatus(each)))) change.unseen = true;
  else if ((moved.length || gone) && !features(now).some((each) => statusWaits(boardStatus(each)))) change.unseen = false;
  // A feature just started is the one shown.
  if (moved.some((each) => !before.has(featureId(each)))) change.feature = null;
  setView(session, change);
}
/** Every feature of the session's board, whichever is shown; a stable value while nothing changed. */
export const wholeBoard = (session: string): Board | null => boards.get(session) ?? null;
/** The feature shown: the one switched to, else the one being worked on. */
export function boardOf(session: string): Board | null {
  const board = wholeBoard(session);
  const shown = views.get(session)?.feature;
  return features(board).find((each) => featureId(each) === shown) ?? board;
}
/** Shows the feature `frame` is on. */
export function showFeatureOf(session: string, frame: string): void {
  const board = features(wholeBoard(session)).find((each) => each.frames.some((f) => f.id === frame));
  if (board) setView(session, { feature: featureId(board) });
}
/** Names one feature's canvas in its session: its camera is its own. */
export const canvasOf = (session: string) => `${session}:${boardOf(session)?.id ?? 0}`;
export function viewOf(session: string): View {
  let view = views.get(session);
  if (!view) views.set(session, (view = fresh(session)));
  return view;
}
export function setView(session: string, change: Partial<View> | ((view: View) => Partial<View>)): void {
  const was = viewOf(session);
  views.set(session, { ...was, ...(typeof change === "function" ? change(was) : change) });
  notify();
}

export function useBoardOf<T>(session: string, pick: (board: Board | null) => T): T {
  return useSyncExternalStore(subscribe, () => pick(boardOf(session)));
}
export const useWholeBoard = (session: string) => useSyncExternalStore(subscribe, () => wholeBoard(session));
/** As `useBoardOf`, over every feature of the session's board; `pick` gives a stable value. */
export function useFeaturesOf<T>(session: string, pick: (all: Board[]) => T): T {
  return useSyncExternalStore(subscribe, () => pick(features(wholeBoard(session))));
}
export function useViewOf<T>(session: string, pick: (view: View) => T): T {
  return useSyncExternalStore(subscribe, () => pick(viewOf(session)));
}

/** The session whose board the canvas, its card and its minichat show. */
export const BoardSession = createContext("");
export const useSession = () => useContext(BoardSession);
export const useBoard = <T>(pick: (board: Board | null) => T) => useBoardOf(useSession(), pick);
export const useView = <T>(pick: (view: View) => T) => useViewOf(useSession(), pick);
export const onBoards = subscribe;

/**
 * A pick on the canvas, for the minichat's input: `add` puts a new chip at the caret, every click; `replace` (a double
 * click stepping outward) swaps the chip it just added, nothing typed after it; `drop` takes that chip out.
 */
export type PickHow = "replace" | "add" | "drop";
type Picker = (chip: Chip | null, how: PickHow) => void;
const pickers = new Map<string, Picker>();
const waiting = new Map<string, [Chip | null, PickHow][]>();
export function onPick(session: string, picker: Picker) {
  pickers.set(session, picker);
  (waiting.get(session) ?? []).splice(0).forEach(([chip, how]) => picker(chip, how));
  return () => void (pickers.get(session) === picker && pickers.delete(session));
}
/** The input gets the pick's chip; the canvas selects it alone, or with the others when `more` (Shift). */
export function pickEl(session: string, chip: Chip | null, how: PickHow, more = false) {
  setView(session, (view) => ({
    selection: !chip ? [] : more ? (view.selection.some((each) => sameChip(each, chip)) ? view.selection : [...view.selection, chip]) : [chip],
  }));
  const picker = pickers.get(session);
  if (picker) return picker(chip, how);
  const queue = waiting.get(session) ?? [];
  queue.push([chip, how]);
  waiting.set(session, queue);
}

