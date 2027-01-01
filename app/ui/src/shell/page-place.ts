import { showToast } from "../components/toast";
import { view } from "../daemon";
import { justStarted, setHomeDraft } from "../home/start";
import { isGone, under, viewAt } from "../settings-panel/store";
import type { SessionRow } from "../sidebar/words";
import { shownElsewhere } from "../windows/windows";
import { closeSheets } from "./close-sheets";
import { CHAT, closeTab, type Page, pageAt, pageOf, pageOwner, stripOf, tabsOf } from "./tab-store";

/*
 * Opening, closing and leaving the app's own pages (tab-kinds.ts's PAGES: Notes, Scheduled), one way for all of them.
 * A page opens at `#<page>` with its own tabs beside it; leaving it goes back to where the user was.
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

/** Opens `page`, its own first tab or whichever of its tabs was in front. */
export function openPage(page: Page): void {
  closeSheets();
  window.location.hash = `#${page}`;
}

/** The page in front itself, none of its other tabs and no sheet over it: New note and New schedule are only there. */
export function pageInFront(): Page | null {
  const page = pageAt(window.location.hash);
  return page && tabsOf(pageOwner(page)).active === CHAT && !document.querySelector("[data-sheet]:not([data-page])") ? page : null;
}

/** Whether the place at `hash` is still there: New chat and pages always, settings with what they're about, a chat till it's deleted or another window has it. */
export function isThere(hash: string): boolean {
  if (viewAt(hash)) return !isGone(hash);
  if (!hash.startsWith("#thread/")) return hash === "" || pageAt(hash) !== null;
  const id = decodeURIComponent(hash.slice("#thread/".length));
  return !shownElsewhere(id) && (justStarted(id) || (view.rows?.some((row) => row.id === id) ?? true));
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

/**
 * ⌘W and Close tab: the tab in front closes. With a page itself in front its tabs close one by one, the last first, then
 * the page is left; a chat is left from its own first tab.
 */
export function closeFront(owner: string, row: SessionRow | undefined): void {
  const { tabs, active } = stripOf(owner);
  const page = pageOf(owner);
  const id = active !== CHAT ? active : page ? tabs.at(-1)?.id : undefined;
  if (id !== undefined) closeTab(owner, id);
  else if (page) leavePage();
  else leave(row);
}
