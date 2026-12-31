import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { memo, type KeyboardEvent as ReactKeyboardEvent, type WheelEvent as ReactWheelEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ungroup } from "../browser/give";
import { useTabGroup } from "../browser/tab-icon";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { Clock, Dock, Globe, Plus, Spinner, StickyNote, X } from "../icons";
import { useSteadyRow } from "../daemon";
import { newNote } from "../notes/route";
import { newSchedule } from "../scheduled/route";
import { keysOf, matches } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { BlankChatTab, ChatTab, CloseAllDialog, noAutoscroll, PageTab } from "./chat-tab";
import { OtherTab } from "./other-tab";
import { endOf, isChip, isHeld, type Item, itemsOf, startOf, TabSlides, useTabDrag } from "./tab-drag";
import { closeFront } from "./page-place";
import { useTabKeys } from "./tab-keys";
import { CHAT, closeTab, foldGroup, HOME, groupOf, holderOf, isFolded, moveGroup, moveTab, openTab, pageOf, selectTab, stripOf, type Tab, type TabGroup, tabOrder, useFrontOwner, useStrip, useTabsFromRust, useTabsProject, useTabsRead } from "./tab-store";
import { SQUARE, useFit } from "./square-tabs";
import { SLIDE } from "./tab-group";
import { tabsBlocked } from "./titlebar";
import { Toolbar } from "./toolbar";
import { useFocus } from "./focus";

// The titlebar row: across the window's top from its start edge, everything on its middle
// line, its last button 8 from the window's end [D43 D44 D48 D823 D40].
const BAR = "app-drag titlebar-clear fixed start-0 end-2 top-0 flex h-tab-bar items-center gap-2 win:pe-caption";
// The Devices panel's tabs': a press is a click until it moves, as a drag that started on the press would take the click.
export const SENSORS = [PointerSensor.configure({ activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })] })];
type Ask = (group: { name: string; key: string }) => void;

/**
 * An agent's tab group's chip, a browser's [mockup-rebuild D12]: its agent's name on its colour, cut in a crowd and whole
 * in a tip on hover, left of its tabs, folded with how many it hides, and after them its agents' state: a spinner while one works, a dot while one waits on the user, a red one after one failed. A
 * click, Space or Enter folds the group to it or unfolds it; dragged, ⌘← or ⌘→, the whole group moves; right-click, the
 * group's menu: Ungroup and Close group, no name or colour, as agents own them [D793 D894 D901; mockup-rebuild D17].
 */
