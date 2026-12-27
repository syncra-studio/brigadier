// The session's mockup boards as Rust pushes them (`board` on each thread snapshot and change).
import { createContext, useContext, useSyncExternalStore } from "react";

import { featureId, features } from "../../../shared/board";
import type { Board } from "../../../shared/mockup";

const boards = new Map<string, Board | null>();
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

export function useBoardOf<T>(session: string, pick: (board: Board | null) => T, feature?: number): T {
  return useSyncExternalStore(subscribe, () => pick(boardOf(session, feature)));
}
export const useWholeBoard = (session: string) => useSyncExternalStore(subscribe, () => wholeBoard(session));
/** As `useBoardOf`, over every feature of the session's board; `pick` gives a stable value. */
export function useFeaturesOf<T>(session: string, pick: (all: Board[]) => T): T {
  return useSyncExternalStore(subscribe, () => pick(features(wholeBoard(session))));
}

/** The session whose chat floats over its Mockups tab. */
export const BoardSession = createContext("");
export const useSession = () => useContext(BoardSession);
