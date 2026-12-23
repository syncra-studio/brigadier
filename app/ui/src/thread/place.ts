import { covered } from "../../../shared/find";
import type { Item } from "./item";
import { numberOf, type Line } from "./lines";
import { reduced } from "./slide";

/** Sessions just started from Home, by session id, with their first message's id: placed once the thread opens. */
const toPlace = new Map<string, string>();
export const placeOnOpen = (id: string, cid: string) => void toPlace.set(id, cid);
export function takePlace(id: string): string | undefined {
  const cid = toPlace.get(id);
  toPlace.delete(id);
  return cid;
}

/** A row to bring into view, by session: its `n`. Show in chat sets it; the thread goes there and takes it. */
const toShow = new Map<string, number>();
const showListeners = new Set<() => void>();
export function showRow(id: string, n: number): void {
  toShow.set(id, n);
  showListeners.forEach((listener) => listener());
}
export const shownRow = (id: string | undefined): number | undefined => (id === undefined ? undefined : toShow.get(id));
export function takeShown(id: string): void {
  if (toShow.delete(id)) showListeners.forEach((listener) => listener());
}
export const onShow = (listener: () => void) => (showListeners.add(listener), () => void showListeners.delete(listener));

/** Which drawn line shows row `n`: its own, the closed fold or the group holding it, else the next one drawn. */
export function drawnAt(lines: readonly Line[], items: readonly Item[], n: number): number {
  const own = lines.findIndex((line) => (line.type === "item" && (line.batch ?? [line.item]).some((each) => each.n === n)) || (line.type === "group" && n >= line.item.span[0] && n <= line.item.span[1]) || covered(line, items).some((each) => each.n === n));
  const next = own < 0 ? lines.findIndex((line) => (numberOf(line) ?? 0) >= n) : own;
  return next < 0 ? lines.length - 1 : next;
}

let arrivals = 0;
/** Row `id`, once drawn and still, takes the focus and lights up for a moment, so it's plain where a jump led. */
export async function arrive(scroller: Element | null, id: string) {
  const mine = ++arrivals;
  let last: number | undefined;
  for (let still = 0, frames = 0; still < 3; frames++) {
    await new Promise(requestAnimationFrame);
    if (frames > 120 || mine !== arrivals || !scroller?.isConnected) return;
    const top = scroller.querySelector(`[data-item="${CSS.escape(id)}"]`)?.getBoundingClientRect().top;
    still = top !== undefined && top === last ? still + 1 : 0;
    last = top;
  }
  const row = scroller!.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)!;
  row.tabIndex = -1;
  row.classList.add("outline-none");
  row.focus({ preventScroll: true });
  const lit = { backgroundColor: "var(--color-fill-active)", boxShadow: "0 0 0 8px var(--color-fill-active)", borderRadius: "var(--radius-control)" };
  row.firstElementChild?.animate([lit, { ...lit, offset: 0.6 }, { ...lit, backgroundColor: "transparent", boxShadow: "0 0 0 8px transparent" }], { duration: 1800 });
}

/** How a jump to row `id` moves: gliding where it's near enough to be drawn already. */
export const glides = (scroller: Element | null, id: string) => !reduced() && Boolean(scroller?.querySelector(`[data-item="${CSS.escape(id)}"]`));
