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

/** Scrolls `scroller` just enough so the active caret in `root` sits clear of the floating minichat, wherever that stands. */
export function keepCaretClear(scroller: HTMLElement | null, root: HTMLElement | null): void {
  if (!scroller || !root) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.focusNode || !root.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(false);
  let caret = range.getBoundingClientRect();
  if (!caret.bottom) {
    const el = sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode.parentElement;
    if (!el) return;
    caret = el.getBoundingClientRect();
  }
  if (!caret.bottom) return;
  const view = scroller.getBoundingClientRect();
  let move = Math.max(0, caret.bottom + CARET_CLEARANCE_PX - view.bottom);
  // The chat, or the ball it's folded into. Its box keeps a margin of its own around what shows.
  const chat = scroller.closest("[data-slot=note-with-chat]")?.querySelector("[data-minichat]:not([data-folded]), .minichat-ball[data-folded]")?.getBoundingClientRect();
  // The line being typed runs from the page's left to the caret.
  if (chat?.height && chat.left < caret.left + CARET_CLEARANCE_PX && chat.right > root.getBoundingClientRect().left) {
    const [top, bottom] = [chat.top - CARET_CLEARANCE_PX / 2, chat.bottom + CARET_CLEARANCE_PX / 2];
    if (caret.bottom - move > top && caret.top - move < bottom) {
      if (top - caret.height > view.top) move = caret.bottom - top;
      else if (bottom + caret.height < view.bottom) move = caret.top - bottom;
    }
  }
  if (move) scroller.scrollTop += move;
}
