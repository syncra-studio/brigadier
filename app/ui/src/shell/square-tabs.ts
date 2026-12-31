import { type RefObject, useLayoutEffect, useState } from "react";

import { CHIP, isChip, type Item } from "./tab-drag";
import { groupOf, isFolded, type Tab, type useTabs } from "./tab-store";

/* The square tabs, one of two looks being tried (main.ts's BRIGADIER_TABS): the switch, and what fits in their strip,
   which never scrolls. How they're drawn is theme.css's, under :root[data-tabs="square"]. */
export const SQUARE = Boolean(window.brigadier?.square);
if (SQUARE) document.documentElement.dataset.tabs = "square";

/** Least widths, theme.css's: a tab in back, the front one, and a chip with no name. */
const LEAST = 14;
const LEAST_FRONT = 38;
const LEAST_CHIP = 34;
/** From this many tabs on, no rules between them. */
const MANY = 19;

/** A chip's width with its name, up to theme.css's 120, whether it shows it now or not. */
function chipWidth(chip: Element): number {
  const [name, ...extras] = chip.querySelector("button")!.children;
  const shown = extras.filter((extra) => extra.hasAttribute("data-shown")).map((extra) => 5 + ((extra.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0));
  return 14 + Math.min(120, 12 + name!.scrollWidth + shown.reduce((sum, width) => sum + width, 0));
}

/**
 * What a square strip shows in its room: past the least widths its last tabs are `tucked` away, never the front one, and in
 * a room too narrow for them the chips drop their names (`tight`), then the last go too, each with its tabs, never the
 * front tab's. By the tabs' own order, not `items`' while one is dragged, so nothing comes or goes under the drag.
 * `lastOf`: how a group's line ends, at a tab in "front" or in "back"; none with no tab to run under.
 */
export function useFit(list: RefObject<HTMLDivElement | null>, items: Item[], now: ReturnType<typeof useTabs>) {
  const [{ fits, tight, chipsFit }, setFit] = useState({ fits: Infinity, tight: false, chipsFit: Infinity });
  const { active: front, groups, tabs } = now;
  const open = tabs.filter((tab) => !isFolded(now, tab));
  const fronted = open.some((tab) => tab.id === front);
  const frontKey = groupOf(tabs.find((tab) => tab.id === front));
  // On every draw, as the first tab's own element changes with what the place is.
  useLayoutEffect(() => {
    const strip = list.current;
    const row = strip?.parentElement;
    if (!SQUARE || !strip || !row) return;
    const first = strip.firstElementChild as HTMLElement;
    const last = row.querySelector(':scope > [role="status"]') ?? row.querySelector(".session-tab-new")!;
    const chips = [...strip.querySelectorAll('[data-slot="tab-group-chip"]:not([data-closing])')];
    const measure = () => {
      const [from, to] = [strip.getBoundingClientRect(), last.getBoundingClientRect()];
      // "+" and what follows it, on whichever side the row ends.
      const after = Math.max(to.right - from.right, from.left - to.left);
      const room = row.clientWidth - after - (first.offsetWidth - 3) - (fronted ? LEAST_FRONT : 0);
      const named = chips.reduce((sum, chip) => sum + chipWidth(chip), 0);
      const tight = chips.length > 0 && named > room - (fronted ? 0 : LEAST_FRONT);
      const chipsFit = tight ? Math.max(0, Math.floor(room / LEAST_CHIP)) : Infinity;
      const fits = Math.max(0, Math.floor((room - (tight ? Math.min(chips.length, chipsFit) * LEAST_CHIP : named)) / LEAST));
      setFit((was) => (was.fits === fits && was.tight === tight && was.chipsFit === chipsFit ? was : { fits, tight, chipsFit }));
    };
    const observer = new ResizeObserver(measure);
    [row, first, last, ...chips].forEach((each) => observer.observe(each));
    measure();
    return () => observer.disconnect();
  });
  const keys = [...new Set(tabs.map(groupOf))].filter((key) => key !== undefined && key !== frontKey && groups[key]);
  const away = new Set(SQUARE ? keys.slice(Math.max(0, chipsFit - (frontKey && groups[frontKey] ? 1 : 0))) : []);
  const isAway = (tab: Tab) => away.has(groupOf(tab));
  const last = SQUARE ? open.filter((tab) => tab.id !== front && !isAway(tab)).slice(fits) : [];
  const tucked = new Set([...[...away].map((key) => CHIP + key), ...[...tabs.filter(isAway), ...last].map((tab) => tab.id)]);
  const seen = new Set(open.filter((tab) => !tucked.has(tab.id)).map((tab) => tab.id));
  const lastOf = (key: string) => {
    const end = SQUARE && items.findLast((item) => !isChip(item) && groupOf(item) === key && seen.has(item.id));
    return end ? (end.id === front ? "front" : "back") : undefined;
  };
  return { tight, tucked, many: SQUARE && seen.size >= MANY, lastOf };
}
