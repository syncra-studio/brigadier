/* Scheduled as full-page tabs: the Scheduled library tab (`scheduled`) and each schedule's own tab (`schedule`). */

import { useSyncExternalStore } from "react";

import { store } from "../onboarding/api";
import { closeSheets } from "../shell/close-sheets";
import { currentOwner, openTab } from "../shell/tab-store";

const PREFIX = "#scheduled";

/** null off the old hash; "" for the Scheduled list; else the schedule's id. */
export function scheduledPageOf(hash: string): string | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length + 1));
  } catch {
    return "";
  }
}

/** The schedule whose tab shows its Edit form in place. */
export const editingSchedule = store<string | null>(null);

/** Opens the Scheduled library tab, or schedule `id`'s own tab, right where the user is. */
export function openScheduled(id?: string): void {
  closeSheets();
  const owner = currentOwner();
  if (id) openTab(owner, "schedule", id);
  else openTab(owner, "scheduled");
}

/** Opens schedule `id`'s tab directly on its Edit form, right where the user is. */
export function editInPage(id: string): void {
  closeSheets();
  editingSchedule.set(id);
  openTab(currentOwner(), "schedule", id);
}

/** What a new schedule's tab starts from, a starter's prompt, by the tab's id; read once as it opens. */
export const seeds = new Map<string, string>();

/** New schedule, from anywhere: opens a tab beside the chat the user is in, or on Home's strip. */
export function newSchedule(): void {
  newScheduleFrom();
}
export function newScheduleFrom(seed?: string): void {
  closeSheets();
  const id = openTab(currentOwner(), "schedule");
  if (seed) seeds.set(id, seed);
}

/* A schedule that hasn't run yet, in a chat's place: `#schedule/<id>`. */
const WAIT = "#schedule/";
export const waitingOf = (hash: string): string | null => (hash.startsWith(WAIT) ? decodeURIComponent(hash.slice(WAIT.length)) : null);
export const openWaiting = (id: string) => void (window.location.hash = WAIT + encodeURIComponent(id));
const onHash = (change: () => void) => (addEventListener("hashchange", change), () => removeEventListener("hashchange", change));
/** The schedule whose wait shows, or null. */
export const useWaiting = () => useSyncExternalStore(onHash, () => waitingOf(window.location.hash));
