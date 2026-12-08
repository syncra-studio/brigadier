import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { bringTab, giveTabToChat, takeBackTab, ungroup } from "../browser/give";
import { useTabGroup } from "../browser/tab-icon";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenuItem } from "../components/menu";
import { ChevronLeft, ChevronRight, Plus, Spinner, X } from "../icons";
import { keysOf, matches, pressOf } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { useInMockup } from "../mockup/store";
import { BlankChatTab, ChatTab, CloseAllDialog, leave, noAutoscroll } from "./chat-tab";
import { OtherTab } from "./other-tab";
import { useCommandHeld, useTabKeys } from "./tab-keys";
import { CHAT, closeTab, foldGroup, HOME, groupOf, isFolded, moveGroup, moveTab, openTab, selectTab, type Tab, type TabGroup, tabOrder, tabsOf, useTabs, useTabsFromRust, useTabsProject, useTabsRead } from "./tab-store";
import { SLIDE } from "./tab-group";
import { blocked } from "./titlebar";
import { usePanelShown } from "./right-panel";
import { Toolbar } from "./toolbar";

/** The closing slide, --duration-session-tab-close: 0.1s [D49]. */
const CLOSING_MS = 100;

// The titlebar row: across the window's top from its start edge, everything on its middle
// line, its last button 8 from the window's end [D43 D44 D48 D823 D40].
export const BAR = "app-drag titlebar-clear fixed start-0 end-2 top-0 flex h-tab-bar items-center gap-2 win:pe-caption";
// A press is a click until it moves: a drag that started on the press would take the click.
export const SENSORS = [PointerSensor.configure({ activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })] })];
type Ask = (group: { name: string; key: string }) => void;
/** The strip's sortable items in order: each tab, and before each group's first, the group's chip by its key. */
type Item = Tab | string;
const CHIP = "group:";

/**
 * An agent's tab group's chip, a browser's [mockup-rebuild D12]: its agent's name on its colour, cut at 120 and whole
 * in a tip on hover, left of its tabs, and its agents' state: a spinner while one works, a dot while one waits on the user, a red one after one failed. A
 * click, Space or Enter folds the group to it or unfolds it; dragged, ⌘← or ⌘→, the whole group moves; right-click, the
 * group's menu: Ungroup and Close group, no name or colour, as agents own them [D793 D894 D901; mockup-rebuild D17].
 */
function GroupChip({ owner, driver, tabs, group, index, onAsk, onMove }: { owner: string; driver: string; tabs: readonly Tab[]; group: TabGroup; index: number; onAsk: Ask; onMove: (forward: boolean) => void }) {
  const { name, state } = useTabGroup(tabs);
  const folded = Boolean(group.folded);
  const { ref, handleRef } = useSortable({ id: CHIP + driver, index, transition: SLIDE });
  // Its whole name under it, only while the chip's 120 cuts it.
  const label = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState(false);
  const cut = () => (label.current ? label.current.scrollWidth > label.current.clientWidth : false);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span ref={ref} data-slot="tab-group-chip" data-group={driver} data-group-color={group.color} data-folded={folded || undefined} className="tab-group-chip" />}>
        <Tooltip open={tip} onOpenChange={(open) => setTip(open && cut())}>
          <TooltipTrigger
            render={
              <button
                ref={handleRef}
                type="button"
                aria-expanded={!folded}
                onMouseDown={noAutoscroll}
                onClick={() => foldGroup(owner, driver, !folded)}
                onKeyDown={(event) => {
                  const right = matches(event.nativeEvent, "group-right");
                  if (!right && !matches(event.nativeEvent, "group-left")) return;
                  event.preventDefault();
                  onMove(right !== (getComputedStyle(event.currentTarget).direction === "rtl"));
                }}
                className="focus-visible:focus-ring"
              >
                {state === "working" && <Spinner aria-label="Working" className="size-icon-sm shrink-0 motion-safe:animate-spin" />}
                <span ref={label} className="truncate">
                  {name}
                </span>
                {state && state !== "working" && <span aria-label={state === "failed" ? "Failed" : "Your turn"} data-failed={state === "failed" || undefined} className="tab-group-chip-dot" />}
              </button>
            }
          />
          <TooltipContent side="bottom">{name}</TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <GroupMenuItems owner={owner} tabs={tabs} onClose={() => onAsk({ name, key: driver })} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Which of the strip's sides hide tabs past them, by the screen's left and right: a sideways scroll's either way. */
