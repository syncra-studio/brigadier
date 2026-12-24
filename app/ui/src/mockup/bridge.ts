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

/** A design by its name in its set, so one drawn again keeps what the user did in it. */
export const designKey = (session: string, feature: number, name: string) => `${session}:${feature}:${name}`;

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
export const setKey = (session: string, feature: number, version = 0) => `${session}:${feature}:${version}`;
export const heightOf = (address: string) => heights.get(address);

/** The design a card or tab shows, by the set's own key, so both agree. */
export const useShowing = (set: string): string | undefined => useSyncExternalStore(subscribe, () => showing.get(set));
export const show = (set: string, name: string) => (showing.set(set, name), notify());
export const onShowing = subscribe;

/** Thread rows whose design the user has used: they stay drawn when scrolled away, so what was clicked in them stays. */
export const useTouched = () => useSyncExternalStore(subscribe, () => touched);
export const touch = (row: string) => void (touched.has(row) || ((touched = new Set(touched).add(row)), notify()));

type Frame = { key: string; address: string; el: HTMLIFrameElement; hear: (message: PageMessage) => void; second: number; count: number; /** It threw as it started: the height it says is of nothing. */ threw?: boolean };
const frames = new Set<Frame>();
const post = (el: HTMLIFrameElement, message: AppMessage) => el.contentWindow?.postMessage({ mockup: 1, ...message }, "*");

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
  for (const frame of frames) {
    if (frame.el.contentWindow !== event.source) continue;
    const second = Math.floor(performance.now() / 1000);
    if (frame.second !== second) Object.assign(frame, { second, count: 0 });
    if (++frame.count > LIMITS.perSecond) return;
    const message = read(event.data);
    if (!message) return;
    if (message.type === "state") keep(frame.key, message.state);
    if (message.type === "error" && !heights.has(frame.address)) frame.threw = true;
    if ((message.type === "ready" || message.type === "size") && !frame.threw) heights.set(frame.address, message.h);
    return frame.hear(message);
  }
});

/** The user's real presses as last counted: what a page can't make up. */
let presses = 0;
const countPresses = async () => (await window.brigadier?.presses?.()) ?? presses + 1;
/** Whether the user pressed something since the last time a page asked for a link to open. */
export async function pressed(): Promise<boolean> {
  const was = presses;
  presses = await countPresses();
  return presses > was;
}

/** Joins a design's frame to the state its key names, until the returned stop. */
export function connect(key: string, address: string, el: HTMLIFrameElement, hear: Frame["hear"]): () => void {
  const frame: Frame = { key, address, el, hear, second: 0, count: 0 };
  frames.add(frame);
  void countPresses().then((count) => (presses = count));
  return () => void frames.delete(frame);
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
