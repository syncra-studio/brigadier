import { defaultPreset, type DropAnimationFunction, Feedback, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { type KeyboardEvent as ReactKeyboardEvent, type WheelEvent as ReactWheelEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { bringTab, giveTabToChat, takeBackTab, ungroup } from "../browser/give";
import { useTabGroup } from "../browser/tab-icon";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenuItem } from "../components/menu";
import { Plus, Spinner, X } from "../icons";
import { keysOf, matches } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { BlankChatTab, ChatTab, CloseAllDialog, leave, noAutoscroll } from "./chat-tab";
import { OtherTab } from "./other-tab";
import { useTabKeys } from "./tab-keys";
import { CHAT, closeTab, foldGroup, HOME, groupOf, isFolded, moveGroup, moveTab, openTab, selectTab, type Tab, type TabGroup, tabOrder, tabsOf, useTabs, useTabsFromRust, useTabsProject, useTabsRead } from "./tab-store";
import { SLIDE } from "./tab-group";
import { tabsBlocked } from "./titlebar";
import { Toolbar } from "./toolbar";

// The titlebar row: across the window's top from its start edge, everything on its middle
// line, its last button 8 from the window's end [D43 D44 D48 D823 D40].
const BAR = "app-drag titlebar-clear fixed start-0 end-2 top-0 flex h-tab-bar items-center gap-2 win:pe-caption";
// A press is a click until it moves: a drag that started on the press would take the click.
export const SENSORS = [PointerSensor.configure({ activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })] })];
/** A dropped tab or chip slides to its place from within the strip, so it lands right even as the tabs' widths ease. */
const settle: DropAnimationFunction = ({ element, placeholder }) => {
  if (!placeholder || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const by = element.getBoundingClientRect().left - placeholder.getBoundingClientRect().left;
  element.animate({ translate: [`${by}px`, "0px"], zIndex: [1, 1] }, SLIDE);
};
const PLUGINS = defaultPreset.plugins.map((plugin) => (plugin === Feedback ? Feedback.configure({ dropAnimation: settle }) : plugin));
type Ask = (group: { name: string; key: string }) => void;
/** The strip's sortable items in order: each tab, and before each group's first, the group's chip by its key. */
type Chip = { id: string; key: string; group: TabGroup; tabs: Tab[] };
type Item = Tab | Chip;
const CHIP = "group:";
const isChip = (item: Item | undefined): item is Chip => item !== undefined && "key" in item;
const itemsOf = ({ tabs, groups }: ReturnType<typeof useTabs>): Item[] =>
  tabs.flatMap((tab, at) => {
    const key = groupOf(tab);
    const group = key ? groups[key] : undefined;
    if (!key || !group || groupOf(tabs[at - 1]) === key) return [tab];
    return [{ id: CHIP + key, key, group, tabs: tabs.filter((each) => groupOf(each) === key) }, tab];
  });

/**
 * An agent's tab group's chip, a browser's [mockup-rebuild D12]: its agent's name on its colour, cut in a crowd and whole
 * in a tip on hover, left of its tabs, folded with how many it hides, and after them its agents' state: a spinner while one works, a dot while one waits on the user, a red one after one failed. A
 * click, Space or Enter folds the group to it or unfolds it; dragged, ⌘← or ⌘→, the whole group moves; right-click, the
 * group's menu: Ungroup and Close group, no name or colour, as agents own them [D793 D894 D901; mockup-rebuild D17].
 */
function GroupChip({ owner, driver, tabs, group, index, separator, closing, entering, onFold, onAsk, onMove }: { owner: string; driver: string; tabs: readonly Tab[]; group: TabGroup; index: number; separator: boolean; closing: boolean; entering: boolean; onFold: () => void; onAsk: Ask; onMove: (forward: boolean) => void }) {
  const { name, state } = useTabGroup(tabs);
  const folded = Boolean(group.folded);
  // The state it last showed, which stays in its room while that shuts.
  const [mark, setMark] = useState(state);
  if (state && state !== mark) setMark(state);
  const { ref, handleRef } = useSortable({ id: CHIP + driver, index, disabled: closing, transition: SLIDE });
  // It grows in once, as a tab (other-tab.tsx).
  const [fresh, setFresh] = useState(entering);
  // Its whole name under it, only while the chip cuts it.
  const label = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState(false);
  const cut = () => (label.current ? label.current.scrollWidth > label.current.clientWidth : false);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span ref={ref} data-slot="tab-group-chip" data-group={driver} data-group-color={group.color} data-folded={folded || undefined} data-fresh={fresh || undefined} data-separator={separator || undefined} data-closing={closing || undefined} inert={closing} onTransitionEnd={(event) => event.target === event.currentTarget && setFresh(false)} className="tab-group-chip" />}>
        <Tooltip open={tip} onOpenChange={(open) => setTip(open && cut())}>
          <TooltipTrigger
            render={
              <button
                ref={handleRef}
                type="button"
                aria-expanded={!folded}
                onMouseDown={noAutoscroll}
                onClick={() => {
                  onFold();
                  foldGroup(owner, driver, !folded);
                }}
                onKeyDown={(event) => {
                  const right = matches(event.nativeEvent, "group-right");
                  if (!right && !matches(event.nativeEvent, "group-left")) return;
                  event.preventDefault();
                  onMove(right !== (getComputedStyle(event.currentTarget).direction === "rtl"));
                }}
                className="focus-visible:focus-ring"
              >
                <span ref={label} className="min-w-0 truncate">
                  {name}
                </span>
                <span data-shown={folded || undefined} className="tab-group-chip-extra">
                  <span className="font-normal opacity-70">{tabs.length}</span>
                </span>
                <span data-shown={state || undefined} className="tab-group-chip-extra">
                  {mark === "working" && <Spinner aria-label="Working" className="size-icon-sm shrink-0 motion-safe:animate-spin" />}
                  {mark && mark !== "working" && <span aria-label={mark === "failed" ? "Failed" : "Your turn"} data-failed={mark === "failed" || undefined} className="tab-group-chip-dot" />}
                </span>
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

/** Keeps a removed tab or chip only for its closing slide; one that wasn't there before grows in, as another set's tabs
 *  do when Home changes project [D836]. */
function useTabPresence(now: ReturnType<typeof useTabs>) {
  const [state, setState] = useState(() => ({ source: now, items: itemsOf(now), closing: new Set<string>(), entering: new Set<string>() }));
  if (state.source !== now) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const items = itemsOf(now);
    const here = new Set(items.map((item) => item.id));
    const was = new Set(state.items.map((item) => item.id));
    const entering = new Set([...here].filter((id) => !was.has(id)));
    const closing = new Set<string>();
    if (!reduced) {
      state.items.forEach((item, index) => {
        if (here.has(item.id)) return;
        // After the one it followed: a drag may have moved the rest.
        items.splice(index ? items.findIndex((each) => each.id === state.items[index - 1]!.id) + 1 : 0, 0, item);
        closing.add(item.id);
      });
    }
    setState({ source: now, items, closing, entering });
  }
  useEffect(() => {
    if (!state.closing.size) return;
    // A little after the slide, which starts a frame or more after this: gone sooner, its last pixels would jump.
    const timer = setTimeout(() => setState((latest) => ({ ...latest, items: latest.items.filter((item) => !latest.closing.has(item.id)), closing: new Set<string>() })), SLIDE.duration + 100);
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
/** `title`: a draft's Chat tab's, a PR's review chat's [D162]. `under`: a page is over it, its sheet or a pull request open in the Library. */
export function TabBar({ owner, row, offline, title, under }: { owner: string; row?: SessionRow | undefined; offline: boolean; title?: string; under?: boolean }): ReactNode {
  const tabsProject = useTabsProject();
  const project = owner === HOME ? tabsProject : (row?.project ?? null);
  const now = useTabs(owner);
  const { tabs, active } = now;
  useTabsFromRust(owner);
  const archived = Boolean(row?.archived);
  useTabKeys(owner, archived);
  const presence = useTabPresence(now);
  const { open: sidebarOpen, library } = useSidebar();
  // By the tabs now, not those still sliding shut: the last tab closing takes the Chat tab's chip in the same frame. With
  // no other tab there's no chip: the chat's title plain, none for New chat, and "+" at the
  // row's end with the chat's buttons [D831 D196].
  const bare = tabs.length === 0;
  // What's read on opening shows at its size [D423]: nothing slides until a frame after Rust's first answer,
  // nor as one session's tabs take another's place.
  const read = useTabsRead(owner);
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const settled = settledFor === owner;
  useEffect(() => {
    if (!read) return;
    const frame = requestAnimationFrame(() => setSettledFor(owner));
    return () => cancelAnimationFrame(frame);
  }, [read, owner]);
  const strip = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // The first tab opening: the pill and Chat's tab grow from the plain title's widths, which CSS can't know from here.
  const plain = useRef<number[] | null>(null);
  useLayoutEffect(() => {
    const parts = [list.current!, list.current!.querySelector(`[data-tab-id="${CHAT}"]`)];
    if (bare) {
      plain.current = parts.map((part) => part?.getBoundingClientRect().width ?? 0);
      return;
    }
    const widths = plain.current;
    plain.current = null;
    if (!widths || !settled || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    parts.forEach((part, at) => part?.animate({ flexGrow: [0, at ? 100 : 1], flexBasis: [`${widths[at]}px`, "0px"], minWidth: ["0px", "0px"] }, SLIDE));
  });
  const order = tabOrder(now);
  // Safari's and Chrome's: a tab closed with the pointer leaves each other tab its width until the pointer leaves the
  // row, so the next tab's × comes under it, even where closing the front puts its opener in front elsewhere [D848 D3113]:
  // its place is held empty after the last tab. The last tab's isn't: the rest grow until their end is where it was.
  const [sweep, setSweep] = useState<number | null>(null);
  const held = sweep ?? 0;
  const closedHere = useRef(false);
  const closeHere = (id: string) => {
    const others = shownOrder.length - 2;
    setSweep(others < 1 ? 0 : shownOrder.at(-1) === id ? (held * (others + 1)) / (others + 2) : shownOrder.includes(id) ? held + 1 : held);
    closedHere.current = true;
    closeTab(owner, id);
  };
  const thaw = () => setSweep(null);
  // ⌘W closes the tab in front, or leaves the session from its Chat tab. Home's Chat tab has nothing to close, so main
  // closes the window. A page over it takes ⌘W itself.
  const closes = under || !(owner === HOME && active === CHAT);
  useEffect(() => window.brigadier?.closesTab(closes), [closes]);
  useEffect(() => () => window.brigadier?.closesTab(false), []);
  useEffect(
    () =>
      window.brigadier?.onMenu((command) => {
        if (command !== "close-tab" || under || tabsBlocked()) return;
        const front = tabsOf(owner).active;
        if (front === CHAT) leave(row);
        else closeTab(owner, front);
      }),
    [owner, row, under],
  );

  // The tab in front comes into view as it changes, with the tabs' own slide, and as the strip's own room changes [D44];
  // never as another group folds or unfolds, which would pull the strip off the chip just clicked.
  const count = tabs.length;
  useEffect(() => {
    const list = strip.current;
    if (!list || count === 0) return;
    const still = !settled || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const [from, start] = [list.scrollLeft, performance.now()];
    let frame = 0;
    const reveal = (now: number) => {
      const front = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
      if (!front) return;
      // --ease-session-tab, as SLIDE.
      const left = still ? 0 : Math.max(0, 1 - (now - start) / SLIDE.duration) ** 2;
      const at = left ? from : list.scrollLeft;
      const [box, room] = [front.getBoundingClientRect(), list.getBoundingClientRect()];
      const edge = box.left - room.left + list.scrollLeft;
      const goal = Math.min(Math.max(at, edge + box.width - room.width), edge);
      list.scrollLeft = goal + (at - goal) * left;
      frame = left ? requestAnimationFrame(reveal) : 0;
    };
    reveal(start);
    const observer = new ResizeObserver(() => frame || reveal(performance.now()));
    observer.observe(list);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active, count, settled]);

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
  const items = presence.items;
  const liveTabs = items.filter((item): item is Tab => !isChip(item) && live(item));
  const shownOrder = [CHAT, ...liveTabs.filter(shown).map((tab) => tab.id)];
  // Tabs that came, went or folded but by the pointer's own close slide under a resting pointer: no × shows there, next
  // to "+" or over another tab, until it moves; nor do the places of tabs closed before them stay held.
  const shownKey = [owner, ...shownOrder].join();
  const [still, setStill] = useState({ key: shownKey, on: false });
  useLayoutEffect(() => {
    if (still.key === shownKey) return;
    setStill({ key: shownKey, on: !closedHere.current });
    if (!closedHere.current) thaw();
    closedHere.current = false;
  }, [still, shownKey]);
  // The group chips' room, which comes out of the strip's tabs' shares: the front one's width counts it (session-tab).
  useLayoutEffect(() => {
    const chips = [...(strip.current?.querySelectorAll<HTMLElement>('[data-slot="tab-group-chip"]') ?? [])];
    const measure = () => list.current?.setAttribute("data-chips", String(chips.reduce((sum, chip) => sum + chip.offsetWidth, 0)));
    const observer = new ResizeObserver(measure);
    chips.forEach((chip) => observer.observe(chip));
    measure();
    return () => observer.disconnect();
  }, [items]);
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
  const tabsIn = (list: Item[]) => list.filter((each): each is Tab => !isChip(each) && live(each));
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
    if (isChip(prior)) return open(prior.key);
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
    <TooltipIconButton look="bar" tooltip="New tab" shortcut={keysOf("new-tab")[0]} className="app-no-drag session-tab-new" onClick={() => {
        thaw();
        openTab(owner, "new");
      }}>
      <Plus />
    </TooltipIconButton>
  );
  const chat = row ? <ChatTab owner={owner} row={row} active={active === CHAT} plain={bare} separator={active !== CHAT && tabs[0]?.id !== active} order={order} /> : <BlankChatTab owner={owner} project={project} title={title} active={active === CHAT} closing={bare} separator={!bare && active !== CHAT && tabs[0]?.id !== active} />;
  // A pill on the row [D71].
  const reconnecting = offline && <span role="status" className="flex h-7 shrink-0 items-center rounded-capsule bg-fill px-3 text-label text-warning">Reconnecting…</span>;
  // In the titlebar row across the window's top, over the sidebar too, outside the frame below [D48 D823].
  return (
    <>
      <header data-slot="session-tabs" data-settled={settled || undefined} inert={sidebarOpen && library} onPointerLeave={thaw} onPointerMove={({ movementX, movementY }) => still.on && (movementX || movementY) && setStill({ key: shownKey, on: false })} className={cx(BAR, "session-tab-bar")}>
        {/* The tabs from the start, "+" right after them [D823]: the tabs' room when crowded (session-tab-list). */}
        <div className="@container flex min-w-0 flex-1 items-center gap-2 self-stretch">
          {/* The whole strip is no-drag: a drag region gets no wheel, so the gaps between tabs wouldn't scroll. */}
          <div ref={list} role="tablist" aria-label="Tabs" tabIndex={-1} data-bare={bare || undefined} data-still={still.on || undefined} data-sweep={sweep !== null || undefined} data-count={shownOrder.length + held} data-groups={Math.max(1, Object.keys(now.groups).length)} className="session-tab-list app-no-drag flex h-8 min-w-0 items-center" onKeyDown={keysOver(shownOrder)} onWheel={onWheel}>
            {/* A rule after Chat unless the front tab is either side of it, as the floating design's [D437 D840]. */}
            {chat}
            <div ref={strip} data-count={shownOrder.length - 1 + held} data-held={held} className="tab-scroll scroll-edge-fade-x hide-scrollbar flex items-center self-stretch overflow-x-auto empty:hidden">
              {/* Held inside the strip, which is a tab high: it moves along the row only. */}
              <DragDropProvider
                sensors={SENSORS}
                plugins={PLUGINS}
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
                  const closing = presence.closing.has(item.id);
                  // Not what's read on opening: with no slide to end, it would stay new, and grow in at its first drag.
                  const entering = settled && presence.entering.has(item.id);
                  // What shows after it: a tab, or a folded group's chip.
                  const next = items.slice(index + 1).find((each) => (isChip(each) ? each.group.folded && !presence.closing.has(each.id) : shown(each)));
                  const separator = item.id !== active && !closing && Boolean(next) && next?.id !== active;
                  if (isChip(item)) return <GroupChip key={item.id} owner={owner} driver={item.key} tabs={item.tabs} group={carried === item.key ? { ...item.group, folded: true } : item.group} index={index} separator={separator} closing={closing} entering={entering} onFold={thaw} onAsk={setAsking} onMove={(forward) => stepGroup(item.key, forward)} />;
                  const key = groupOf(item);
                  const group = key ? now.groups[key] : undefined;
                  return <OtherTab key={item.id} owner={owner} tab={item} index={index} onStep={(forward) => step(item, forward)} selected={item.id === active} separator={separator} closing={closing} entering={entering} order={order} onClose={() => closeHere(item.id)} group={group && carried === key ? { ...group, folded: true } : group} />;
                })}
              </DragDropProvider>
            </div>
          </div>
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
