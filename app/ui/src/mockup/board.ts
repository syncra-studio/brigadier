// The session's mockup boards as Rust pushes them (`board` on each thread snapshot and change), and what only the
// canvas holds: its tool, picks, full-screen frame, focused frame, and per-page live status.
import { createContext, useContext, useSyncExternalStore } from "react";

import { featureId, features } from "../../../shared/board";
import { boardStatus, statusWaits, type Board, type BoardEl, type BoardFrame } from "../../../shared/mockup";
import { openTab, tabsOf } from "../shell/tab-store";

/** A picked thing of a frame's page; an empty selector is the whole frame. */
export type Chip = BoardEl;
export const sameChip = (a: Chip, b: Chip) => a.frame === b.frame && a.selector === b.selector;
export const wholeFrame = (frame: BoardFrame): Chip => ({ frame: frame.id, name: frame.name, selector: "" });

export type Tool = "live" | "hand" | "point";

export type View = {
  tool: Tool;
  selection: Chip[];
  /** Lit from outside the canvas: a chip, a row, a named thing in a reply. */
  hover: Chip | null;
  /** Full-screen frame id per app area (feature id). */
  full: Record<number, string | null>;
  /** Last interacted/focused frame id per app area (feature id), for focus_set and Esc. */
  focused: Record<number, string | null>;
  /** Per-feature unread dot: lit when that area came to wait on the user while not in front. */
  unseen: Record<number, boolean>;
  /** Pending "More ideas" request per app area. */
  ideasPending: Record<number, boolean>;
  /** The whole chat is open over the canvas, not its composer alone. */
  chat: boolean;
  /** The latest reply opened whole over the composer, by its id, and the one put away. */
  reading: string | null;
  dismissed: string | null;
  /** Frames whose page's server is gone: they show their picture. */
  gone: Record<string, boolean>;
  /** Frames whose page shows an error instead of itself: they wait, quietly, for its fix. */
  broken: Record<string, boolean>;
  /** Frames loaded again, for a page that changed without reloading itself. */
  reloads: Record<string, number>;
};
// Where an older build kept the minichat's place and size.
for (const key of Object.keys(localStorage)) if (key.startsWith("board.minichat.")) localStorage.removeItem(key);

const fresh = (): View => ({
  tool: "live",
  selection: [],
  hover: null,
  full: {},
  focused: {},
  unseen: {},
  ideasPending: {},
  chat: false,
  reading: null,
  dismissed: null,
  gone: {},
  broken: {},
  reloads: {},
});

const boards = new Map<string, Board | null>();
const views = new Map<string, View>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** Room between frame rows so fixed-size headers never overlap the row above at low zoom. */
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

const dressed = (board: Board): Board => ({ ...spaced(board), ...(board.more && { more: board.more.map(dressed) }) });

const pushed = new Map<string, Board | null>();
/** Rust's push: a board, or null once there's none. Undefined is a frame that didn't carry one. */
export function setBoard(session: string, board: Board | null | undefined): void {
  if (board === undefined || pushed.get(session) === board) return;
  const was = boards.get(session);
  pushed.set(session, board);
  const now = board && dressed(board);
  boards.set(session, now);
  if (!was) return notify();
  const before = new Map(features(was).map((each) => [featureId(each), boardStatus(each).phase]));
  const after = features(now);
  const unseen = { ...viewOf(session).unseen };
  let unseenChanged = false;
  for (const each of after) {
    const fid = featureId(each);
    const prev = before.get(fid);
    const next = boardStatus(each).phase;
    if (next !== prev) {
      if (statusWaits(boardStatus(each))) {
        unseen[fid] = true;
        unseenChanged = true;
      } else if (unseen[fid]) {
        unseen[fid] = false;
        unseenChanged = true;
      }
    }
  }
  for (const fid of before.keys()) {
    if (!after.some((each) => featureId(each) === fid) && unseen[fid]) {
      delete unseen[fid];
      unseenChanged = true;
    }
  }
  // A new app area opens quietly behind when another Mockups tab is open already.
  const added = after.filter((each) => !before.has(featureId(each)));
  if (added.length) {
    const tabs = tabsOf(session).tabs;
    if (tabs.some((t) => t.kind === "mockups")) {
      for (const each of added) {
        const target = String(featureId(each));
        if (!tabs.some((t) => t.kind === "mockups" && t.target === target)) openTab(session, "mockups", target, undefined, true);
      }
    }
  }
  if (unseenChanged) setView(session, { unseen });
  else notify();
}

/** Every feature of the session's board, whichever is shown; a stable value while nothing changed. */
export const wholeBoard = (session: string): Board | null => boards.get(session) ?? null;

/** The feature board for `feature`, or the front feature when `feature` is undefined. */
export function boardOf(session: string, feature?: number): Board | null {
  const board = wholeBoard(session);
  if (feature === undefined || !Number.isFinite(feature)) return board;
  return features(board).find((each) => featureId(each) === feature) ?? null;
}

/** Finds the feature id that owns `frame`. */
export function featureOfFrame(session: string, frame: string): number | undefined {
  const found = features(wholeBoard(session)).find((each) => each.frames.some((f) => f.id === frame));
  return found ? featureId(found) : undefined;
}

/** Names one feature's canvas in its session: each app area tab owns its own camera. */
export const canvasOf = (session: string, feature?: number) => `${session}:${feature ?? boardOf(session)?.id ?? 0}`;

export function viewOf(session: string): View {
  let view = views.get(session);
  if (!view) views.set(session, (view = fresh()));
  return view;
}
export function setView(session: string, change: Partial<View> | ((view: View) => Partial<View>)): void {
  const was = viewOf(session);
  views.set(session, { ...was, ...(typeof change === "function" ? change(was) : change) });
  notify();
}

export function useBoardOf<T>(session: string, pick: (board: Board | null) => T, feature?: number): T {
  return useSyncExternalStore(subscribe, () => pick(boardOf(session, feature)));
}
export const useWholeBoard = (session: string) => useSyncExternalStore(subscribe, () => wholeBoard(session));
/** As `useBoardOf`, over every feature of the session's board; `pick` gives a stable value. */
export function useFeaturesOf<T>(session: string, pick: (all: Board[]) => T): T {
  return useSyncExternalStore(subscribe, () => pick(features(wholeBoard(session))));
}
export function useViewOf<T>(session: string, pick: (view: View) => T): T {
  return useSyncExternalStore(subscribe, () => pick(viewOf(session)));
}

/** The session and app area (feature) whose board the canvas and minichat show. */
export const BoardSession = createContext("");
export const BoardFeature = createContext<number | undefined>(undefined);
export const useSession = () => useContext(BoardSession);
export const useFeature = () => useContext(BoardFeature);
export const useBoard = <T>(pick: (board: Board | null) => T) => useBoardOf(useSession(), pick, useFeature());
export const useView = <T>(pick: (view: View) => T) => useViewOf(useSession(), pick);
export const onBoards = subscribe;

/**
 * A pick on the canvas, for the minichat's input: `add` puts a new chip at the caret, every click; `replace` swaps the
 * chip it just added; `drop` takes that chip out.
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
