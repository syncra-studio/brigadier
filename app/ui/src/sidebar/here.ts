import { useSyncExternalStore } from "react";

/*
 * The space this window shows: its own, kept in sessionStorage so each window keeps one; localStorage only seeds a new
 * window with the last one picked. A window opened on a space has it seeded from ?space= (windows/) before this runs.
 * A project's id, as before spaces, is read as that project's space (main.tsx's Shell).
 */

const KEY = "sidebar.space";
// JSON, as windows/ and the stored settings read it; a bare id, as an earlier build wrote, still reads.
const read = (raw: string | null) => (raw?.startsWith('"') ? (JSON.parse(raw) as string) : raw);
const stored = (key: string) => read(sessionStorage.getItem(key)) ?? read(localStorage.getItem(key));
let here = stored(KEY);
// "all", as an earlier build kept: the last own space it showed, kept beside it.
if (here === "all") here = stored("sidebar.lastSpace");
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

/** What a space showed when the window last left it: `chat`, or Home (null); and the project last picked there for a new chat (null: No project; unset: none picked yet). */
export type Left = { chat: string | null; project?: string | null };
const LEFT = "sidebar.left";
let left: Record<string, Left> = JSON.parse(sessionStorage.getItem(LEFT) ?? localStorage.getItem(LEFT) ?? "{}");
export const leftIn = (space: string): Left | undefined => left[space];
/** Keeps what `space` shows; null forgets it, as a deleted space goes. */
export function keepLeft(space: string, change: Partial<Left> | null): void {
  const { [space]: was, ...rest } = left;
  left = change ? { ...rest, [space]: { ...(was ?? { chat: null }), ...change } } : rest;
  sessionStorage.setItem(LEFT, JSON.stringify(left));
  localStorage.setItem(LEFT, JSON.stringify(left));
}

/** A switch the user asked for (a swipe, a space's icon or key, Go to): the shell's, which brings back what it last showed. */
let switcher: (id: string) => void = setSpaceHere;
export const goSpace = (id: string) => switcher(id);
export const switchesSpace = (to: (id: string) => void) => void (switcher = to);
