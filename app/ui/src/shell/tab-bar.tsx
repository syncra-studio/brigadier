import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type WheelEvent as ReactWheelEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { shownAddress } from "../browser/address";
import { giveTabToChat, takeBackTab, ungroup } from "../browser/give";
import { useBrowserPage } from "../browser/pages";
import { TabProfileDot } from "../browser/profile-mark";
import { BrowserTabIcon, BrowserYourTurn, useTabGroup } from "../browser/tab-icon";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { baseName } from "../files/tree";
import { HOME_DRAFT } from "../session/draft";
import { ArrowRight, DotsHorizontal, Pin, Plus, Spinner, Undo, X } from "../icons";
import { FileIcon } from "../icons/file-types";
import { keysOf, matches, pressOf } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { useVariant, variantName } from "../mockup/live";
import { BlankChatTab, BUTTON, ChatTab, CLOSE, CloseAllDialog, Keycap, leave, LOOK, noAutoscroll, TAB, TabMenuItems, TITLE, TITLE_CLOSABLE } from "./chat-tab";
import { useNoteTitle } from "./note-tab";
import { useCommandHeld, useTabKeys } from "./tab-keys";
import { CHAT, closeTab, HOME, justOpened, keepTab, groupOf, moveTab, openTab, selectTab, type Tab, TAB_KINDS, tabOrder, tabsOf, useTabs, useTabsFromRust, useTabsProject, useTabsRead } from "./tab-store";
import { blocked } from "./titlebar";
import { Toolbar } from "./toolbar";

/** The closing slide, --duration-session-tab-close: 0.1s [D49]. */
const CLOSING_MS = 100;

// The titlebar row: across the window's top from its start edge, everything on its middle
// line, its last button 8 from the window's end [D43 D44 D48 D823 D40].
const BAR = "app-drag titlebar-clear fixed start-0 end-2 top-0 flex h-tab-bar items-center gap-2 win:pe-caption";
// A press is a click until it moves: a drag that started on the press would take the click.
const SENSORS = [PointerSensor.configure({ activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })] })];
/** Whether the tab at `at` begins a tab group: the first of the tabs side by side one agent drives, or of one mockup's [D793]. */
const leadsGroup = (list: readonly Tab[], at: number) => Boolean(groupOf(list[at])) && groupOf(list[at - 1]) !== groupOf(list[at]);
// A tab group's colours: the session's own agent's its own, the others' from the tiles', none twice in a session.
const GROUP_COLORS = ["violet", "sky", "mint", "pink", "lime", "sunflower", "periwinkle", "rose", "coral"].map((name) => `var(--color-tile-${name})`);
/** Each group's colour in the strip, `owner`'s the agents' orange; another's by its id, so it keeps it, moved on past one taken. */
function groupColors(owner: string, keys: readonly string[]): Map<string, string> {
  const colors = new Map<string, string>();
  for (const key of keys) {
    if (key === owner) colors.set(key, "var(--color-agent-group)");
    else {
      let at = [...key].reduce((sum, char) => sum + char.charCodeAt(0), 0);
      const taken = new Set(colors.values());
      for (let tries = 0; tries < GROUP_COLORS.length && taken.has(GROUP_COLORS[at % GROUP_COLORS.length]!); tries += 1) at += 1;
      colors.set(key, GROUP_COLORS[at % GROUP_COLORS.length]!);
    }
  }
  return colors;
}

/** A file tab is named by its file, a PR tab by its number; a Review, Workers or Subagents tab keeps its kind's name, whatever it shows. */
const pathName = (tab: Tab) => (tab.target === undefined || ["review", "workers", "subagents"].includes(tab.kind) ? TAB_KINDS[tab.kind].name : tab.kind === "pr" ? (tab.target === "list" ? "Pull requests" : tab.target.includes("#") ? tab.target.slice(tab.target.indexOf("/") + 1).replace("#", " #") : `#${tab.target}`) : baseName(tab.target));
const nameOf = (tab: Tab) => (tab.kind === "attachment" ? (tab.target?.split("/")[1] ?? TAB_KINDS.attachment.name) : pathName(tab));

