/* The Scheduled page: `#scheduled`, and `#scheduled/<id>` with a schedule picked. */

import { useSyncExternalStore } from "react";

import { store } from "../onboarding/api";
import { openInPlace } from "../sidebar/in-place";

const PREFIX = "#scheduled";

/** null off the page; "" on it with none picked; else the picked schedule's id. */
export function scheduledPageOf(hash: string): string | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length + 1));
  } catch {
    return "";
  }
}

/** Opens the page, on schedule `id` where given: in the Library's pane where it shows, else the sheet. */
export function openScheduled(id?: string): void {
  if (scheduledPageOf(window.location.hash) === null && openInPlace("scheduled", id ?? "")) return;
  window.location.hash = id ? `${PREFIX}/${encodeURIComponent(id)}` : PREFIX;
}

/** New schedule (true) or Edit (its id) from outside the page: the page opens, then opens its form. */
export const formAsked = store<boolean | string>(false);
export function newSchedule(): void {
  formAsked.set(true);
  openScheduled();
}
export function editInPage(id: string): void {
  formAsked.set(id);
  openScheduled(id);
}

/* A schedule that hasn't run yet, in a chat's place: `#schedule/<id>`. */
const WAIT = "#schedule/";
export const waitingOf = (hash: string): string | null => (hash.startsWith(WAIT) ? decodeURIComponent(hash.slice(WAIT.length)) : null);
export const openWaiting = (id: string) => void (window.location.hash = WAIT + encodeURIComponent(id));
const onHash = (change: () => void) => (addEventListener("hashchange", change), () => removeEventListener("hashchange", change));
/** The schedule whose wait shows, or null. */
export const useWaiting = () => useSyncExternalStore(onHash, () => waitingOf(window.location.hash));
