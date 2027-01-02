import { showToast } from "../components/toast";
import { view } from "../daemon";
import { justStarted, setHomeDraft } from "../home/start";
import { deletedNotes, notesPageOf, openNotes } from "../notes/route";
import { backToSchedules, schedulePlace } from "../scheduled/route";
import { isGone, under, viewAt } from "../settings-panel/store";
import type { SessionRow } from "../sidebar/words";
import { shownElsewhere } from "../windows/windows";
import { closeSheets } from "./close-sheets";
import { CHAT, closeTab, type Page, pageAt, runAt, stripOf } from "./tab-store";

/*
 * Opening, closing and leaving the app's own pages (tab-kinds.ts's PAGES: Notes, Scheduled), one way for all of them.
 * A page's list is at `#<page>`, a note or a schedule's chat open in it under that; leaving the list goes back to where the user was.
 */

/** Where the user was before each page now open, the nearest last: a page opened from another goes back to that one. */
const KEY = "pages.from";
type From = { page: Page; hash: string };
function kept(): From[] {
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((each) => typeof each?.hash === "string" && pageAt(`#${each.page}`)) : [];
  } catch {
    return [];
  }
}
let from = kept();

/** The app went from `was` to `now` (main.tsx's hash listener). */
export function trackPage(was: string, now: string): void {
  // Settings open over a page, which keeps where it came from.
  if (viewAt(now)) return;
  if (viewAt(was)) was = under;
  if (!pageAt(was)) from = [];
  const page = pageAt(now);
  const at = from.findIndex((each) => each.page === page);
  if (!page) from = [];
  // Back to a page still under this one: what came after it is left.
  else if (at >= 0) from = from.slice(0, at + 1);
  else from = [...from, { page, hash: was }];
  // This window's own while it runs, and the last one's for the next start.
  for (const each of [sessionStorage, localStorage]) each.setItem(KEY, JSON.stringify(from));
}

/** Opens `page`'s list. */
export function openPage(page: Page): void {
  closeSheets();
  window.location.hash = `#${page}`;
}

/** The page whose list is in front, nothing open in it and no sheet over it: New note and New schedule are only there. */
export function pageInFront(): Page | null {
  const page = pageAt(window.location.hash);
  return page && window.location.hash === `#${page}` && !document.querySelector("[data-sheet]:not([data-page])") ? page : null;
}

/** Whether the place at `hash` is still there: New chat and a page's list always, settings with what they're about, a note till it's deleted, a chat till it is or another window has it. */
export function isThere(hash: string): boolean {
  if (viewAt(hash)) return !isGone(hash);
  const note = notesPageOf(hash);
  if (note) return !deletedNotes.has(note.note);
  const id = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : runAt(hash);
  if (id === null) return hash === "" || pageAt(hash) !== null;
  return !shownElsewhere(id) && (justStarted(id) || (view.rows?.some((row) => row.id === id) ?? true));
}

/** One step up in the page in front: from what's open in it to its list, from the list to where the user was. */
export function stepUp(): void {
  const { hash } = window.location;
  if (hash.startsWith("#notes/")) openNotes();
  else if (hash.startsWith("#scheduled/") || (hash === "#scheduled" && schedulePlace.get().item)) backToSchedules();
  else leavePage();
}

/** Leaves the page in front for where the user was before it, or New chat when that's gone. */
export function leavePage(): void {
  const page = pageAt(window.location.hash);
  const hash = from.find((each) => each.page === page)?.hash ?? "";
  window.location.hash = isThere(hash) ? hash : "";
}

/** Leaves the session for Home; it goes on working and stays in the sidebar. */
export function leave(row: SessionRow | undefined): void {
  if (row) setHomeDraft({ project: row.project ?? null });
  window.location.hash = "";
  if (row?.mark === "working" || row?.mark === "needs") showToast("Still running. Reopen it from the sidebar.");
}

/** ⌘W and Close tab: the tab in front closes; from a chat's own first tab the chat is left, a schedule's for Scheduled's list. */
export function closeFront(owner: string, row: SessionRow | undefined): void {
  const { active } = stripOf(owner);
  if (active !== CHAT) closeTab(owner, active);
  else if (pageAt(window.location.hash)) stepUp();
  else leave(row);
}