function TabIcon({ owner, tab }: { owner: string; tab: Tab }) {
  if (tab.kind === "browser") return <span className="relative flex shrink-0"><BrowserTabIcon tabId={tab.id} drawer={tab.group ? tab.driver : undefined} /><TabProfileDot owner={owner} tab={tab} /></span>;
  if ((tab.kind === "file" || tab.kind === "attachment") && tab.target !== undefined) return <FileIcon name={nameOf(tab)} />;
  const Icon = TAB_KINDS[tab.kind].icon;
  return <Icon className="size-icon-md shrink-0" />;
}

/** A tab it opened: the kind's icon, its name and ×. Its button is the drag handle, as a button inside a sortable won't start one otherwise; Alt+←/→ moves it from the keyboard. */
function OtherTab({ owner, tab, index, onStep, selected, separator, closing, entering, order, keycap, onClose }: { owner: string; tab: Tab; index: number; onStep: (forward: boolean) => void; selected: boolean; separator: boolean; closing: boolean; entering: boolean; order: string[]; keycap: string | undefined; onClose: () => void }) {
  const { ref, handleRef } = useSortable({ id: tab.id, index, disabled: closing });
  // It grows in once: a node moved in the DOM (a drag, a drop) would otherwise replay it [D432].
  const [fresh, setFresh] = useState(() => justOpened(tab.id) || entering);
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  // A page is named by its title, else its site, as a browser's tab.
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  // A mockup's variant by its letter and name, whatever its page is called.
  const variant = useVariant(tab.group, tab.driver);
  const name = tab.kind === "note" ? note : variant ? variantName(variant) : tab.kind === "browser" ? page?.title || shownAddress(tab.target ?? "", false) || TAB_KINDS.browser.name : nameOf(tab);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            ref={ref}
            data-session-tab
            data-tab-id={tab.id}
            data-fresh={fresh || undefined}
            onTransitionEnd={(event) => event.target === event.currentTarget && setFresh(false)}
            data-separator={separator || undefined}
            data-closing={closing || undefined}
            aria-hidden={closing || undefined}
            inert={closing}
            data-active={selected || undefined}
            className={cx(TAB, LOOK(selected))}
          />
        }
      >
        <button
          ref={handleRef}
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          title={name}
          onMouseDown={noAutoscroll}
          onMouseUp={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            onClose();
          }}
          onClick={() => selectTab(owner, tab.id)}
          onDoubleClick={() => tab.preview && keepTab(owner, tab.id)}
          onKeyDown={(event) => {
            if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
            event.preventDefault();
            onStep(event.key === "ArrowRight");
          }}
          className={BUTTON}
        >
          <TabIcon owner={owner} tab={tab} />
          <span className={cx(TITLE, !keycap && TITLE_CLOSABLE, tab.preview && "italic")}>{name}</span>
          {tab.kind === "browser" && tab.driver && <BrowserYourTurn tabId={tab.id} />}
          <Keycap keycap={keycap} />
        </button>
        {!keycap && (
          <button type="button" aria-label={`Close ${name} tab`} onClick={onClose} className={CLOSE}>
            <X className="size-icon-sm" />
          </button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {tab.preview && (
          <>
            <DropdownMenuItem onClick={() => keepTab(owner, tab.id)}>
              <Pin />
              Keep open
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {tab.kind === "browser" && !owner.startsWith(HOME_DRAFT) && (
          <>
            {/* The session's own agent is Brigadier to the user, whichever CLI it runs [D778]. */}
            {tab.driver ? (
              <DropdownMenuItem onClick={() => takeBackTab(owner, tab.id)}>
                <Undo />
                Take back
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => giveTabToChat(owner, tab.id)}>
                <ArrowRight />
                Give to Brigadier
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <TabMenuItems owner={owner} id={tab.id} order={order} onClose={onClose} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * A tab group, one tab in the strip as every other in all but its fill, its group's colour, faint in back and plain in
 * front, and its agents' state where its icon goes: a spinner while one works, a dot while one waits on the user, a red
 * one after one failed. Clicked, the group's tab last in front shows, its tabs in the row under the bar; its × asks
 * before closing them all [D793 D894 D901].
 */
type Ask = (group: { name: string; key: string }) => void;
type Group = { key: string; tabs: Tab[] };
function GroupTab({ owner, group, index, onStep, shown, color, selected, separator, closing, onAsk }: { owner: string; group: Group; index: number; onStep: (forward: boolean) => void; shown: string; color: string; selected: boolean; separator: boolean; closing: boolean; onAsk: Ask }) {
  const { tabs } = group;
  const { ref, handleRef } = useSortable({ id: `group:${group.key}`, index, disabled: closing });
  const { name, state } = useTabGroup(tabs);
  const onClose = () => onAsk({ name, key: group.key });
  const mockup = Boolean(tabs[0]?.group);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div ref={ref} data-session-tab data-tab-group data-tab-id={shown} data-active={selected || undefined} data-separator={separator || undefined} data-closing={closing || undefined} aria-hidden={closing || undefined} inert={closing} className={cx(TAB, LOOK(selected), "tab-group-tab")} style={{ "--group": color } as CSSProperties} />}
      >
        <button
          ref={handleRef}
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          title={name}
          onMouseDown={noAutoscroll}
          onClick={() => selectTab(owner, shown)}
          onKeyDown={(event) => {
            if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
            event.preventDefault();
            onStep(event.key === "ArrowRight");
          }}
          className={BUTTON}
        >
          {state === "working" ? (
            <Spinner aria-label="Working" className="size-icon-md shrink-0 motion-safe:animate-spin" />
          ) : (
            <span className="relative flex shrink-0">
              <BrowserTabIcon tabId={shown} />
              {state && <span aria-label={state === "failed" ? "Failed" : "Your turn"} data-failed={state === "failed" || undefined} className="tab-group-dot" />}
            </span>
          )}
          <span className={cx(TITLE, TITLE_CLOSABLE)}>{name}</span>
        </button>
        <button type="button" aria-label={`Close ${name}`} onClick={onClose} className={CLOSE}>
          <X className="size-icon-sm" />
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <GroupMenuItems owner={owner} tabs={tabs} mockup={mockup} onClose={onClose} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A group's menu, its tab's and its row's: Ungroup keeps its tabs open as the user's, Close group asks first [D901]. */
function GroupMenuItems({ owner, tabs, mockup, onClose }: { owner: string; tabs: readonly Tab[]; mockup: boolean; onClose: () => void }) {
  const key = groupOf(tabs[0]);
  return (
    <>
      {/* A mockup's tabs are its variants, never the user's own. */}
      {!mockup && key && (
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

/**
 * The group in front's tabs, a row under the bar in its colour, sliding down as one of them comes in front and up as
 * none is, keeping the last group it showed while it goes; its tabs come in one after another, scroll along when
 * crowded, and move by drag or Alt+←/→ within it. It sits at the top of the main area, so the page below moves down
 * with it.
 */
function GroupRow({ owner, items, active, colors, order, closing, entering, keycap, keysOver, onClose, onAsk }: { owner: string; items: readonly ({ tab: Tab } | Group)[]; active: string; colors: ReadonlyMap<string, string>; order: string[]; closing: ReadonlySet<string>; entering: ReadonlySet<string>; keycap: (id: string) => string | undefined; keysOver: (ids: string[]) => (event: ReactKeyboardEvent<HTMLDivElement>) => void; onClose: (id: string) => void; onAsk: Ask }) {
  const groups = items.flatMap((item) => ("key" in item ? [item] : []));
  const open = groups.find((item) => item.tabs.some((tab) => tab.id === active && !closing.has(tab.id)));
  const [last, setLast] = useState(open?.key);
  if (open && open.key !== last) setLast(open.key);
  const group = open ?? groups.find((item) => item.key === last);
  const row = useRef<HTMLDivElement>(null);
  // The main area, under the bar: TabBar is drawn beside it, not in it.
  const [main, setMain] = useState<HTMLElement | null>(null);
  useEffect(() => setMain(document.querySelector<HTMLElement>(".main-surface")), []);
  const { name } = useTabGroup(group?.tabs ?? []);
  if (!main) return null;
  // Where the group starts among the tabs, so a move within it lands there.
  const first = Math.max(tabsOf(owner).tabs.findIndex((each) => groupOf(each) === group?.key), 0);
  const ids = group?.tabs.filter((tab) => !closing.has(tab.id)).map((tab) => tab.id) ?? [];
  const place = (id: string, to: number) => to >= 0 && to < ids.length && moveTab(owner, id, first + to);
  return createPortal(
    <div data-slot="tab-group-row" data-open={open ? "" : undefined} inert={!open} className="tab-group-row" style={group ? ({ "--group": colors.get(group.key) } as CSSProperties) : undefined}>
      <div>
        {group && (
          <div key={group.key} ref={row} className="tab-group-row-inner">
            <span className="tab-group-row-name">{name}</span>
            <div role="tablist" aria-label="Tabs in the group" data-count={ids.length + 1} className="session-tab-list app-no-drag flex h-8 min-w-0 flex-1 items-center" onKeyDown={keysOver(ids)}>
              <div
                className="tab-scroll scroll-edge-fade-x hide-scrollbar flex min-w-0 items-center self-stretch overflow-x-auto"
                onWheel={(event) => Math.abs(event.deltaY) > Math.abs(event.deltaX) && (event.currentTarget.scrollLeft += event.deltaY)}
              >
              <DragDropProvider
                sensors={SENSORS}
                modifiers={[RestrictToElement.configure({ element: () => row.current })]}
                onDragEnd={({ operation, canceled }) => {
                  const { source } = operation;
                  if (!canceled && isSortable(source) && source.index !== source.initialIndex) place(String(source.id), source.index);
                }}
              >
                {group.tabs.map((tab, at) => {
                  const selected = tab.id === active;
                  const gone = closing.has(tab.id);
                  return (
                    <span key={tab.id} className="tab-group-row-tab contents" style={{ "--at": at } as CSSProperties}>
                      <OtherTab owner={owner} tab={tab} index={at} onStep={(forward) => place(tab.id, ids.indexOf(tab.id) + (forward ? 1 : -1))} selected={selected} separator={!selected && !gone && group.tabs[at + 1]?.id !== active} closing={gone} entering={entering.has(tab.id)} order={order} keycap={gone ? undefined : keycap(tab.id)} onClose={() => onClose(tab.id)} />
                    </span>
                  );
                })}
              </DragDropProvider>
              </div>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger render={<TooltipIconButton look="bar" tooltip="Group" className="app-no-drag" />}>
                <DotsHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <GroupMenuItems owner={owner} tabs={group.tabs} mockup={Boolean(group.tabs[0]?.group)} onClose={() => onAsk({ name, key: group.key })} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>,
    main,
  );
}

/** Keeps a removed tab only for its closing slide; one that wasn't there before grows in, as another set's tabs do
 *  when Home changes project [D836]. */
function useTabPresence(tabs: readonly Tab[]) {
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

/** The one bar atop every page but Settings and a project's [D360 D854 D179]: the Chat tab, the tabs it opened, "+", the
 *  toolbar. Click shows, drag reorders, middle-click or Delete closes; the title, rename and ⋯ live on the Chat tab. */
/** `title`: a draft's Chat tab's, a PR's review chat's [D162]. */
export function TabBar({ owner, row, offline, title }: { owner: string; row?: SessionRow | undefined; offline: boolean; title?: string }): ReactNode {
  const tabsProject = useTabsProject();
  const project = owner === HOME ? tabsProject : (row?.project ?? null);
  const now = useTabs(owner);
  const { tabs, active } = now;
  useTabsFromRust(owner);
  const archived = Boolean(row?.archived);
  useTabKeys(owner, archived);
  const presence = useTabPresence(tabs);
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
    for (const tab of tabsHere()) tab.dataset.frozen ??= String(tab.getBoundingClientRect().width);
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

  // The tab in front stays in view as the strip's room changes and as the tabs finish growing or shrinking [D44].
  const count = tabs.length;
  useEffect(() => {
    const list = strip.current;
    if (!list || count === 0) return;
    const reveal = () => {
      const tab = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    list.addEventListener("transitionend", reveal);
    return () => {
      observer.disconnect();
      list.removeEventListener("transitionend", reveal);
    };
  }, [active, count]);

  // Arrows, Home and End go along `ids`, the tabs of the strip as it shows them, or of the group's row.
  const keysOver = (ids: string[]) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab") return;
    const list = event.currentTarget;
    const focus = (id: string) => requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"] [role="tab"]`)?.focus());
    if (matches(event.nativeEvent, "close-focused")) {
      // A group's tab asks first, as its × does.
      if (event.target.closest("[data-tab-group]")) return event.target.closest("[data-tab-group]")?.querySelector<HTMLElement>("[aria-label^='Close']")?.click();
      const id = event.target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
      if (!id || id === CHAT) return;
      event.preventDefault();
      closeTab(owner, id);
      return focus(tabsOf(owner).active);
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const at = ids.indexOf(event.target.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId ?? active);
    const forward = (event.key === "ArrowRight") !== (getComputedStyle(list).direction === "rtl");
    const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (at + (forward ? 1 : -1) + ids.length) % ids.length;
    selectTab(owner, ids[next]!);
    focus(ids[next]!);
  };

  // The wheel scrolls the strip from anywhere on the pill: the chat tab and the pill's edge move it as the tabs do,
  // and a mouse wheel's up and down move it along; a sideways swipe over the strip it already scrolls itself.
  const onWheel = (event: ReactWheelEvent) => {
    const list = strip.current;
    if (!list) return;
    const sideways = Math.abs(event.deltaX) >= Math.abs(event.deltaY);
    if (sideways && list.contains(event.target as Node)) return;
    list.scrollLeft += sideways ? event.deltaX : event.deltaY;
  };

  // The strip's tabs, each group one tab at its first's place [D793].
  const items = presence.tabs.flatMap((tab, at): ({ tab: Tab } | Group)[] => {
    const key = groupOf(tab);
    if (!key) return [{ tab }];
    if (!leadsGroup(presence.tabs, at)) return [];
    const end = presence.tabs.findIndex((each, from) => from > at && groupOf(each) !== key);
    return [{ key, tabs: presence.tabs.slice(at, end < 0 ? undefined : end) }];
  });
  const idOf = (item: (typeof items)[number]) => ("key" in item ? `group:${item.key}` : item.tab.id);
  const front = tabs.find((tab) => tab.id === active);
  const frontId = groupOf(front) ? `group:${groupOf(front)}` : active;
  const colors = groupColors(owner, items.flatMap((item) => ("key" in item ? [item.key] : [])));
  // Each group's tab last in front, which its tab brings back.
  const lastFront = useRef(new Map<string, string>());
  if (front && groupOf(front)) lastFront.current.set(groupOf(front)!, front.id);
  const shownOf = (group: Group) => group.tabs.find((tab) => tab.id === lastFront.current.get(group.key))?.id ?? group.tabs[0]!.id;
  const live = (tab: Tab) => !presence.closing.has(tab.id);
  const spanOf = (item: (typeof items)[number]) => ("key" in item ? item.tabs : [item.tab]).filter(live);
  // The strip's order for the arrows: Chat, then each tab and each group as one.
  const shownOrder = [CHAT, ...items.flatMap((item) => (spanOf(item).length ? ["key" in item ? shownOf(item) : item.tab.id] : []))];
  // The item at `from` put at `to` among the items, a group's tabs moved as one, each to its place in turn: from the
  // far end when it goes right, so none lands inside it.
  const place = (from: number, to: number) => {
    if (to < 0 || to >= items.length || to === from) return;
    const ids = spanOf(items[from]!).map((tab) => tab.id);
    const start = items.toSpliced(from, 1).slice(0, to).flatMap(spanOf).length;
    (to > from ? ids.toReversed() : ids).forEach((id) => moveTab(owner, id, start + ids.indexOf(id)));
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
      <header data-slot="session-tabs" data-settled={settled || undefined} data-ruled={!bare || owner !== HOME || undefined} onPointerLeave={thaw} className={cx(BAR, "session-tab-bar")}>
        {/* The tabs from the start, "+" right after them [D823]: the tabs' room when crowded (session-tab-list). */}
        <div className="@container flex min-w-0 flex-1 items-center gap-2 self-stretch">
          {/* The whole strip is no-drag: a drag region gets no wheel, so the gaps between tabs wouldn't scroll. */}
          <div ref={list} role="tablist" aria-label="Tabs" tabIndex={-1} data-count={items.filter((item) => ("key" in item ? item.tabs.some((tab) => !presence.closing.has(tab.id)) : !presence.closing.has(item.tab.id))).length + 1} className="session-tab-list app-no-drag flex h-8 min-w-0 items-center" onKeyDown={keysOver(shownOrder)} onWheel={onWheel}>
            {/* A rule after Chat unless the front tab is either side of it, as the floating design's [D437 D840]. */}
            {chat}
            <div ref={strip} className="tab-scroll scroll-edge-fade-x hide-scrollbar flex min-w-0 items-center self-stretch overflow-x-auto empty:hidden">
              {/* Held inside the strip, which is a tab high: it moves along the row only. */}
              <DragDropProvider
                sensors={SENSORS}
                modifiers={[RestrictToElement.configure({ element: () => strip.current })]}
                onDragEnd={({ operation, canceled }) => {
                  const { source } = operation;
                  // A browser tab let go over the composer goes to the session's agent, as its menu's Give does [D775].
                  const { x, y } = operation.position.current;
                  const dropped = tabs.find((each) => each.id === String(source?.id));
                  if (!canceled && dropped?.kind === "browser" && !dropped.driver && document.elementsFromPoint(x, y).some((each) => each.closest('[data-slot="composer-card"]'))) {
                    return giveTabToChat(owner, dropped.id);
                  }
                  // A group moves as one tab, so nothing lands inside one [D793].
                  if (!canceled && isSortable(source) && source.index !== source.initialIndex) place(source.initialIndex, source.index);
                }}
              >
                {items.map((item, at) => {
                  const selected = idOf(item) === frontId;
                  const separator = !selected && (at === items.length - 1 || idOf(items[at + 1]!) !== frontId);
                  if ("key" in item) {
                    const closing = item.tabs.every((tab) => presence.closing.has(tab.id));
                    return <GroupTab key={idOf(item)} owner={owner} group={item} index={at} onStep={(forward) => place(at, at + (forward ? 1 : -1))} shown={shownOf(item)} color={colors.get(item.key)!} selected={selected} separator={separator && !closing} closing={closing} onAsk={setAsking} />;
                  }
                  const { tab } = item;
                  const closing = presence.closing.has(tab.id);
                  return <OtherTab key={tab.id} owner={owner} tab={tab} index={at} onStep={(forward) => place(at, at + (forward ? 1 : -1))} selected={selected} separator={separator && !closing} closing={closing} entering={presence.entering.has(tab.id)} order={order} keycap={closing ? undefined : keycap(tab.id)} onClose={() => closeHere(tab.id)} />;
                })}
              </DragDropProvider>
            </div>
          </div>
          {/* With only the chat, "+" slides to the end, with the chat's buttons [D39 D831 D836 D196]. */}
          <span aria-hidden data-bare={bare || undefined} className="session-tab-spacer" />
          {newTab}
          {reconnecting}
        </div>
        <Toolbar owner={owner} />
      </header>
      <GroupRow owner={owner} items={items} active={active} colors={colors} order={order} closing={presence.closing} entering={presence.entering} keycap={keycap} keysOver={keysOver} onClose={closeHere} onAsk={setAsking} />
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
