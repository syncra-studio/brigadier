import { useSyncExternalStore } from "react";

/*
 * The space this window shows: its own, kept in sessionStorage so each window keeps one; localStorage only seeds a new
 * window with the last one picked. A window opened on a space has it seeded from ?space= (windows/) before this runs.
 * One kept as ALL, the Inbox an earlier build had, is none picked: the first space. A project's id, as before spaces, is
 * read as that project's space (main.tsx's Shell).
 */

/** No space of the user's: every space's chats, as the Library and Rust know them. */
export const ALL = "all";
const KEY = "sidebar.space";
// JSON, as windows/ and the stored settings read it; a bare id, as an earlier build wrote, still reads.
const read = (raw: string | null) => {
  const id = raw?.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  return id === ALL ? null : id;
};
let here = read(sessionStorage.getItem(KEY)) ?? read(localStorage.getItem(KEY));
const listeners = new Set<() => void>();

/** The space showing, as kept: null before any was picked. */
export const spaceHere = () => here;

/** Where an add from this window goes: its space; null: the first. */
export const spaceToAdd = spaceHere;

export function setSpaceHere(id: string): void {
  if (id === here) return;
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
