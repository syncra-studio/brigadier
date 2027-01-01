/* The Scheduled page: what's open in it. */

import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, openTab, ownerAt, pageOwner, replaceTab, selectTab, tabsOf } from "../shell/tab-store";
import { view } from "../daemon";
import { focusChat, shownElsewhere } from "../windows/windows";
import { blankOf, flagValue } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import type { Brief } from "./state";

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

/** A run's chat, in a tab of its own beside the page's. */
export function openRun(chat: string): void {
  // Its chat, not the tab last in front there.
  selectTab(chat, CHAT);
  showRun(chat);
}
/** Another of a schedule's chats, in the tab one of them has, else in its own. */
export function openBeside({ ran }: Brief, chat: string): void {
  const owner = pageOwner("scheduled");
  const { tabs, active } = tabsOf(owner);
  const its = tabs.filter((tab) => tab.kind === "run" && ran.some((each) => each.run.session === tab.target));
  const tab = its.find((each) => each.id === active) ?? its[0];
  if (!tab || (shownElsewhere(chat) && currentOwner() !== chat)) return openRun(chat);
  selectTab(chat, CHAT);
  replaceTab(owner, tab.id, "run", chat);
  openPage("scheduled");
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

/** New schedule: the one being written, or a fresh one in the project the user is in. */
export function newSchedule(): void {
  const owner = currentOwner();
  const written = scheduleDraft.get();
  if (!flagValue(written.start, "--text") && !written.name) scheduleDraft.set(blankSchedule((isHome(owner) ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? ""));
  openScheduled(scheduleDraft.get().id);
}
