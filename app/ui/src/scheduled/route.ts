/* The Scheduled page: `#scheduled`, and `#scheduled/<id>` with a schedule picked. */

import { useSyncExternalStore } from "react";

import { store } from "../onboarding/api";
import { CHAT } from "../shell/tab-kinds";
import { HOME, openTab, tabsOf } from "../shell/tab-store";
import { spring, SPRINGS } from "../sidebar/motion";
import { reduced } from "../thread/slide";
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
  left = homeComposer()?.getBoundingClientRect() ?? null;
  const id = openTab(HOME, "schedule");
  if (seed) seeds.set(id, seed);
  window.location.hash = "";
}

/** New chat's composer, the one under its greeting (as theme.css finds it), while New chat is the page showing. */
const homeComposer = () =>
  !window.location.hash && tabsOf(HOME).active === CHAT ? [...document.querySelectorAll<HTMLElement>('h1 + .home-composer [data-slot="composer"]')].find((each) => each.checkVisibility()) : undefined;
/** Where New chat's composer stood as New schedule was asked for there. */
let left: DOMRect | null = null;

/** `el` drawn where `from` is, gliding to its own place and width; both pages centre their composer. */
function glide(el: HTMLElement, from: DOMRect) {
  const to = el.getBoundingClientRect();
  // Its width is its content's, inside its padding.
  const pad = to.width - parseFloat(getComputedStyle(el).width);
  const by = [from.left + from.width / 2 - to.left - to.width / 2, from.top - to.top];
  if (reduced() || Math.max(...by.map(Math.abs), Math.abs(from.width - to.width)) < 1) return;
  el.animate([{ translate: `${by[0]}px ${by[1]}px`, width: `${from.width - pad}px` }, { translate: "0px 0px", width: `${to.width - pad}px` }], spring(SPRINGS.space));
}

/**
 * On what New schedule draws beside its composer, mounted and gone with it: as it shows, the composer glides down from where
 * New chat's stood, when asked for there; as New chat shows again, New chat's glides back up from it [the owner's picture].
 */
export function glideOver(el: HTMLElement | null) {
  const composer = el?.parentElement?.querySelector<HTMLElement>('[data-slot="composer"]');
  if (left && composer) glide(composer, left);
  left = null;
  return () => {
    const home = composer && homeComposer();
    if (home) glide(home, composer.getBoundingClientRect());
  };
}

/* A schedule that hasn't run yet, in a chat's place: `#schedule/<id>`. */
const WAIT = "#schedule/";
export const waitingOf = (hash: string): string | null => (hash.startsWith(WAIT) ? decodeURIComponent(hash.slice(WAIT.length)) : null);
export const openWaiting = (id: string) => void (window.location.hash = WAIT + encodeURIComponent(id));
const onHash = (change: () => void) => (addEventListener("hashchange", change), () => removeEventListener("hashchange", change));
/** The schedule whose wait shows, or null. */
export const useWaiting = () => useSyncExternalStore(onHash, () => waitingOf(window.location.hash));
