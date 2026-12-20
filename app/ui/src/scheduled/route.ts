/* The Scheduled page: `#scheduled`, and `#scheduled/<id>` with a schedule picked. */

import { useSyncExternalStore } from "react";

import { setHomeDraft } from "../home/start";
import { store } from "../onboarding/api";
import { HOME, openTab } from "../shell/tab-store";
import type { When } from "../../../shared/schedules";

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

/** Opens the page, on schedule `id` where given. */
export function openScheduled(id?: string): void {
  window.location.hash = id ? `${PREFIX}/${encodeURIComponent(id)}` : PREFIX;
}

/** Edit from outside the page, a schedule's id: the page opens on it, then opens its form. */
export const formAsked = store<string | false>(false);
export function editInPage(id: string): void {
  formAsked.set(id);
  openScheduled(id);
}

/** What a new schedule's tab starts from, a starter's, by the tab's id; read once as it opens. */
export type Seed = { name: string; prompt: string; when: When; same?: boolean };
export const seeds = new Map<string, Seed>();

/** New schedule, from anywhere: a tab of its own beside New chat's (new.tsx). */
export function newSchedule(): void {
  newScheduleFrom();
}
export function newScheduleFrom(seed?: Seed): void {
  // A PR's review draft holds Home's tabs while it shows: Home's own take this one.
  setHomeDraft({ review: undefined });
  const id = openTab(HOME, "schedule");
  if (seed) seeds.set(id, seed);
  window.location.hash = "";
}

/* A schedule that hasn't run yet, in a chat's place: `#schedule/<id>`. */
const WAIT = "#schedule/";
export const waitingOf = (hash: string): string | null => (hash.startsWith(WAIT) ? decodeURIComponent(hash.slice(WAIT.length)) : null);
export const openWaiting = (id: string) => void (window.location.hash = WAIT + encodeURIComponent(id));
const onHash = (change: () => void) => (addEventListener("hashchange", change), () => removeEventListener("hashchange", change));
/** The schedule whose wait shows, or null. */
export const useWaiting = () => useSyncExternalStore(onHash, () => waitingOf(window.location.hash));
