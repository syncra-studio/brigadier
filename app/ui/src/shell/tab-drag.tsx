import { Component, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { bringTab, giveTabToChat, takeBackTab } from "../browser/give";
import { browserPage } from "../browser/pages";
import { SLIDE } from "./tab-group";
import { grab } from "../components/grab";
import { aim, land, tabHeld } from "../splits/layout";
import { rowOf } from "../splits/move";
import { paneOf } from "../../../shared/splits";
import { frontOwner, groupOf, holderOf, isMoved, moveGroup, moveTab, stripOf, type Tab, type TabGroup, type useTabs } from "./tab-store";

/*
 * Dragging along the tab strip. What's held is drawn where it would land, in the group it would join, all along, so a
 * drop moves nothing but what's held, from the pointer to its place; `TabSlides` eases every other move.
 */

/** The strip's items in order: each tab, and before each group's first, the group's chip by its key. */
type Chip = { id: string; key: string; group: TabGroup; tabs: Tab[] };
export type Item = Tab | Chip;
/** What's held, a tab or a whole group by its chip, and where it would land: before the `at`th of the rest, in group `into`. */
export type Held = { id: string; at: number; into?: string | undefined };
const CHIP = "group:";
export const isChip = (item: Item | undefined): item is Chip => item !== undefined && "key" in item;
const keyOf = (item: Item | undefined) => (item && !isChip(item) ? groupOf(item) : undefined);
/** Whether `item` is what's held, or in the group that is. */
export const isHeld = (held: Held | null, item: Item | undefined) => Boolean(held && item && (item.id === held.id || CHIP + (keyOf(item) ?? "") === held.id));
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const listed = ({ tabs, groups }: ReturnType<typeof useTabs>): Item[] =>
  tabs.flatMap((tab, at) => {
    const key = groupOf(tab);
    const group = key ? groups[key] : undefined;
    if (!key || !group || groupOf(tabs[at - 1]) === key) return [tab];
    return [{ id: CHIP + key, key, group, tabs: tabs.filter((each) => groupOf(each) === key) }, tab];
  });

/** The strip's items, what's held where it would land. Its group's chip stays until the drop, even with no other tab. */
export function itemsOf(now: ReturnType<typeof useTabs>, held: Held | null): Item[] {
  const items = listed(now);
  if (!held) return items;
  const block = items.filter((item) => isHeld(held, item)).map((item) => (isChip(item) || item.id !== held.id || held.into === groupOf(item) ? item : { ...item, driver: held.into }) as Item);
  return items.filter((item) => !isHeld(held, item)).toSpliced(held.at, 0, ...block);
}

type Place = Pick<Held, "at" | "into"> & { left: number };
/** Where what's held can land, by its left edge there: between each two, and at an open group's end twice, in it and `past` it. */
function placesOf(held: Held, items: Item[], joins: (key: string) => boolean, widthOf: (id: string) => number, past: number): Place[] {
  const rest = items.filter((item) => !isHeld(held, item));
  const places: Place[] = [];
  let x = 0;
  for (let at = 0; at <= rest.length; at += 1) {
    const [before, next] = [rest[at - 1], rest[at]];
    const key = isChip(before) ? before.key : keyOf(before);
    const whole = held.id.startsWith(CHIP);
    if (key && !whole && joins(key)) places.push({ at, into: key, left: x });
    if (!key || keyOf(next) !== key) places.push({ at, left: x + (key || whole ? past : 0) });
    if (next) x += widthOf(next.id);
  }
  return places;
}

/** The place for a left edge at `x`, from the one it's in: past halfway to the next, or at a group's edge, a quarter of
 *  its own width from where it would rest, so it neither flickers there nor joins or leaves by a nudge. */
function placeAt(places: Place[], from: number, x: number, width: number): number {
  let at = from;
  const edge = (a: Place, b: Place) => (a.at === b.at ? width / 4 : (b.left - a.left) / 2 + 2);
  while (places[at + 1] && x > places[at]!.left + edge(places[at]!, places[at + 1]!)) at += 1;
  while (places[at - 1] && x < places[at]!.left - edge(places[at - 1]!, places[at]!)) at -= 1;
  return at;
}

const isOver = (x: number, y: number) => (box: DOMRect) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
const idOf = (element: Element) => (element instanceof HTMLElement ? (element.dataset.tabId ?? (element.dataset.group === undefined ? "" : CHIP + element.dataset.group)) : "");
/** Whether `composer` is `owner`'s, whose strip is in `pane` of a split: there, or over one of its pages. Out of a split, any is. */
const isIts = (composer: Element, pane: Element | null, owner: string) => !pane || pane.contains(composer) || composer.closest<HTMLElement>("[data-slot=browser-chat]")?.dataset.owner === owner;
/** `fields`: the composers a page can be let go over, where they were as the drag began. */
type Grip = { held: Held; fields: DOMRect[]; x: number; y: number; from: number; grab: number; since: number; last: number };

/** The strip's tabs without those joined with the chat, which stand before it (tab-bar.tsx). */
const looseOf = (owner: string) => {
  const now = stripOf(owner);
  return { ...now, tabs: now.tabs.filter((tab) => !isMoved(owner, tab.id)) };
};
/** The strip's drag: 5 from the press, so a click stays one; Escape, or the window losing the pointer, puts it back. */
export function useTabDrag(owner: string, strip: RefObject<HTMLDivElement | null>) {
  const [held, setHeld] = useState<Held | null>(null);
  const grip = useRef<Grip | null>(null);
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), [owner]);
  const holding = held !== null;
  useEffect(() => {
    if (!holding) return;
    grab(true);
    return () => grab(false);
  }, [holding]);

  /** Puts what's held at the pointer, as far as its places go, and in the place that's nearest. */
  const follow = (settling: boolean) => {
    const [list, now] = [strip.current, grip.current];
    if (!list || !now?.since) return;
    const { groups, tabs } = looseOf(owner);
    const items = listed({ groups, tabs, active: "" });
    const tab = tabs.find((each) => each.id === now.held.id);
    // A page's own tab is in no agent's reach: only one of the run's chat joins its agents' groups.
    const web = tab?.kind === "browser" && holderOf(owner, tab.id) === frontOwner(owner) && /^https?:/i.test(browserPage(tab.id)?.url || tab.target || "");
    const widths = new Map([...list.children].map((element) => [idOf(element), element.getBoundingClientRect().width]));
    const widthOf = (id: string) => widths.get(id) ?? 0;
    const block = items.filter((item) => isHeld(now.held, item));
    if (!block.length) return stop.current?.();
    const width = block.reduce((sum, item) => sum + widthOf(item.id), 0);
    const places = placesOf(now.held, items, (key) => !groups[key]?.folded && (web || key === groupOf(tab)), widthOf, parseFloat(getComputedStyle(document.documentElement).fontSize));
    const origin = list.getBoundingClientRect().left - list.scrollLeft;
    // The way to the press that started it is caught up in a slide's time, not at once.
    const late = now.from * Math.max(0, 1 - (performance.now() - now.since) / SLIDE.duration) ** 2;
    const x = now.x - now.grab - late - origin;
    const [first, last] = [places[0]!.left, places.at(-1)!.left];
    const room = width < list.clientWidth;
    const left = Math.max(Math.min(x, last, room ? list.scrollLeft + list.clientWidth - width : last), first, room ? list.scrollLeft : first);
    const elements = [...list.children].filter((element) => block.some((item) => item.id === idOf(element)));
    const own = Number(elements[0]?.getAttribute("data-held") ?? 0);
    const shift = origin + left - (elements[0]!.getBoundingClientRect().left - own);
    for (const element of elements) element.setAttribute("data-held", shift.toFixed(2));
    // Last in its group and left of its place, the outline still ends at its place.
    const into = now.held.into;
    const ends = into !== undefined && !(elements.at(-1)!.nextElementSibling as HTMLElement | null)?.matches(`.session-tab[data-end="${CSS.escape(endOf(into))}"]`);
    for (const wash of list.querySelectorAll<HTMLElement>("[data-wash]")) wash.setAttribute("data-back", String(ends && wash.dataset.wash === into ? Math.max(0, -shift) : 0));
    if (settling) return;
    const was = places.findIndex((place) => place.at === now.held.at && place.into === into);
    const place = places[placeAt(places, Math.max(was, 0), x, width)]!;
    if (place.at === now.held.at && place.into === into) return;
    // Its slides call this again, once it's drawn there.
    now.held = { ...now.held, at: place.at, into: place.into };
    flushSync(() => setHeld(now.held));
  };

  const drop = ({ held: { id, at, into }, fields, x, y }: Grip) => {
    const { tabs, groups } = looseOf(owner);
    const rest = listed({ tabs, groups, active: "" }).filter((item) => !isHeld({ id, at }, item));
    const to = rest.slice(0, at).filter((item) => !isChip(item)).length;
    if (id.startsWith(CHIP)) {
      const key = id.slice(CHIP.length);
      if (to !== tabs.findIndex((tab) => groupOf(tab) === key)) moveGroup(owner, key, to);
      return;
    }
    const tab = tabs.find((each) => each.id === id);
    if (!tab) return;
    // Let go over its chat's block, where it's shown to land: a part of its own there.
    if (aim.get()?.id === paneOf(owner, id)) return land();
    // A browser tab let go over the composer goes to the session's agent, as its menu's Give does [D775].
    // Never over the composer of another chat of the split.
    const pane = strip.current?.closest("[data-slot=split-block]") ?? null;
    const composer = document.elementsFromPoint(x, y).map((each) => each.closest('[data-slot="composer-card"]')).find(Boolean);
    if (tab.kind === "browser" && !tab.driver && (fields.some(isOver(x, y)) || (composer && isIts(composer, pane, owner)))) return giveTabToChat(holderOf(owner, id), id);
    // In a split, out of its own bar and nowhere it can land, over another session say, it goes back.
    if (pane && tabHeld.get()?.out) return;
    // One brought into an agent's group is that agent's; one dragged out of it, the user's [mockup-rebuild D17].
    const regroup = into !== groupOf(tab);
    if (regroup && into) bringTab(holderOf(owner, id), id, into);
    if (regroup && !into) takeBackTab(holderOf(owner, id), id);
    if (regroup || to !== tabs.indexOf(tab)) moveTab(owner, id, to);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const handle = event.target instanceof Element ? event.target.closest('[role="tab"], .tab-group-chip > button') : null;
    const list = strip.current;
    const element = list && [...list.children].find((each) => each.contains(handle));
    if (!handle || !element || event.button !== 0 || !event.isPrimary || event.ctrlKey) return;
    stop.current?.();
    const { pointerId, clientX, clientY } = event;
    const id = idOf(element);
    const items = listed(looseOf(owner));
    const at = items.findIndex((item) => item.id === id);
    if (at < 0) return;
    const now: Grip = { held: { id, at, into: keyOf(items[at]) }, fields: [], x: clientX, y: clientY, from: 0, grab: clientX - element.getBoundingClientRect().left, since: 0, last: 0 };
    grip.current = now;
    const listening = new AbortController();
    const { signal } = listening;
    const end = (dropped: boolean) => {
      if (grip.current !== now) return;
      grip.current = null;
      listening.abort();
      if (!now.since) return;
      flushSync(() => {
        if (dropped) drop(now);
        tabHeld.set(null);
        setHeld(null);
      });
    };
    stop.current = () => end(false);
    // Out of its strip's row, a tab can land beside its chat (splits/drop.tsx); a page not over the composer, which takes it.
    const title = handle.getAttribute("aria-label") ?? "";
    // Its row as the drag began: a split's panes move to make room.
    const { top, bottom } = rowOf(list.closest("header") ?? list);
    const carry = () => {
      if (id.startsWith(CHIP)) return;
      tabHeld.set({ id: paneOf(owner, id), whole: false, title, x: now.x, y: now.y, out: (now.y < top || now.y >= bottom) && !now.fields.some(isOver(now.x, now.y)) });
    };
    const tick = (time: number) => {
      if (grip.current !== now) return;
      // At an edge of a strip that scrolls, it scrolls on, faster nearer it.
      const { left, right } = list.getBoundingClientRect();
      const near = 40;
      const pull = Math.min(1, Math.max(0, 1 - (right - now.x) / near)) - Math.min(1, Math.max(0, 1 - (now.x - left) / near));
      if (pull && list.scrollWidth > list.clientWidth) list.scrollLeft += pull * Math.min(50, time - now.last);
      now.last = time;
      follow(false);
      requestAnimationFrame(tick);
    };
    addEventListener("pointermove", (move) => {
      if (move.pointerId !== pointerId) return;
      [now.x, now.y] = [move.clientX, move.clientY];
      if (now.since) return carry();
      if (Math.hypot(now.x - clientX, now.y - clientY) < 5) return;
      // The strip takes the pointer: the tabs passed don't light up, and the release is no click.
      list.setPointerCapture(pointerId);
      [now.since, now.last, now.from] = [performance.now(), performance.now(), 5 * Math.sign(now.x - clientX)];
      follow(true);
      flushSync(() => setHeld(now.held));
      const tab = items[at];
      const pane = list.closest("[data-slot=split-block]");
      if (tab && !isChip(tab) && tab.kind === "browser" && !tab.driver) now.fields = [...document.querySelectorAll('[data-slot="composer-card"]')].filter((each) => isIts(each, pane, owner) && !each.closest("[inert]")).map((each) => each.getBoundingClientRect());
      carry();
      requestAnimationFrame(tick);
    }, { signal });
    addEventListener("pointerup", (up) => up.pointerId === pointerId && end(true), { signal });
    addEventListener("pointercancel", (gone) => gone.pointerId === pointerId && end(false), { signal });
    addEventListener("blur", () => end(false), { signal });
    addEventListener("keydown", (key) => {
      if (key.key !== "Escape" || !now.since) return;
      key.preventDefault();
      key.stopPropagation();
      end(false);
    }, { signal, capture: true });
  };
  return { held, onPointerDown, follow };
}