function useMoreTabs(strip: RefObject<HTMLDivElement | null>): { left: boolean; right: boolean } {
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const list = strip.current;
    if (!list) return;
    const measure = () => {
      // Scrolled from its start: right to left, the start is the right and the scroll goes below 0.
      const past = Math.abs(list.scrollLeft);
      const room = list.scrollWidth - list.clientWidth;
      const [start, end] = [past > 1, past < room - 1];
      const [left, right] = getComputedStyle(list).direction === "rtl" ? [end, start] : [start, end];
      setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
    };
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    // Tabs coming, going, growing and shrinking change what's past the ends without the strip's own size changing.
    list.addEventListener("transitionend", measure);
    const resized = new ResizeObserver(measure);
    resized.observe(list);
    const changed = new MutationObserver(measure);
    changed.observe(list, { childList: true });
    return () => {
      list.removeEventListener("scroll", measure);
      list.removeEventListener("transitionend", measure);
      resized.disconnect();
      changed.disconnect();
    };
  }, [strip]);
  return more;
}

/** Where each strip's arrow click is taking it, until that scroll ends. */
const aims = new WeakMap<HTMLElement, number>();

/**
 * The strip scrolled past tabs on its `side`: an arrow there, as a browser's tab strip shows, a tab or chip along at a
 * click; none on a side with nothing past it [D44].
 */
function ScrollArrow({ side, strip }: { side: "left" | "right"; strip: RefObject<HTMLDivElement | null> }) {
  // Along to the next tab's or chip's start, or back to the one before, set just past the arrows' width, so no title
  // stops half under one.
  const go = (event: ReactMouseEvent<HTMLElement>) => {
    const list = strip.current;
    if (!list) return;
    const arrow = event.currentTarget.offsetWidth;
    const box = list.getBoundingClientRect();
    // From where the last click is still going, so quick clicks each take one more.
    const from = aims.get(list) ?? list.scrollLeft;
    // Each shown tab's and chip's start along the strip, as the scroll that sets it past the arrow; right to left too.
    const starts = [...list.children]
      .map((each) => each.getBoundingClientRect())
      .filter((rect) => rect.width > 0)
      .map((rect) => rect.left - box.left + list.scrollLeft - arrow)
      .sort((a, b) => a - b);
    const next = side === "right" ? starts.find((start) => start > from + 1) : starts.findLast((start) => start < from - 1);
    if (next === undefined) return;
    const room = list.scrollWidth - list.clientWidth;
    const [low, high] = getComputedStyle(list).direction === "rtl" ? [-room, 0] : [0, room];
    const to = Math.min(Math.max(next, low), high);
    if (Math.abs(to - list.scrollLeft) < 1) return aims.delete(list);
    aims.set(list, to);
    list.addEventListener("scrollend", () => aims.delete(list), { once: true });
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollTo({ left: to, behavior: reduced ? "auto" : "smooth" });
  };
  return (
    <span data-side={side} className="tab-strip-arrow">
      <TooltipIconButton look="bar" tooltip={side === "left" ? "Scroll left" : "Scroll right"} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={go}>
        {side === "left" ? <ChevronLeft /> : <ChevronRight />}
      </TooltipIconButton>
    </span>
  );
}

