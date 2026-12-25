// What the app and the designs' pages say to each other, and what the app keeps of each design: what its page saves for
// itself. A design may be drawn in several frames at once (its card, its tab): they are all copies.
import { useSyncExternalStore } from "react";

import { type AppMessage, LIMITS, type PageMessage, pageMessage } from "../../../shared/design";
import { view } from "../daemon";

/** Kept over a restart, an entry for each design. */
const PLACE = "mockup.design:";
/** What each page keeps for itself, given back as its frame's name. */
const states = new Map<string, string>();
/** By a design's address: a new version may be another height. */
const heights = new Map<string, number>();
const showing = new Map<string, string>();
let touched: ReadonlySet<string> = new Set();

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** A design by its name in its round, so one drawn again keeps what the user did in it. */
export const designKey = (session: string, feature: number, name: string, round: number) => `${session}:${feature}:${name}${round > 1 ? `\n${round}` : ""}`;

const unsaved = new Set<string>();
let saving: ReturnType<typeof setTimeout> | undefined;
function save(): void {
  clearTimeout(saving);
  saving = undefined;
  // What a deleted chat left goes with the next change.
  for (const place of Object.keys(localStorage)) if (place.startsWith(PLACE) && view.rows && !view.rows.some((row) => place.startsWith(`${PLACE}${row.id}:`))) localStorage.removeItem(place);
  for (const key of unsaved) {
    try {
      localStorage.setItem(PLACE + key, states.get(key)!);
    } catch {
      // Full: it's kept till the app closes.
    }
  }
  unsaved.clear();
}
addEventListener("pagehide", save);

function keep(key: string, state: string): void {
  states.set(key, state);
  unsaved.add(key);
  saving ??= setTimeout(save, 300);
}

/** What a new frame of the design starts from: the page reads its name as it starts. */
export const stateOf = (key: string) => states.get(key) ?? localStorage.getItem(PLACE + key) ?? "";
/** A set of designs, by the version of the card that brought it. */
export const setKey = (session: string, feature: number, version: number | string = 0) => `${session}:${feature}:${version}`;
export const heightOf = (address: string) => heights.get(address);

/** The design a card or tab shows, by the set's own key, so both agree. */
export const useShowing = (set: string): string | undefined => useSyncExternalStore(subscribe, () => showing.get(set));
export const show = (set: string, name: string) => (showing.set(set, name), notify());
export const onShowing = subscribe;

/** A design played: seen alone over the whole tab. */
export type Played = { round: number; frame: string; name: string };
/** What the Mockups tab looks at in an app area: the older round the user chose, else the newest, and the design played. */
type Look = { round?: number; play?: Played };
const looks = new Map<string, Look>();
export const useLook = (session: string, feature: number) => useSyncExternalStore(subscribe, () => looks.get(`${session}:${feature}`));
export const look = (session: string, feature: number, at: Look) => (looks.set(`${session}:${feature}`, at), notify());

/** Thread rows whose design the user has used: they stay drawn when scrolled away, so what was clicked in them stays. */
export const useTouched = () => useSyncExternalStore(subscribe, () => touched);
export const touch = (row: string) => void (touched.has(row) || ((touched = new Set(touched).add(row)), notify()));

type Hear = (message: PageMessage) => void;
/** A design's running page, in its place or parked. */
export type Page = {
  key: string;
  address: string;
  /** In the Mockups tab's canvas, whose keys and drags the page then tells; else in the chat. */
  canvas: boolean;
  el: HTMLIFrameElement;
  hear: Hear;
  second: number;
  count: number;
  /** What it started from, then what it last kept. */
  state: string;
  ready?: boolean;
  /** One that threw as it started says it's ready all the same, with nothing in it. */
  threw?: boolean;
  /** Out of sight or parked. */
  paused?: boolean;
  /** How tall it said it is while it was played, at another size; 0: only what that size makes it. */
  said?: number;
  /** How much taller than its frame it last said it is, in its own place. */
  over?: number;
};
const pages = new Set<Page>();
export const post = (el: HTMLIFrameElement, message: AppMessage) => el.contentWindow?.postMessage({ mockup: 1, ...message }, "*");

/** Its animations stand still while nobody sees it. */
export function pausePage(page: Page, on: boolean): void {
  if (!!page.paused === on) return;
  page.paused = on;
  if (page.ready) post(page.el, { type: "pause", on });
}

/** The message, once it's small enough and well formed; the page may send anything. */
function read(data: unknown): PageMessage | null {
  try {
    return JSON.stringify(data).length > LIMITS.message ? null : pageMessage(data);
  } catch {
    return null;
  }
}

