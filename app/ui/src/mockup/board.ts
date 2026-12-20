// The session's mockup board as Rust pushes it (`board` on each thread snapshot and change), and what only the canvas
// holds: its tool, the picks, play, the open comparison and a comment being written.
import { createContext, useContext, useSyncExternalStore } from "react";

import { boardStatus, statusWaits, type Board, type BoardAgent, type BoardEl, type BoardFrame } from "../../../shared/mockup";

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
  play: { frame: string; device: Device; pick: boolean } | null;
  /** The finding whose comparison is open. */
  compare: number | null;
  /** The minichat's size and where it was dragged to, from its home at the bottom centre; kept per session, the same in Play. */
  minichat: Minichat;
  /** The lead's newest reply seen open: the circle counts the ones after it; null until there's one to count from. */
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
export type MinichatSize = "circle" | "card" | "tall";
export type Minichat = { size: MinichatSize; x: number; y: number };
const kept = (session: string) => `board.minichat.${session}`;
function keptMinichat(session: string): Minichat {
  try {
    const was = JSON.parse(localStorage.getItem(kept(session)) ?? "null") as Minichat | null;
    if (was && ["circle", "card", "tall"].includes(was.size) && Number.isFinite(was.x) && Number.isFinite(was.y)) return was;
  } catch {}
  return { size: "card", x: 0, y: 0 };
}
/** The minichat's size and place, kept for next time. */
export function setMinichat(session: string, change: Partial<Minichat>) {
  const next = { ...viewOf(session).minichat, ...change };
  localStorage.setItem(kept(session), JSON.stringify(next));
  setView(session, { minichat: next });
}
const fresh = (session: string): View => ({
  tool: "hand",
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
function staffed(board: Board | null): Board | null {
  const made = board?.phase === "building" && board.frames.find((f) => f.kind === "built" && f.state === "drawing");
  const color = board?.agents.find((a) => a.frame === board.picked)?.color;
  if (!made || !color || board.agents.some((a) => a.role === "builder")) return board;
  return { ...board, agents: [...board.agents, { id: `stand-in:${board.session}`, role: "builder", frame: made.id, name: "Builder", model: "", color, state: "working", line: made.step ?? "" }] };
}

const pushed = new Map<string, Board | null>();
/** Rust's push: a board, or null once there's none. Undefined is a frame that didn't carry one. */
export function setBoard(session: string, board: Board | null | undefined): void {
  if (board === undefined || pushed.get(session) === board) return;
  const was = boards.get(session);
  pushed.set(session, board);
  boards.set(session, staffed(board));
  // Its tab's blue dot: lit as the board comes to wait on the user, out once it doesn't or its tab is looked at.
  const now = board && boardStatus(board);
  if (was && now?.phase !== boardStatus(was).phase) setView(session, { unseen: Boolean(now && statusWaits(now)) });
  else notify();
}
export const boardOf = (session: string): Board | null => boards.get(session) ?? null;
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

/** Once a direction is picked, the others are dimmed: not picked, outlined or hovered. */
export const dimmed = (board: Board | null, id: string) => !!board?.picked && id !== board.picked && board.frames.find((f) => f.id === id)?.kind === "direction";