/** The anchor a group's outline ends at: its chip, then each of its tabs, the last one winning (tab-group-wash). */
export const endOf = (key: string) => `--tabs-end-${CSS.escape(key)}`;
/** And the one it starts at, its chip. */
export const startOf = (key: string) => `--tabs-start-${CSS.escape(key)}`;

type Spot = { left: number; right: number };
/** Each child of the strip as it shows, from the strip's scrolled start. */
function spotsOf(list: HTMLElement): Map<Element, Spot> {
  const origin = list.getBoundingClientRect().left - list.scrollLeft;
  return new Map(
    [...list.children].map((element) => {
      const { left, right } = element.getBoundingClientRect();
      return [element, { left: left - origin, right: right - origin }];
    }),
  );
}

/**
 * Slides the strip's tabs, chips and groups' outlines from where they show to where a new `order` has them, on top of
 * any slide still on, so one that turns round never jumps. Moves come from a drag, its drop, the keyboard and Rust.
 */
export class TabSlides extends Component<{ strip: RefObject<HTMLDivElement | null>; order: string; held: Held | null; still: boolean; follow: (settling: boolean) => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate(was: TabSlides["props"]): Map<Element, Spot> | null {
    const { strip, order, held } = this.props;
    return strip.current && (was.order !== order || was.held !== held) ? spotsOf(strip.current) : null;
  }

