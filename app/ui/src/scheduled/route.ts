/* The Scheduled page: what's open in it. */

import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, openTab, ownerAt, pageOwner, selectTab } from "../shell/tab-store";
import { view } from "../daemon";
import { focusChat, shownElsewhere } from "../windows/windows";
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
  // Its chat, not the tab last in front there.
  selectTab(chat, CHAT);
  showRun(chat);
}
/** The run at the tab in front there: search and pins pick one first. */
function showRun(chat: string): void {
  // One window shows a chat at a time.
  if (shownElsewhere(chat) && currentOwner() !== chat) return void focusChat(chat);
  openTab(pageOwner("scheduled"), "run", chat);
  openPage("scheduled");
}
/** `#thread/<a schedule's run>`, from a link, search or a notice: the run opens inside Scheduled, never as a chat of its own. `was`: the hash before it. */
export function takeRun(hash: string, was: string): boolean {
  const chat = hash.startsWith("#thread/") ? ownerAt(hash) : null;
  if (!view.rows?.some((row) => row.id === chat && row.schedule)) return false;
  history.replaceState(null, "", `${location.pathname}${location.search}${was === hash ? "" : was}`);
  showRun(chat!);
  return true;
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