/** A group's menu, its tab's and its row's: Ungroup keeps its tabs open as the user's, Close group asks first [D901]. */
function GroupMenuItems({ owner, tabs, onClose }: { owner: string; tabs: readonly Tab[]; onClose: () => void }) {
  const key = groupOf(tabs[0]);
  return (
    <>
      {key && (
        <DropdownMenuItem inset onClick={() => ungroup(owner, key)}>
          Ungroup
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={onClose}>
        <X />
        Close group…
      </DropdownMenuItem>
    </>
  );
}

/** Keeps a removed tab only for its closing slide; one that wasn't there before grows in, as another set's tabs do
 *  when Home changes project [D836]. */
function useTabPresence<T extends { id: string }>(tabs: readonly T[]) {
  const [state, setState] = useState({ source: tabs, tabs, closing: new Set<string>(), entering: new Set<string>() });
  if (state.source !== tabs) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shown = [...tabs];
    const closing = new Set<string>();
    const entering = new Set(tabs.filter((tab) => !state.tabs.some((before) => before.id === tab.id)).map((tab) => tab.id));
    if (!reduced) {
      state.tabs.forEach((tab, index) => {
        if (!tabs.some((current) => current.id === tab.id)) {
          shown.splice(Math.min(index, shown.length), 0, tab);
          closing.add(tab.id);
        }
      });
    }
    setState({ source: tabs, tabs: shown, closing, entering });
  }
  useEffect(() => {
    if (!state.closing.size) return;
    const timer = setTimeout(() => setState((now) => ({ ...now, tabs: now.source, closing: new Set<string>() })), CLOSING_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return state;
}

/** Arrows, Home and End go along `ids`, the tabs as the bar shows them; Delete closes the focused one, but the first. */
const keysAlong = (ids: string[], active: string, select: (id: string) => void, close: (id: string) => void, front: () => string) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab") return;
  const list = event.currentTarget;
  const focus = (id: string) => requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"] [role="tab"]`)?.focus());
  if (matches(event.nativeEvent, "close-focused")) {
    const id = event.target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
    if (!id || id === ids[0]) return;
    event.preventDefault();
    close(id);
    return focus(front());
  }
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const at = ids.indexOf(event.target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId ?? active);
  const forward = (event.key === "ArrowRight") !== (getComputedStyle(list).direction === "rtl");
  const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (at + (forward ? 1 : -1) + ids.length) % ids.length;
  select(ids[next]!);
  focus(ids[next]!);
};

/** The one bar atop every page but Settings and a project's [D360 D854 D179]: the Chat tab, the tabs it opened, "+", the
 *  toolbar. Click shows, drag reorders, middle-click or Delete closes; the title, rename and ⋯ live on the Chat tab. */
/** `title`: a draft's Chat tab's, a PR's review chat's [D162]. */
export function TabBar({ owner, row, offline, title }: { owner: string; row?: SessionRow | undefined; offline: boolean; title?: string }): ReactNode {
  const tabsProject = useTabsProject();
  const project = owner === HOME ? tabsProject : (row?.project ?? null);
  const kept = useTabs(owner);
  // A mockup reviewer's tab is its Review sub-tab's, not the strip's [mockup-rebuild D23].
  // shortcut: ⌘-numbers and drags count Rust's whole list; a hidden tab sits at its group's end, so fix if one lands mid-strip.
  const inMockup = useInMockup(kept.tabs);
  const now = useMemo(() => ({ ...kept, tabs: kept.tabs.filter((tab) => !inMockup(tab)) }), [kept, inMockup]);
  const { tabs, active } = now;
  useTabsFromRust(owner);
  const archived = Boolean(row?.archived);
  useTabKeys(owner, archived);
  const presence = useTabPresence(tabs);
  // The open right panel takes the row's end, its own head there (mockup A).
  const panel = usePanelShown(owner);
  // By the tabs now, not those still sliding shut: the last tab closing takes the Chat tab's chip in the same frame. With
  // no other tab there's no chip: the chat's title plain, none for New chat, and "+" at the
  // row's end with the chat's buttons [D831 D196].
  const bare = tabs.length === 0;
  // What's read on opening shows at its size [D423]: nothing slides until a frame after Rust's first answer.
  const read = useTabsRead(owner);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!read) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [read]);
  const order = tabOrder(now);
  const strip = useRef<HTMLDivElement>(null);
  // Holding ⌘: each tab ⌘1…⌘8 in the strip's order, the last ⌘9, as ⌘1–9 pick them (selectNumber) [D48].
  const held = useCommandHeld();
  const keycap = (id: string) => {
    if (!held) return undefined;
    const at = order.indexOf(id);
    return at === order.length - 1 ? pressOf("CmdOrCtrl+9") : at >= 0 && at < 8 ? pressOf(`CmdOrCtrl+${at + 1}`) : undefined;
  };
  const list = useRef<HTMLDivElement>(null);
  // Safari's and Chrome's: a tab closed with the pointer leaves each other tab its width until the pointer leaves the
  // row, so the next tab's × comes under it, even where closing the front puts its opener in front elsewhere [D848 D3113].
  const tabsHere = () => list.current?.querySelectorAll<HTMLElement>(".session-tab") ?? [];
  const closeHere = (id: string) => {
    // Not a folded tab: held at 0, it would stay shut when its group unfolds under the pointer.
    for (const tab of tabsHere()) if (tab.dataset.folded === undefined) tab.dataset.frozen ??= String(tab.getBoundingClientRect().width);
    closeTab(owner, id);
  };
  const thaw = () => tabsHere().forEach((tab) => delete tab.dataset.frozen);
  // ⌘W closes the tab in front, or leaves the session from its Chat tab. Home's Chat tab has nothing to close, so main closes the window.
  const closes = !(owner === HOME && active === CHAT);
  useEffect(() => window.brigadier?.closesTab(closes), [closes]);
  useEffect(() => () => window.brigadier?.closesTab(false), []);
  useEffect(
    () =>
      window.brigadier?.onMenu((command) => {
        if (command !== "close-tab" || blocked()) return;
        const front = tabsOf(owner).active;
        if (front === CHAT) leave(row);
        else closeTab(owner, front);
      }),
    [owner, row],
  );

  // The tab in front comes into view as it changes, as it finishes growing in, and as the strip's own room changes
  // [D44]; never as another group folds or unfolds, which would pull the strip off the chip just clicked.
  const count = tabs.length;
  useEffect(() => {
    const list = strip.current;
    if (!list || count === 0) return;
    const front = () => list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
    const reveal = () => front()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const grown = (event: TransitionEvent) => event.target === front() && reveal();
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    list.addEventListener("transitionend", grown);
    return () => {
      observer.disconnect();
      list.removeEventListener("transitionend", grown);
    };
  }, [active, count]);

  const more = useMoreTabs(strip);

  const keysOver = (ids: string[]) => keysAlong(ids, active, (id) => selectTab(owner, id), (id) => closeTab(owner, id), () => tabsOf(owner).active);

  // The wheel scrolls the strip from anywhere on the pill: the chat tab and the pill's edge move it as the tabs do,
  // and a mouse wheel's up and down move it along; a sideways swipe over the strip it already scrolls itself.
  const onWheel = (event: ReactWheelEvent) => {
    const list = strip.current;
    if (!list) return;
    const sideways = Math.abs(event.deltaX) >= Math.abs(event.deltaY);
    if (sideways && list.contains(event.target as Node)) return;
    list.scrollLeft += sideways ? event.deltaX : event.deltaY;
  };

  // The strip's tabs, each agent's group inline with its chip first [mockup-rebuild D12]; a folded one's tabs shrink away.
  const live = (tab: Tab) => !presence.closing.has(tab.id);
  const shown = (tab: Tab) => live(tab) && !isFolded(now, tab);
  const liveTabs = presence.tabs.filter(live);
  const shownOrder = [CHAT, ...presence.tabs.filter(shown).map((tab) => tab.id)];
  // Alt+←/→: a step along the tabs, over a whole group for a tab in none, as nothing lands inside one (tabs/group.rs).
  const step = (tab: Tab, forward: boolean) => {
    const by = forward ? 1 : -1;
    let to = liveTabs.indexOf(tab) + by;
    const over = groupOf(liveTabs[to]);
    if (!groupOf(tab) && over) while (groupOf(liveTabs[to + by]) === over) to += by;
    if (to >= 0 && to < liveTabs.length) moveTab(owner, tab.id, to);
  };
  // ⌘←/→ on a chip: its group a place along, a whole group being one place, and the chip keeps the keyboard.
  const stepGroup = (key: string, forward: boolean) => {
    const rest = tabs.filter((tab) => groupOf(tab) !== key);
    let to = tabs.findIndex((tab) => groupOf(tab) === key);
    const over = groupOf(rest[forward ? to : to - 1]);
    const by = over ? rest.filter((tab) => groupOf(tab) === over).length : 1;
    to += forward ? by : -by;
    if (to < 0 || to > rest.length) return;
    moveGroup(owner, key, to);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"] > button`)?.focus());
  };
  // The group whose chip is dragged: folded while it's carried, as Chrome's, open again where it lands (tab_strip.cc).
  const [carried, setCarried] = useState<string | null>(null);
  // Where in the dragged tab the pointer took it.
  const grab = useRef(0);
  // One chip a group, before its first tab: a closing tab kept where it was can split a group, and a second chip by the
  // same key leaves React a node it never removes, in every session after.
  const chipped = new Set<string>();
  const items: Item[] = presence.tabs.flatMap((tab) => {
    const key = groupOf(tab);
    if (!key || !now.groups[key] || chipped.has(key)) return [tab];
    chipped.add(key);
    return [key, tab];
  });
  const tabsIn = (list: Item[]) => list.filter((each): each is Tab => typeof each !== "string" && live(each));
  const rectOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`);
  // The group a tab dropped at `at` of `moved` is in, as Chrome's (dragging_tabs_session.cc): between two of one group's
  // tabs, that group; at a group's edge, the one its left edge leans toward by a quarter of its width, its own group
  // holding it a quarter more so the edge doesn't flicker; none centred, nor at the strip's end. Never a folded one.
  const groupFor = (moved: Item[], at: number, dragged: Tab, x: number) => {
    const left = tabsIn(moved.slice(0, at)).at(-1);
    const right = tabsIn(moved.slice(at + 1))[0];
    const [l, r, mine] = [groupOf(left), groupOf(right), groupOf(dragged)];
    const open = (key: string | undefined) => (key && !now.groups[key]?.folded ? key : undefined);
    // Right after a chip is its group's first place, so a group's only tab let go where it was stays the agent's.
    const prior = moved[at - 1];
    if (typeof prior === "string") return open(prior);
    if (l === r) return open(l);
    const width = rectOf(dragged.id)?.offsetWidth ?? 0;
    const buffer = width / 4;
    const area = strip.current!.getBoundingClientRect();
    let edge = left ? (rectOf(left.id)?.getBoundingClientRect().right ?? area.left) : area.left;
    if (l && l === mine) edge += buffer;
    if (r && r === mine && left) edge -= buffer;
    if (open(l)) {
      if (x + width >= area.right - 1) return undefined;
      if (x <= edge - buffer) return l;
    }
    return x >= edge + buffer ? open(r) : undefined;
  };
  // The group whose × asks before its tabs all close.
  const [asking, setAsking] = useState<{ name: string; key: string } | null>(null);
  const countOf = (key: string) => tabs.filter((tab) => groupOf(tab) === key).length;
  const newTab = (
    <TooltipIconButton look="bar" tooltip="New tab" shortcut={keysOf("new-tab")[0]} className="app-no-drag session-tab-new" onClick={() => openTab(owner, "new")}>
      <Plus />
    </TooltipIconButton>
  );
  const chat = row ? <ChatTab owner={owner} row={row} active={active === CHAT} plain={bare} separator={active !== CHAT && tabs[0]?.id !== active} order={order} keycap={bare ? undefined : keycap(CHAT)} /> : <BlankChatTab owner={owner} project={project} title={title} active={active === CHAT} closing={bare} separator={!bare && active !== CHAT && tabs[0]?.id !== active} keycap={bare ? undefined : keycap(CHAT)} />;
  // A pill on the row [D71].
  const reconnecting = offline && <span role="status" className="flex h-7 shrink-0 items-center rounded-capsule bg-fill px-3 text-label text-warning">Reconnecting…</span>;
  // In the titlebar row across the window's top, over the sidebar too, outside the frame below [D48 D823].
  return (
    <>
      <header data-slot="session-tabs" data-settled={settled || undefined} data-ruled={!bare || owner !== HOME || undefined} data-panel={panel.shown} data-width={panel.width ?? undefined} inert={panel.shown === "expanded"} onPointerLeave={thaw} className={cx(BAR, "right-panel-width-source session-tab-bar")}>
        {/* The tabs from the start, "+" right after them [D823]: the tabs' room when crowded (session-tab-list). */}
        <div className="@container flex min-w-0 flex-1 items-center gap-2 self-stretch">
          {/* The whole strip is no-drag: a drag region gets no wheel, so the gaps between tabs wouldn't scroll. */}
          <div ref={list} role="tablist" aria-label="Tabs" tabIndex={-1} className="session-tab-list app-no-drag flex h-8 min-w-0 items-center" onKeyDown={keysOver(shownOrder)} onWheel={onWheel}>
            {/* A rule after Chat unless the front tab is either side of it, as the floating design's [D437 D840]. */}
            {chat}
            <div className="relative flex min-w-0 self-stretch">
              {more.left && <ScrollArrow side="left" strip={strip} />}
              <div ref={strip} data-more={[more.left && "left", more.right && "right"].filter(Boolean).join(" ") || undefined} className="tab-scroll scroll-edge-fade-x hide-scrollbar flex min-w-0 items-center self-stretch overflow-x-auto empty:hidden">
                {/* Held inside the strip, which is a tab high: it moves along the row only. */}
                <DragDropProvider
                  sensors={SENSORS}
                  modifiers={[RestrictToElement.configure({ element: () => strip.current })]}
                  onDragStart={({ operation }) => {
                    const id = String(operation.source?.id);
                    if (id.startsWith(CHIP)) return setCarried(id.slice(CHIP.length));
                    grab.current = operation.position.current.x - (rectOf(id)?.getBoundingClientRect().left ?? 0);
                  }}
                  onDragEnd={({ operation, canceled }) => {
                    setCarried(null);
                    const { source } = operation;
                    const id = String(source?.id);
                    // A browser tab let go over the composer goes to the session's agent, as its menu's Give does [D775].
                    const { x, y } = operation.position.current;
                    const dropped = tabs.find((each) => each.id === id);
                    if (!canceled && dropped?.kind === "browser" && !dropped.driver && document.elementsFromPoint(x, y).some((each) => each.closest('[data-slot="composer-card"]'))) {
                      return giveTabToChat(owner, dropped.id);
                    }
                    if (canceled || !isSortable(source)) return;
                    // Its place among the tabs still open; Rust keeps each group in one piece.
                    const moved = items.toSpliced(source.initialIndex, 1).toSpliced(source.index, 0, items[source.initialIndex]!);
                    const before = tabsIn(moved.slice(0, source.index));
                    if (id.startsWith(CHIP)) {
                      const key = id.slice(CHIP.length);
                      if (source.index !== source.initialIndex) moveGroup(owner, key, before.filter((tab) => groupOf(tab) !== key).length);
                      return;
                    }
                    if (!dropped) return;
                    // A browser tab brought into an agent's group is that agent's; one dragged out of it, the user's [mockup-rebuild D17].
                    const into = dropped.kind === "browser" ? groupFor(moved, source.index, dropped, x - grab.current) : undefined;
                    const regroup = dropped.kind === "browser" && into !== groupOf(dropped);
                    if (regroup && into) bringTab(owner, id, into);
                    if (regroup && !into) takeBackTab(owner, id);
                    if (regroup || source.index !== source.initialIndex) moveTab(owner, id, before.length);
                  }}
                >
                  {items.map((item, index) => {
                    if (typeof item === "string") {
                      const group = now.groups[item]!;
                      const tabsOfGroup = presence.tabs.filter((each) => groupOf(each) === item);
                      return <GroupChip key={CHIP + item} owner={owner} driver={item} tabs={tabsOfGroup} group={carried === item ? { ...group, folded: true } : group} index={index} onAsk={setAsking} onMove={(forward) => stepGroup(item, forward)} />;
                    }
                    const tab = item;
                    const at = presence.tabs.indexOf(tab);
                    const key = groupOf(tab);
                    const group = key ? now.groups[key] : undefined;
                    const selected = tab.id === active;
                    const closing = presence.closing.has(tab.id);
                    const next = presence.tabs.slice(at + 1).find(shown);
                    return <OtherTab key={tab.id} owner={owner} tab={tab} index={index} onStep={(forward) => step(tab, forward)} selected={selected} separator={!selected && !closing && next?.id !== active} closing={closing} entering={presence.entering.has(tab.id)} order={order} keycap={closing ? undefined : keycap(tab.id)} onClose={() => closeHere(tab.id)} group={group && carried === key ? { ...group, folded: true } : group} />;
                  })}
                </DragDropProvider>
              </div>
              {more.right && <ScrollArrow side="right" strip={strip} />}
            </div>
          </div>
          {/* With only the chat, "+" slides to the end, with the chat's buttons [D39 D831 D836 D196]. */}
          <span aria-hidden data-bare={bare || undefined} className="session-tab-spacer" />
          {newTab}
          {reconnecting}
        </div>
        <Toolbar owner={owner} />
      </header>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking ? `Close ${asking.name}?` : null}
        description={`Its ${asking && countOf(asking.key) === 1 ? "tab closes" : `${asking ? countOf(asking.key) : 0} tabs close`}.`}
        confirm="Close"
        destructive
        onConfirm={() => {
          // Its tabs as they are now, not when it asked: one may have left it or joined it since.
          tabsOf(owner).tabs.forEach((tab) => asking && groupOf(tab) === asking.key && closeTab(owner, tab.id));
          setAsking(null);
        }}
      />
      <CloseAllDialog />
    </>
  );
}
