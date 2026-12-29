// What the app and the designs' pages say to each other, and what the app keeps of each design: what its page saves for
// itself.
import { useSyncExternalStore } from "react";

import { type AppMessage, LIMITS, type PageMessage, pageMessage } from "../../../shared/design";
import { view } from "../daemon";

/** Per-item state kept over a restart, written 300 ms later and on pagehide, with deleted chats cleared. */
export function keptStates(place: string) {
  const states = new Map<string, string>();
  const unsaved = new Set<string>();
  let saving: ReturnType<typeof setTimeout> | undefined;
  function save(): void {
    clearTimeout(saving);
    saving = undefined;
    const live = view.rows ? new Set(view.rows.map((row) => row.id)) : null;
    const gone = (key: string) => {
      const cut = key.indexOf(":");
      return live !== null && (cut < 0 || !live.has(key.slice(0, cut)));
    };
    if (live) {
      for (const key of states.keys()) if (gone(key)) states.delete(key);
      // What a deleted chat left goes with the next change, or when the window closes.
      for (const at of Object.keys(localStorage)) if (at.startsWith(place) && gone(at.slice(place.length))) localStorage.removeItem(at);
    }
    for (const key of unsaved) {
      if (gone(key)) continue;
      try {
        localStorage.setItem(place + key, states.get(key)!);
      } catch {
        // Full: it's kept till the app closes.
      }
    }
    unsaved.clear();
  }
  addEventListener("pagehide", save);
  return {
    get: (key: string): string | undefined => states.get(key) ?? localStorage.getItem(place + key) ?? undefined,
    keep: (key: string, state: string): void => {
      states.set(key, state);
      unsaved.add(key);
      saving ??= setTimeout(save, 300);
    },
  };
}

/** What each design's page keeps for itself, given back as its frame's name. */
const states = keptStates("mockup.design:");
/** By a design's address: a new version may be another height. */
const heights = new Map<string, number>();
const showing = new Map<string, string>();

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** A design by its name in its round, so one drawn again keeps what the user did in it. */
export const designKey = (session: string, feature: number, name: string, round: number) => `${session}:${feature}:${name}${round > 1 ? `\n${round}` : ""}`;

/** What a new frame of the design starts from: the page reads its name as it starts. */
export const stateOf = (key: string) => states.get(key) ?? "";
/** A round of designs. */
export const setKey = (session: string, feature: number, round: number) => `${session}:${feature}:${round}`;
export const heightOf = (address: string) => heights.get(address);

/** The design chosen in a round. */
export const useShowing = (set: string): string | undefined => useSyncExternalStore(subscribe, () => showing.get(set));
export const show = (set: string, name: string) => (showing.set(set, name), notify());
export const onShowing = subscribe;

/** A design played: seen alone over the whole tab. */
export type Played = { round: number; frame: string; name: string };
/** What the Mockups tab looks at in an app area: the older round the user chose, till one after `newest`, the newest then, takes its place; and the design played. */
type Look = { round?: number; newest: number; play?: Played };
const looks = new Map<string, Look>();
export const useLook = (session: string, feature: number) => useSyncExternalStore(subscribe, () => looks.get(`${session}:${feature}`));
export const look = (session: string, feature: number, at: Look) => (looks.set(`${session}:${feature}`, at), notify());

type Hear = (message: PageMessage) => void;
/** A design's running page. */
export type Page = {
  key: string;
  address: string;
  el: HTMLIFrameElement;
  hear: Hear;
  second: number;
  count: number;
  ready?: boolean;
  /** One that threw as it started says it's ready all the same, with nothing in it. */
  threw?: boolean;
  /** Out of sight. */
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
    if (message.type === "state") states.keep(page.key, message.state);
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

/** The design's page in `box`, as it was left. */
export function openPage(key: string, address: string, box: HTMLElement, hear: Hear): Page {
  void countPresses().then((count) => (presses = count));
  const el = Object.assign(document.createElement("iframe"), { name: stateOf(key), sandbox: "allow-scripts allow-forms", src: address });
  const page: Page = { key, address, el, hear, second: 0, count: 0 };
  pages.add(page);
  box.append(el);
  return page;
}
/** It ends with its place: nothing runs that isn't looked at. */
export const endPage = (page: Page) => (pages.delete(page), page.el.remove());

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
