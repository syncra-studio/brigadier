/* Scheduled as full-page tabs: the Scheduled library tab (`scheduled`) and each schedule's own tab (`schedule`). */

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

/** The schedules whose tabs show their Edit form in place. */
export const editingSchedules = store<readonly string[]>([]);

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
  editingSchedules.set([...editingSchedules.get().filter((each) => each !== id), id]);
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
