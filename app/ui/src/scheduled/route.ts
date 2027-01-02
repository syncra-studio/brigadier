/* The Scheduled page: its list, and a schedule written in its place, at `#scheduled`; a schedule's chat at `#scheduled/chat/<id>`. */

import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { closeSheets } from "../shell/close-sheets";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, ownerAt, runAt, runHash, selectTab } from "../shell/tab-store";
import { view } from "../daemon";
import { focusChat, shownElsewhere } from "../windows/windows";
import { blankOf, flagValue } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";

const PREFIX = "#scheduled";

/** The schedule `#scheduled/<id>` names, a link to change it; null for any other address. */
export function scheduledPageOf(hash: string): string | null {
  if (!hash.startsWith(`${PREFIX}/`) || runAt(hash) !== null) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length + 1)) || null;
  } catch {
    return null;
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
  openPage("scheduled");
}
export const editInPage = (id: string): void => openScheduled(id);
/** Back to Scheduled's list, the schedule changed just now lit in it. */
export function backToSchedules(): void {
  const { item } = schedulePlace.get();
  if (item && window.location.hash === PREFIX && item !== scheduleDraft.get().id) litSchedule.set(item);
  openScheduled();
}

/** A schedule's chat, in Scheduled: its chat, not the tab last in front there. One window shows a chat at a time. */
export function openRun(chat: string): void {
  selectTab(chat, CHAT);
  if (shownElsewhere(chat) && currentOwner() !== chat) return void focusChat(chat);
  closeSheets();
  window.location.hash = runHash(chat);
}
/** `#thread/<a schedule's chat>`, from a link, search or a notice, becomes its address in Scheduled, with no hashchange. True: another window has it, and comes forward, this one back at `was`. */
export function takeRun(hash: string, was: string): boolean {
  const chat = hash.startsWith("#thread/") ? ownerAt(hash) : null;
  if (chat === null || !view.rows?.some((row) => row.id === chat && row.schedule)) return false;
  const elsewhere = shownElsewhere(chat) && ownerAt(was) !== chat;
  history.replaceState(null, "", `${location.pathname}${location.search}${elsewhere ? was : runHash(chat)}`);
  if (elsewhere) focusChat(chat);
  return elsewhere;
}

/** New schedule: the one being written, or a fresh one in the project the user is in. */
export function newSchedule(): void {
  const owner = currentOwner();
  const written = scheduleDraft.get();
  if (!flagValue(written.start, "--text") && !written.name) scheduleDraft.set(blankSchedule((isHome(owner) ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? ""));
  openScheduled(scheduleDraft.get().id);
}
