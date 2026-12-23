// The session's mockup boards as Rust pushes them (`board` on each thread snapshot and change), and what only the
// Mockups tab holds: its chat, open or folded.
import { createContext, useContext, useSyncExternalStore } from "react";

import { featureId, features } from "../../../shared/board";
import type { Board } from "../../../shared/mockup";

type View = {
  /** The whole chat is open over the designs, not its composer alone. */
  chat: boolean;
  /** The latest reply opened whole over the composer, by its id, and the one put away. */
  reading: string | null;
  dismissed: string | null;
};
const fresh = (): View => ({ chat: false, reading: null, dismissed: null });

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

/** Every feature of the session's board, whichever is shown; a stable value while nothing changed. */
export const wholeBoard = (session: string): Board | null => boards.get(session) ?? null;

/** The feature board for `feature`, or the front feature when `feature` is undefined. */
function boardOf(session: string, feature?: number): Board | null {
  const board = wholeBoard(session);
  if (feature === undefined || !Number.isFinite(feature)) return board;
  return features(board).find((each) => featureId(each) === feature) ?? null;
}

function viewOf(session: string): View {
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

/** The session whose chat floats over its Mockups tab. */
export const BoardSession = createContext("");
export const useSession = () => useContext(BoardSession);
