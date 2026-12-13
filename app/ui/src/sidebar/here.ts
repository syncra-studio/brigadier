import { useSyncExternalStore } from "react";

/*
 * The space this window shows: its own, kept in sessionStorage so each window keeps one; localStorage only seeds a new
 * window with the last one picked. A window opened on a space has it seeded from ?space= (windows/) before this runs.
 * The Inbox is ALL; a project's id, as before spaces, is read as that project's space (main.tsx's Shell).
 */

/** The Inbox: every space's chats. */
export const ALL = "all";
const KEY = "sidebar.space";
// JSON, as windows/ and the stored settings read it; a bare id, as an earlier build wrote, still reads.
const read = (raw: string | null) => (raw?.startsWith('"') ? (JSON.parse(raw) as string) : raw);
let here = read(sessionStorage.getItem(KEY)) ?? read(localStorage.getItem(KEY));
// The space this window was on before the Inbox.
let last = here === ALL ? null : here;
const listeners = new Set<() => void>();

/** The space showing, as kept: null before any was picked. */
export const spaceHere = () => here;

/** Where an add from this window goes: its space, or on the Inbox the one it was on last; null: the first. */
export const spaceToAdd = () => (here === ALL ? last : here);

export function setSpaceHere(id: string): void {
  if (id === here) return;
  if (here !== ALL) last = here;
  here = id;
  sessionStorage.setItem(KEY, JSON.stringify(id));
  localStorage.setItem(KEY, JSON.stringify(id));
  for (const listener of listeners) listener();
}

export const useSpaceHere = () =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    spaceHere,
  );
