import { useSyncExternalStore } from "react";

/*
 * The space this window shows: its own, kept in sessionStorage so each window keeps one; localStorage only seeds a new
 * window with the last one picked. A window opened on a space has it seeded from ?space= (windows/) before this runs.
 * The Inbox is ALL; a project's id, as before spaces, is read as that project's space (main.tsx's Shell).
 */

/** The Inbox: every space's chats. */
export const ALL = "all";
const KEY = "sidebar.space";
// Before spaces the key held JSON ("\"all\""); now the bare id.
const read = (raw: string | null) => (raw?.startsWith('"') ? (JSON.parse(raw) as string) : raw);
let here = read(sessionStorage.getItem(KEY)) ?? read(localStorage.getItem(KEY));
const listeners = new Set<() => void>();

/** The space showing, as kept: null before any was picked. */
export const spaceHere = () => here;

export function setSpaceHere(id: string): void {
  if (id === here) return;
  here = id;
  sessionStorage.setItem(KEY, id);
  localStorage.setItem(KEY, id);
  for (const listener of listeners) listener();
}

export const useSpaceHere = () =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    spaceHere,
  );
