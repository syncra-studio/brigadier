/* The Scheduled page: what's open in it. */

import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, openTab, pageOwner, selectTab } from "../shell/tab-store";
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

/** `item`: the schedule being changed, the draft's id for a new one; none for the brief. */
export type SchedulePlace = { item?: string };
export const schedulePlace = store<SchedulePlace>({});
/** The schedule just added, or changed and left: its row is lit for a moment. */
export const litSchedule = store<string | null>(null);

/** A new schedule before it's saved, kept while the app runs. */
export const blankSchedule = (project = ""): Schedule => blankOf(newId(), project ? ["--project", project] : []);
export const scheduleDraft = store<Schedule>(blankSchedule());

/** Opens Scheduled on the brief, or on schedule `id` to change it. */
export function openScheduled(id?: string): void {
  schedulePlace.set({ item: id });
  selectTab(pageOwner("scheduled"), CHAT);
  openPage("scheduled");
}
export const editInPage = (id: string): void => openScheduled(id);

/** A run's chat, in a tab of its own beside the page's; `older` brings one that isn't its chat's newest to view. */
export function openRun(chat: string, older?: string): void {
  if (older) olderRun.set({ chat, turn: older });
  openTab(pageOwner("scheduled"), "run", chat);
  openPage("scheduled");
}
/** The older run a chat its runs share was last opened at, by its turn. */
export const olderRun = store<{ chat: string; turn: string } | null>(null);

/** New schedule, from anywhere: the one being written, or a fresh one in the project the user is in. */
export function newSchedule(): void {
  const owner = currentOwner();
  const written = scheduleDraft.get();
  if (!flagValue(written.start, "--text") && !written.name) scheduleDraft.set(blankSchedule((isHome(owner) ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? ""));
  openScheduled(scheduleDraft.get().id);
}