function GroupChip({ owner, driver, tabs, group, closing, entering, tucked, onFold, onAsk, onMove }: { owner: string; driver: string; tabs: readonly Tab[]; group: TabGroup; closing: boolean; entering: boolean; tucked: boolean; onFold: () => void; onAsk: Ask; onMove: (forward: boolean) => void }) {
  const { name, state } = useTabGroup(tabs);
  const folded = Boolean(group.folded);
  // The state it last showed, which stays in its room while that shuts.
  const [mark, setMark] = useState(state);
  if (state && state !== mark) setMark(state);
  // It grows in once, as a tab (other-tab.tsx).
  const [fresh, setFresh] = useState(entering);
  // Its whole name under it, only while the chip cuts it.
  const label = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState(false);
  const cut = () => (label.current ? label.current.scrollWidth > label.current.clientWidth : false);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span data-slot="tab-group-chip" data-group={driver} data-start={startOf(driver)} data-end={endOf(driver)} data-group-color={group.color} data-folded={folded || undefined} data-fresh={fresh || undefined} data-closing={closing || undefined} data-tucked={tucked || undefined} inert={closing || tucked} onTransitionEnd={(event) => event.target === event.currentTarget && setFresh(false)} className="tab-group-chip" />}>
        <Tooltip open={tip} onOpenChange={(open) => setTip(open && cut())}>
          <TooltipTrigger
            render={
              <button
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
                  {mark === "working" && <span className="inline-flex shrink-0 motion-safe:animate-row-spin"><Spinner aria-label="Working" className="size-icon-sm" /></span>}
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
function useTabPresence(now: Item[]) {
  const [state, setState] = useState(() => ({ source: now, items: now, closing: new Set<string>(), entering: new Set<string>() }));
  if (state.source !== now) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const items = [...now];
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
export const TabBar = memo(function TabBar({ owner, row, offline }: { owner: string; row?: SessionRow | undefined; offline: boolean }): ReactNode {
  const tabsProject = useTabsProject();
  const project = owner === HOME ? tabsProject : (row?.project ?? null);
  const now = useStrip(owner);
  // With a schedule's run in front, its chat, whose tabs the strip shows too.
  const front = useFrontOwner(owner);
  const run = useSteadyRow(front === owner ? undefined : front);
  const { tabs, active } = now;
  useTabsFromRust(owner);
  useFocus(front);
  const archived = Boolean((run ?? row)?.archived);
  useTabKeys(owner, archived);
  const strip = useRef<HTMLDivElement>(null);
  const { held: carried, onPointerDown, follow } = useTabDrag(owner, strip);
  const presence = useTabPresence(useMemo(() => itemsOf(now, carried), [now, carried]));
  // By the tabs now, not those still sliding shut: the last tab closing takes the Chat tab's chip in the same frame. With
  // no other tab there's no chip: the chat's title plain, none for New chat, and "+" at the
  // row's end with the chat's buttons [D831 D196].
  const bare = !SQUARE && tabs.length === 0;
  // What's read on opening shows at its size [D423]: nothing slides until a frame after Rust's first answer,
  // nor as one session's tabs take another's place.
  const read = useTabsRead(front);
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const settled = settledFor === front;
  useEffect(() => {
    if (!read) return;
    const frame = requestAnimationFrame(() => setSettledFor(front));
    return () => cancelAnimationFrame(frame);
  }, [read, front]);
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
  }, [bare, settled, owner, row?.title]);
  const order = tabOrder(now);
  // Safari's and Chrome's: a tab closed with the pointer leaves each other tab its width until the pointer leaves the
  // row, so the next tab's × comes under it, even where closing the front puts its opener in front elsewhere [D848 D3113]:
  // its place is held empty after the last tab. The last tab's isn't: the rest grow until their end is where it was.
  const [sweep, setSweep] = useState<number | null>(null);
  const held = sweep ?? 0;
  const closedHere = useRef(false);
  const closeHere = (id: string) => {
    // The square ones take their new widths at once.
    if (SQUARE) return closeTab(owner, id);
    const others = shownOrder.length - 2;
    setSweep(others < 1 ? 0 : shownOrder.at(-1) === id ? (held * (others + 1)) / (others + 2) : shownOrder.includes(id) ? held + 1 : held);
    closedHere.current = true;
    closeTab(owner, id);
  };
  const thaw = () => setSweep(null);
  // ⌘W closes the tab in front, or leaves the session from its Chat tab, a page from its own (closeFront). Home's Chat tab has nothing to close, so main
  // closes the window.
  const closes = !(owner === HOME && active === CHAT);
  useEffect(() => window.brigadier?.closesTab(closes), [closes]);
  useEffect(() => () => window.brigadier?.closesTab(false), []);
  useEffect(
    () =>
      window.brigadier?.onMenu((command) => {
        if (command !== "close-tab" || tabsBlocked()) return;
        closeFront(owner, row);
      }),
    [owner, row],
  );

  // The tab in front comes into view as it changes, with the tabs' own slide, and as the strip's own room changes [D44];
  // never as another group folds or unfolds, which would pull the strip off the chip just clicked.
  const count = tabs.length;
  useEffect(() => {
    const list = strip.current;
    if (!list || count === 0) return;
    const still = !settled || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let from = 0;
    let start = 0;
    let started = false;
    let frame = 0;
    const reveal = (now: number) => {
      if (list.scrollWidth <= list.clientWidth + 1) return void (frame = 0);
      if (!started) ([from, start, started] = [list.scrollLeft, now, true]);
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
    frame = requestAnimationFrame(reveal);
    const observer = new ResizeObserver(() => frame || reveal(performance.now()));
    observer.observe(list);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active, count, settled]);

  const keysOver = (ids: string[]) => keysAlong(ids, active, (id) => selectTab(owner, id), (id) => closeTab(owner, id), () => stripOf(owner).active);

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
  const fit = useFit(list, items, now);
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
    // Past the run's own tabs for one of Scheduled's; those stay together.
    while (liveTabs[to] && holderOf(owner, liveTabs[to].id) !== holderOf(owner, tab.id)) to += by;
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
  // The group whose × asks before its tabs all close.
  const [asking, setAsking] = useState<{ name: string; key: string } | null>(null);
  const countOf = (key: string) => tabs.filter((tab) => groupOf(tab) === key).length;
  const newTab = <NewTabMenu owner={front} archived={archived} onPick={thaw} />;
  const ruled = active !== CHAT && tabs[0]?.id !== active && !isHeld(carried, items[0]);
  const page = pageOf(owner);
  const chat = page ? <PageTab key={page} owner={owner} page={page} active={active === CHAT} plain={bare} separator={!bare && ruled} order={order} /> : row ? <ChatTab owner={owner} row={row} active={active === CHAT} plain={bare} separator={ruled} /> : <BlankChatTab owner={owner} project={project} active={active === CHAT} closing={bare} separator={!bare && ruled} />;
  // A pill on the row [D71].
  const reconnecting = offline && <span role="status" className="flex h-7 shrink-0 items-center rounded-capsule bg-fill px-3 text-label text-warning">Reconnecting…</span>;
  // In the titlebar row across the window's top, over the sidebar too, outside the frame below [D48 D823].
  return (
    <>
      <header data-slot="session-tabs" data-settled={settled || undefined} onPointerLeave={thaw} onPointerMove={({ movementX, movementY }) => still.on && (movementX || movementY) && setStill({ key: shownKey, on: false })} className={cx(BAR, "session-tab-bar")}>
        {/* The tabs from the start, "+" right after them [D823]: the tabs' room when crowded (session-tab-list). */}
        <div className="@container flex min-w-0 flex-1 items-center gap-2 self-stretch">
          {/* The whole strip is no-drag: a drag region gets no wheel, so the gaps between tabs wouldn't scroll. */}
          <div ref={list} role="tablist" aria-label="Tabs" tabIndex={-1} data-bare={bare || undefined} data-still={still.on || undefined} data-sweep={sweep !== null || undefined} data-count={shownOrder.length + held} data-groups={Math.max(1, Object.keys(now.groups).length)} data-tight={fit.tight || undefined} data-many={fit.many || undefined} className="session-tab-list app-no-drag flex h-8 min-w-0 items-center" onKeyDown={keysOver(shownOrder)} onWheel={onWheel}>
            {/* A rule after Chat unless the front tab is either side of it, as the floating design's [D437 D840]. */}
            {chat}
            <div ref={strip} data-count={shownOrder.length - 1 + held} data-held={held} className="tab-scroll scroll-edge-fade-x hide-scrollbar flex items-center self-stretch overflow-x-auto empty:hidden" onPointerDown={onPointerDown} onDragStart={(event) => event.preventDefault()}>
              <TabSlides strip={strip} order={items.map((item) => `${item.id} ${!isChip(item) && now.groups[groupOf(item) ?? ""] ? groupOf(item) : ""}`).join()} held={carried} still={!settled} follow={follow}>
                {items.map((item, index) => {
                  const closing = presence.closing.has(item.id);
                  // Not what's read on opening: with no slide to end, it would stay new, and grow in at its first drag.
                  const entering = settled && presence.entering.has(item.id);
                  // What shows after it: a tab, or a folded group's chip.
                  const next = items.slice(index + 1).find((each) => (isChip(each) ? each.group.folded && !presence.closing.has(each.id) : shown(each)));
                  // None beside what's held, as beside the front tab.
                  const separator = item.id !== active && !closing && Boolean(next) && next?.id !== active && isHeld(carried, item) === isHeld(carried, next);
                  if (isChip(item)) return <GroupChip key={item.id} owner={front} driver={item.key} tabs={item.tabs} group={item.group} closing={closing} entering={entering} tucked={fit.tucked.has(item.id)} onFold={thaw} onAsk={setAsking} onMove={(forward) => stepGroup(item.key, forward)} />;
                  const key = groupOf(item);
                  const group = key ? now.groups[key] : undefined;
                  return <OtherTab key={item.id} owner={owner} tab={item} onStep={(forward) => step(item, forward)} selected={item.id === active} separator={separator} closing={closing} entering={entering} order={order} onClose={() => closeHere(item.id)} group={group} tucked={fit.tucked.has(item.id)} />;
                })}
                {/* Each group's outline, from its chip to its last tab, wherever they are. */}
                {items.filter(isChip).map(({ id, key, group }) => (
                  <span key={`${id} outline`} aria-hidden data-wash={key} data-last={fit.lastOf(key)} data-start={startOf(key)} data-end={endOf(key)} data-group-color={group.color} className="tab-group-wash" />
                ))}
              </TabSlides>
            </div>
          </div>
          {newTab}
          {reconnecting}
        </div>
        <Toolbar owner={front} />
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
          stripOf(owner).tabs.forEach((tab) => asking && groupOf(tab) === asking.key && closeTab(owner, tab.id));
          setAsking(null);
        }}
      />
      <CloseAllDialog />
    </>
  );
});

/** The tab strip's `+` menu: New tab, New terminal, New note and New schedule in one step, even with the sidebar folded. */
function NewTabMenu({ owner, archived, onPick }: { owner: string; archived: boolean; onPick: () => void }) {
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  const keys = (id: string) => <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>;
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next, { reason }) => {
        picked.current = !next && reason === "item-press";
        setOpen(next);
      }}
    >
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <TooltipIconButton look="bar" tip={false} tooltip="New" className="app-no-drag session-tab-new" aria-label="New">
                  <Plus />
                </TooltipIconButton>
              }
            />
          }
        />
        <TooltipContent side="bottom">New</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="start" className="w-52" finalFocus={() => !picked.current}>
        <DropdownMenuItem onClick={() => (onPick(), openTab(owner, "new"))}>
          <Globe />
          New tab
          {keys("new-tab")}
        </DropdownMenuItem>
        {!archived && (
          <DropdownMenuItem onClick={() => (onPick(), openTab(owner, "terminal"))}>
            <Dock />
            New terminal
            {keys("new-terminal")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => (onPick(), newNote())}>
          <StickyNote />
          New note
          {keys("new-note")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (onPick(), newSchedule())}>
          <Clock />
          New schedule
          {keys("new-schedule")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