addEventListener("message", (event) => {
  if (!event.source) return;
  for (const page of pages) {
    if (page.el.contentWindow !== event.source) continue;
    const second = Math.floor(performance.now() / 1000);
    if (page.second !== second) Object.assign(page, { second, count: 0 });
    if (++page.count > LIMITS.perSecond) return;
    const message = read(event.data);
    if (!message) return;
    if (message.type === "state") keep(page.key, (page.state = message.state));
    if (page.threw) return;
    if (message.type === "error" && !page.ready) page.threw = true;
    if (message.type === "ready") {
      page.ready = true;
      if (page.paused) post(page.el, { type: "pause", on: true });
    }
    // One that starts in a hidden pane says 1: that isn't its height.
    if ((message.type === "ready" || message.type === "size") && message.h > 1) {
      const playing = !!page.el.closest("[data-playing]"), over = message.h - page.el.offsetHeight;
      // One sized by its window is as much taller than any frame: played, and just back, that is no new height.
      if ((playing || page.said !== undefined) && Math.abs(over - (page.over ?? 0)) <= 1) page.said = 0;
      else if (playing) page.said = message.h;
      else {
        Object.assign(page, { said: undefined, over });
        heights.set(page.address, message.h);
      }
    }
    return page.hear(message);
  }
});
/** A page back from being played: it says a height only when it's a new one, so its last word counts if it said no more. */
export function settle(page: Page): number | undefined {
  if (page.said) heights.set(page.address, page.said);
  page.said = undefined;
  return heights.get(page.address);
}

/** The user's real presses as last counted: what a page can't make up. */
let presses = 0;
const countPresses = async () => (await window.brigadier?.presses?.()) ?? presses + 1;
/** Whether the user pressed something since the last time a page asked for a link to open. */
export async function pressed(): Promise<boolean> {
  const was = presses;
  presses = await countPresses();
  return presses > was;
}

/** How many pages run on out of sight: about two chats' worth, each with its cards and its tab. */
const PARKED = 12;
/** Oldest first. */
const parked: Page[] = [];
const parking = Object.assign(document.createElement("div"), { className: "design-parking", inert: true, ariaHidden: "true" });
document.body.append(parking);
// `inert` doesn't stop a page that takes the keyboard by itself: it goes back to what had it.
let left: EventTarget | null = null;
addEventListener("focusout", ({ target }) => {
  left = target;
  setTimeout(() => (left = null));
});
addEventListener("blur", () => {
  if (!parking.contains(document.activeElement)) return;
  const back = left;
  setTimeout(() => {
    window.focus();
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  });
});

const end = (page: Page) => (pages.delete(page), page.el.remove());

/** The design's page in `box`: the one parked from the same kind of place, as it was left, else a new one. */
export function openPage(key: string, address: string, box: HTMLElement, hear: Hear): Page {
  void countPresses().then((count) => (presses = count));
  const canvas = !!box.closest(".board-stage");
  const state = stateOf(key);
  // Not one whose design was used in its other place since: a new one starts from there.
  const at = parked.findLastIndex((page) => page.address === address && page.canvas === canvas && page.state === state);
  if (at >= 0) {
    try {
      box.moveBefore(parked[at]!.el, null);
      return Object.assign(parked.splice(at, 1)[0]!, { key, hear });
    } catch {
      // The box isn't in the document yet: a new page.
    }
  }
  const el = Object.assign(document.createElement("iframe"), { name: state, sandbox: "allow-scripts allow-forms", src: address });
  const page: Page = { key, address, canvas, el, hear, second: 0, count: 0, state };
  pages.add(page);
  box.append(el);
  return page;
}

/** Its place goes: the page runs on, parked, for when the place comes back. Called while it's still in the document. */
export function leavePage(page: Page): void {
  page.hear = () => {};
  const { el } = page;
  if (!page.ready || page.state !== stateOf(page.key)) return end(page);
  el.blur();
  el.inert = false;
  pausePage(page, true);
  try {
    parking.moveBefore(el, null);
  } catch {
    return end(page);
  }
  parked.push(page);
  if (parked.length > PARKED) end(parked.shift()!);
}

/** What lies under a point of the page, its silent hint for the agent; "" when it doesn't answer in time. */
export function under(el: HTMLIFrameElement | null, x: number, y: number): Promise<string> {
  return new Promise((resolve) => {
    const done = (hint: string) => (clearTimeout(late), removeEventListener("message", heard), resolve(hint));
    const heard = (event: MessageEvent) => {
      if (!el || event.source !== el.contentWindow) return;
      const message = read(event.data);
      if (message?.type === "at") done(message.under);
    };
    const late = setTimeout(() => done(""), 300);
    addEventListener("message", heard);
    if (el) post(el, { type: "spot", x, y });
  });
}