  override componentDidUpdate(_was: TabSlides["props"], _state: unknown, before: Map<Element, Spot> | null) {
    const { strip, held, still, follow } = this.props;
    const list = strip.current;
    if (!before || !list) return;
    if (!held) for (const element of list.querySelectorAll("[data-held], [data-back]")) ["data-held", "data-back"].forEach((name) => element.removeAttribute(name));
    const slides = !still && !reduced();
    const slide = (element: Element, side: "left" | "marginLeft" | "marginRight", by: number) => Math.abs(by) > 0.1 && element.animate({ [side]: [`${by}px`, "0px"] }, { ...SLIDE, composite: "add" });
    const washes = [...list.querySelectorAll("[data-wash]")];
    follow(true);
    if (!slides) return;
    for (const [element, { left }] of spotsOf(list)) if (!washes.includes(element) && !element.hasAttribute("data-held")) slide(element, "left", (before.get(element)?.left ?? left) - left);
    // Last, as they end where their tabs now show.
    const now = spotsOf(list);
    for (const wash of washes) {
      const [from, to] = [before.get(wash), now.get(wash)!];
      if (!from) continue;
      slide(wash, "marginLeft", from.left - to.left);
      slide(wash, "marginRight", to.right - from.right);
    }
  }

  override render() {
    return this.props.children;
  }
}
