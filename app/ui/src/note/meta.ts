import { useSyncExternalStore } from "react";

import { UNTITLED_NOTE } from "../../../shared/notes";

/** Breathing room kept between the line being typed and the floating minichat below it. */
const CARET_CLEARANCE_PX = 24;

// Each note's name, emoji and project as Rust last gave them, by id, for its tabs and sidebar pins [D244 D913].
const titles = new Map<string, string>();
const emojis = new Map<string, string | null>();
const noteProjects = new Map<string, string>();
const listeners = new Set<() => void>();
const notifyMeta = () => listeners.forEach((listener) => listener());

export function setNoteTitle(note: string, title: string): void {
  titles.set(note, title);
  notifyMeta();
}
export function setNoteEmoji(note: string, emoji: string | null): void {
  emojis.set(note, emoji);
  notifyMeta();
}
export function setNoteProject(note: string, project: string): void {
  noteProjects.set(note, project);
  notifyMeta();
}

const subscribe = (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener));
export const useNoteTitle = (note: string) => useSyncExternalStore(subscribe, () => titles.get(note)) || UNTITLED_NOTE;
export const useKnownNoteTitle = (note: string) => useSyncExternalStore(subscribe, () => (note ? titles.get(note) : undefined));
export const useNoteEmoji = (note: string) => useSyncExternalStore(subscribe, () => (note ? (emojis.get(note) ?? null) : null));
export const noteProject = (note: string) => noteProjects.get(note);
export const useNoteProject = (note: string) => useSyncExternalStore(subscribe, () => (note ? noteProject(note) : undefined));

/** Scrolls `scroller` just enough so the active caret in `root` sits clear above the floating minichat. */
export function keepCaretClear(scroller: HTMLElement | null, root: HTMLElement | null): void {
  if (!scroller || !root) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.focusNode || !root.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(false);
  let caretBottom = range.getBoundingClientRect().bottom;
  if (!caretBottom) {
    const el = sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode.parentElement;
    caretBottom = el?.getBoundingClientRect().bottom ?? 0;
  }
  if (!caretBottom) return;
  const host = scroller.closest("[data-slot=note-with-chat]");
  const composer = host?.querySelector<HTMLElement>("[data-slot=composer]");
  const bar = host?.querySelector<HTMLElement>("[data-minichat-bar]");
  const scrollerBottom = scroller.getBoundingClientRect().bottom;
  const obstacleTop = Math.min(
    scrollerBottom,
    composer?.getBoundingClientRect().top ?? scrollerBottom,
    bar?.getBoundingClientRect().top ?? scrollerBottom,
  );
  const limit = obstacleTop - CARET_CLEARANCE_PX;
  if (caretBottom > limit) scroller.scrollTop += caretBottom - limit;
}
