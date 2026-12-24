/* Scheduled, one full-page tab (`scheduled`): what's open in it, the same in every chat. */

import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { closeSheets } from "../shell/close-sheets";
import { currentOwner, HOME, openTab } from "../shell/tab-store";
import type { Turn } from "../components/two-up";
import { view } from "../daemon";
import { blankOf, flagValue } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";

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

/** `item`: the schedule open, the draft's id for a new one, none for the first there is; `run`: its run open in its place. */
export type SchedulePlace = { item?: string; run?: string; turn: Turn };
export const schedulePlace = store<SchedulePlace>({ turn: "list" });

/** A new schedule before it's saved, kept while the app runs. */
export const blankSchedule = (project = ""): Schedule => blankOf(newId(), project ? ["--project", project] : []);
export const scheduleDraft = store<Schedule>(blankSchedule());

/** Opens Scheduled right where the user is, on schedule `id` where one is named. */
export function openScheduled(id?: string): void {
  closeSheets();
  if (id !== undefined) schedulePlace.set({ item: id, turn: "item" });
  openTab(currentOwner(), "scheduled");
}
export const editInPage = (id: string): void => openScheduled(id);

/** New schedule, from anywhere: the one being written, or a fresh one in the project the user is in. */
export function newSchedule(): void {
  const owner = currentOwner();
  const written = scheduleDraft.get();
  if (!flagValue(written.start, "--text") && !written.name) scheduleDraft.set(blankSchedule((owner === HOME ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? ""));
  openScheduled(scheduleDraft.get().id);
}
