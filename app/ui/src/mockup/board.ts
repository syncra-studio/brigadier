// The session's mockup board as Rust pushes it (`board` on each thread snapshot and change), and what only the canvas
// holds: its tool, the picks, play, the open comparison and a comment being written.
import { createContext, useContext, useSyncExternalStore } from "react";

import type { Board, BoardEl, BoardFrame } from "../../../shared/mockup";

/** A picked thing of a frame's page; an empty selector is the whole frame. */
export type Chip = BoardEl;
export const sameChip = (a: Chip, b: Chip) => a.frame === b.frame && a.selector === b.selector;
export const wholeFrame = (frame: BoardFrame): Chip => ({ frame: frame.id, name: frame.name, selector: "" });

export type Device = "desktop" | "tablet" | "phone";
export type View = {
  tool: "select" | "hand" | "comment";
  selection: Chip[];
  /** Lit from outside the canvas: a chip, a row, a named thing in a reply. */
  hover: Chip | null;
  play: { frame: string; device: Device; pick: boolean; key: number } | null;
  /** The finding whose comparison is open. */
  compare: number | null;
  minichatOpen: boolean;
  /** A comment pin placed and being written. */
  draft: { frame: string; x: number; y: number; el: Chip | null } | null;
  /** Frames whose page's server is gone: they show their picture. */
  gone: Record<string, boolean>;
  /** Frames loaded again, for a page that changed without reloading itself. */
  reloads: Record<string, number>;
};
const fresh = (): View => ({ tool: "select", selection: [], hover: null, play: null, compare: null, minichatOpen: true, draft: null, gone: {}, reloads: {} });

const boards = new Map<string, Board | null>();
const views = new Map<string, View>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** Rust's push: a board, or null once there's none. Undefined is a frame that didn't carry one. */
export function setBoard(session: string, board: Board | null | undefined): void {
  if (board === undefined || boards.get(session) === board) return;
  boards.set(session, board);
  notify();
}
export const boardOf = (session: string): Board | null => boards.get(session) ?? null;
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

export function useBoardOf<T>(session: string, pick: (board: Board | null) => T): T {
  return useSyncExternalStore(subscribe, () => pick(boardOf(session)));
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
 * A pick on the canvas, for the minichat's input: `replace` swaps the chip nothing was typed after (or puts one at the
 * caret), `add` always puts a new one at the caret, `drop` takes the untyped-after chip out.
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
/** A pick for the input alone (play, where the canvas isn't shown). */
export function pickOnly(session: string, chip: Chip | null, how: PickHow) {
  const picker = pickers.get(session);
  if (picker) return picker(chip, how);
  const queue = waiting.get(session) ?? [];
  queue.push([chip, how]);
  waiting.set(session, queue);
}
/** The canvas selection follows the pick, and the input gets its chip. */
export function pickEl(session: string, chip: Chip | null, how: PickHow) {
  setView(session, (view) => ({
    selection: !chip ? [] : how === "add" ? (view.selection.some((each) => sameChip(each, chip)) ? view.selection : [...view.selection, chip]) : [chip],
  }));
  pickOnly(session, chip, how);
}

/** Who's at work on a frame now, else who last was. */
export const agentOf = (board: Board, frame: string) =>
  board.agents.find((agent) => agent.frame === frame && agent.state === "working") ?? board.agents.findLast((agent) => agent.frame === frame);
export const directions = (board: Board) => board.frames.filter((frame) => frame.kind === "direction");
export const frameName = (board: Board | null, id: string) => board?.frames.find((frame) => frame.id === id)?.name ?? id;
