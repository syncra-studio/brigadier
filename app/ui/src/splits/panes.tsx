import { type KeyboardEvent, memo, type PointerEvent, type SyntheticEvent, use, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { typing } from "../browser/focus-guard";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips } from "../components/tooltip";
import { openThreads, PaneHere, PaneRests, useDaemonStatus } from "../daemon";
import { useSessionDevices } from "../device/views";
import { Expand, X } from "../icons";
import { focusComposer } from "../session/files";
import { RowsHere, SessionThread, useRowHere } from "../session/thread";
import { Side, useDevicesExpanded, useSide } from "../shell/right-panel";
import { useTabName } from "../shell/other-tab";
import { TabBar } from "../shell/tab-bar";
import { isMoved, subscribe, type Tab, TAB_KINDS, tabAnywhere, useTabs } from "../shell/tab-store";
import { chatInFront } from "../shell/tab-strip";
import { TabContent, useInProject } from "../shell/tab-views";
import { Toolbar } from "../shell/toolbar";
import { useShown } from "../sidebar/actions";
import { useSeen } from "../sidebar/seen";
import { useSpaces } from "../sidebar/spaces";
import { type SessionRow, useSameRow } from "../sidebar/words";
import { chatOf, chatsOf, isGroup, paneOf, panesOf, type Split, type SplitNode, tabOf } from "../../../shared/splits";
import { SplitDrop } from "./drop";
import { aim, blockRect, drawn, fill, filled, type Gap, goTo, isAlone, making, paneNow, type Rect, rectOf, resize, sized, splitOf, takeOut, usePaneNow, used, within } from "./layout";
import { SplitMap } from "./map";
import { lift } from "./move";

/** The open chat: on its own, or in its split beside the others. */
export function SessionArea({ id }: { id: string }) {
  const { splits } = useSpaces();
  const split = splitOf(splits, id);
  return (
    <>
      {split ? <Panes key={split.id} split={split} active={id} /> : <SessionThread id={id} />}
      <SplitDrop id={id} split={split} />
    </>
  );
}

/** Chromium says nothing as the keyboard goes from one web page straight to another's, so it's looked at this often. */
const PAGE_LOOK_MS = 250;

const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
/** How near its top edge the pointer brings a part's grip out. */
const GRIP_NEAR = 24;

/** The pane tab `id` shows in: its own, or its chat's. */
function paneWith(id: string | undefined): string | undefined {
  const at = tabAnywhere(id ?? "");
  return at ? (isMoved(at.owner, id!) ? paneOf(at.owner, id!) : at.owner) : undefined;
}

/**
 * A split's sessions together, each a block: its one tab bar over its parts, the chat and the tabs joined with it. The chat
 * last used (`active`, the hash's) is what the window's own parts act on: its toolbar and side stand here once, for it.
 * `front` is the pane in use, that chat's or its tab's. A press or a key in another makes that one it.
 */
function Panes({ split, active }: { split: Split; active: string }) {
  const rows = useShown(use(RowsHere), active);
  const offline = useDaemonStatus().daemon === null;
  const held = aim.use();
  const full = filled.use();
  // A part goes on moving inside its session's block while that fills the main area.
  const fills = full?.split === split.id && !(held && (held.whole || full.part)) ? full : null;
  // The divider dragged, by the node before it, and that node's size: for the layout it began in, kept in Rust as it's let go.
  const [drag, setDrag] = useState<{ on: SplitNode; path: number[]; size: number } | null>(null);
  const sizing = drag?.on === split.layout ? drag : null;
  const shown = held ? making(split.layout, held, held.spot) : sizing ? sized(split.layout, sizing.path, sizing.size) : split.layout;
  // In one order whatever the layout, so moving one never draws another anew.
  const ids = panesOf(split.layout).sort();
  const chats = chatsOf(split).sort();
  const [first] = useState(ids);
  const key = chats.join(" ");
  const alone = useSyncExternalStore(subscribe, () => chats.filter(isAlone).join(" ")).split(" ");
  const front = usePaneNow(active);
  const latest = useRef({ active, front });
  latest.current = { active, front };
  useLayoutEffect(() => openThreads(key.split(" "), active), [key, active]);
  useLayoutEffect(() => used(split, front), [front, split.id]);
  useLayoutEffect(() => () => openThreads([latest.current.active], latest.current.active), []);
  useSessionDevices(active);

  // Set as the user's own press or key makes a pane the one in use: the keyboard is where they put it.
  const byHand = useRef(false);
  const touch = (id: string) => {
    if (id === latest.current.front || !ids.includes(id)) return;
    byHand.current = true;
    goTo(id);
  };
  const touched = useRef(touch);
  touched.current = touch;
  // From the sidebar, Back or a chat taken out, the keyboard goes to the chat's own message, never from a field elsewhere.
  useEffect(() => {
    const hand = byHand.current;
    byHand.current = false;
    const at = document.activeElement;
    const pane = at?.closest("[data-slot=split-pane]");
    if (hand || pane?.matches(":not([data-rest])") || at?.closest("[role=tablist]")) return;
    if (!pane && at?.matches("input, textarea, select, [contenteditable=true], [role=dialog] *")) return;
    if (pane) (at as HTMLElement).blur();
    if (!tabOf(front) && !isAlone(active)) focusComposer(active);
  }, [front]);
  // An agent's shield lies over its page, outside the pane, and keeps the press to itself.
  useEffect(() => {
    const press = (event: Event) => {
      const shield = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-agent-tab]") : null;
      const pane = shield && paneWith(shield.dataset.agentTab);
      if (pane) touched.current(pane);
    };
    addEventListener("pointerdown", press, true);
    return () => removeEventListener("pointerdown", press, true);
  }, []);
  // A press in a web page reaches no part of the app: only the keyboard going to it tells.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const look = () => {
      const page = document.activeElement;
      if (!(page instanceof HTMLElement) || page.tagName !== "WEBVIEW") return stop();
      const pane = typing(page) ? paneWith(page.dataset.tab) : undefined;
      if (pane) touched.current(pane);
      timer ??= setInterval(look, PAGE_LOOK_MS);
    };
    addEventListener("blur", look);
    addEventListener("focus", stop);
    return () => {
      stop();
      removeEventListener("blur", look);
      removeEventListener("focus", stop);
    };
  }, []);

  const side = useSide(active);
  const expanded = useDevicesExpanded(active);
  const project = useInProject(active);
  const { gaps } = drawn(shown);
  const group = isGroup(split);
  const divider = (gap: Gap, of = WHOLE) => (
    <Divider
      key={gap.path.join()}
      gap={{ ...gap, ...within(gap, of) }}
      inner={gap.chat !== undefined}
      onSize={(to) => setDrag({ on: split.layout, path: gap.path, size: Math.round((gap.dir === "row" ? of.x + to * of.w : of.y + to * of.h) * 1000) - gap.from })}
      onDone={() => {
        if (sizing) resize(split, shown);
        setDrag(null);
      }}
    />
  );
  return (
    <main data-slot="tabbed-main" data-split className="split-main relative flex min-h-0 flex-1">
      <div data-slot="split-panes" data-sizing={sizing !== null || undefined} className={cx("split-panes relative min-w-0 flex-1", expanded && "hidden")}>
        {chats.map((chat) => {
          const row = rows?.find((each) => each.id === chat);
          const parts = ids.filter((id) => chatOf(id) === chat);
          const out = (fills && chat !== active) || (held?.whole && chatOf(held.id) === chat) || false;
          const layout = out ? split.layout : shown;
          const block = blockRect(layout, chat);
          const rect = fills && !out ? WHOLE : block;
          const moves = held && !held.whole && chatOf(held.id) === chat ? held.id : undefined;
          // One part over the whole block: the one filling the main area, or the chat's with a tab that's not joined in front.
          const lone = parts.length > 1 && !moves && alone.includes(chat);
          const over = fills?.part ? front : lone ? chat : undefined;
          const goneIs = (id: string) => out || id === moves || (over !== undefined && id !== over);
          // Its bar's: whichever part of it was in use still is. Not from its own buttons: one taken out while another is in use leaves that one so.
          const takeBar = (event: SyntheticEvent) => !(event.target as Element).closest(".split-tools, .split-parts") && touch(paneNow(chat));
          return (
            <div
              key={chat}
              data-slot="split-block"
              data-chat={chat}
              data-x={rect.x}
              data-y={rect.y}
              data-w={rect.w}
              data-h={rect.h}
              data-top={rect.y === 0 || undefined}
              data-tools={(rect.y === 0 && !(side.shown && !side.narrow)) || undefined}
              data-rest={chat !== active || undefined}
              data-gone={out || undefined}
              data-new={!first.includes(chat) || undefined}
              inert={out}
              className="split-place split-block flex flex-col"
              onPointerDownCapture={takeBar}
              onKeyDownCapture={takeBar}
              onKeyUpCapture={(event: KeyboardEvent) => event.key === "Tab" && takeBar(event)}
            >
              <PaneHere value={chat}>
                <PaneRests value={chat !== active}>
                  <Bar chat={chat} row={row} offline={offline && chat === active} split={split} part={group ? chat : lone ? undefined : front} full={fills !== null} seen={!goneIs(chat)} />
                </PaneRests>
                <div data-slot="split-parts" className="split-parts relative min-h-0 flex-1">
                  {parts.map((id) => {
                    const gone = goneIs(id);
                    const at = id === over ? WHOLE : within(rectOf(id === moves ? split.layout : layout, id), block);
                    const take = () => touch(id);
                    const moving = !fills && (group || !lone);
                    return (
                      <section
                        key={id}
                        data-slot="split-pane"
                        aria-label={row?.title || "Untitled"}
                        data-x={at.x}
                        data-y={at.y}
                        data-w={at.w}
                        data-h={at.h}
                        data-rest={id !== front || undefined}
                        data-gone={gone || undefined}
                        data-new={(first.includes(chat) && !first.includes(id)) || undefined}
                        inert={gone}
                        className="split-place split-pane flex flex-col"
                        onPointerDownCapture={take}
                        onKeyDownCapture={take}
                        // Tab lands here with its key down in the one before.
                        onKeyUpCapture={(event: KeyboardEvent) => event.key === "Tab" && take()}
                        onPointerMove={({ currentTarget: it, clientY }) => it.toggleAttribute("data-near", clientY - it.getBoundingClientRect().top < GRIP_NEAR)}
                        onPointerLeave={(event) => event.currentTarget.removeAttribute("data-near")}
                      >
                        <PaneRests value={id !== front}>
                          {tabOf(id) ? <TabPart id={id} gone={gone} grip={moving} /> : <SessionThread id={id} />}
                          {!tabOf(id) && moving && <Grip id={id} whole={group && (parts.length === 1 || lone)} title={row?.title || "Untitled"} />}
                        </PaneRests>
                      </section>
                    );
                  })}
                  {!held && over === undefined && gaps.filter((gap) => gap.chat === chat).map((gap) => divider(gap, block))}
                </div>
              </PaneHere>
            </div>
          );
        })}
        {!held && !fills && gaps.filter((gap) => !gap.chat).map((gap) => divider(gap))}
      </div>
      <SplitTools owner={active} />
      <Side owner={active} project={project} />
    </main>
  );
}

/** A session's bar over its block, at its end the buttons for `part`, a group's whole session or one part of its own: over the
 *  whole main area or back beside the others, and out of the split. `seen`: its chat isn't hidden behind another part. */
const Bar = memo(function Bar({ chat, row, offline, split, part, full, seen }: { chat: string; row: SessionRow | undefined; offline: boolean; split: Split; part: string | undefined; full: boolean; seen: boolean }) {
  useSeen(useRowHere(seen ? chat : undefined));
  const tools = full ? (
    <button type="button" onClick={() => fill(split, paneNow(chat), false)} className="app-no-drag flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-capsule bg-fill ps-2.5 pe-3 text-label font-medium text-chat-title hover:bg-fill-hover focus-visible:focus-ring">
      <SplitMap layout={split.layout} on={paneNow(chat)} />
      Back to the split
    </button>
  ) : (
    part && (
      <TitlebarTips>
        <div className="split-tools app-no-drag flex shrink-0 items-center gap-1">
          <TooltipIconButton look="bar" tooltip="Fill the main area" onClick={() => fill(split, paneNow(chat), true)}>
            <Expand />
          </TooltipIconButton>
          <TooltipIconButton look="bar" tooltip="Take out of the split" onClick={() => takeOut(split, part, chatInFront() === chat ? part : null)}>
            <X />
          </TooltipIconButton>
        </div>
      </TitlebarTips>
    )
  );
  return <TabBar owner={chat} row={useSameRow(row)} offline={offline} tools={tools ?? null} />;
});

/** A tab joined with its chat, in its own part of the block. */
function TabPart({ id, gone, grip }: { id: string; gone: boolean; grip: boolean }) {
  const owner = chatOf(id);
  const tab = useTabs(owner).tabs.find((each) => each.id === tabOf(id));
  return (
    <>
      <div data-slot="page-surface" className="relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-content-card bg-background page-surface-clip">
        {tab && (
          <div role="tabpanel" aria-label={TAB_KINDS[tab.kind].name} className="absolute inset-0 flex flex-col space-tint">
            <TabContent owner={owner} tab={tab} active={!gone} />
          </div>
        )}
      </div>
      {tab && grip && <TabGrip id={id} tab={tab} />}
    </>
  );
}

const TabGrip = ({ id, tab }: { id: string; tab: Tab }) => <Grip id={id} whole={false} title={useTabName(chatOf(id), tab)} />;

/** What moves a part, or a session that is one part, from its top edge; the keyboard has the menus. */
const Grip = ({ id, whole, title }: { id: string; whole: boolean; title: string }) => <div aria-hidden className="split-grip" onPointerDown={(event) => lift(event, { id, whole, title })} />;


/** The window's toolbar over the split's end corner, for the chat last used; the strip under it leaves it its width. */
function SplitTools({ owner }: { owner: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => el.parentElement!.setAttribute("data-tools-width", String(el.offsetWidth));
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="split-toolbar absolute end-0 z-10 flex h-tab-bar items-center win:pe-caption">
      <Toolbar key={owner} owner={owner} />
    </div>
  );
}

/** The gap between two nodes of a row or a column: dragged, it sizes both; `onSize` gets where it's held, 0 to 1 of the room it's in. `inner`: inside one session's block. */
function Divider({ gap: { dir, x, y, w, h }, inner, onSize, onDone }: { gap: Rect & Pick<Gap, "dir">; inner: boolean; onSize: (to: number) => void; onDone: () => void }) {
  const low = dir === "col";
  const [on, setOn] = useState(false);
  const stop = () => {
    if (!on) return;
    setOn(false);
    onDone();
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!on) return;
    // A release that never reached it still ends the drag.
    if (!(event.buttons & 1)) return stop();
    const gap = event.currentTarget;
    const box = gap.parentElement!.getBoundingClientRect();
    const across = getComputedStyle(gap).direction === "rtl" ? box.right - event.clientX : event.clientX - box.left;
    const along = low ? (inner ? (event.clientY - box.top + gap.offsetHeight / 2) / (box.height + gap.offsetHeight) : (event.clientY - box.top) / box.height) : (across + gap.offsetWidth / 2) / (box.width + gap.offsetWidth);
    onSize(along);
  };
  return (
    <div
      role="separator"
      aria-label="Resize"
      aria-orientation={low ? "horizontal" : "vertical"}
      aria-valuenow={Math.round((low ? y : x) * 100)}
      data-slot="split-divider"
      data-sizing={on || undefined}
      data-x={x}
      data-y={y}
      data-w={w}
      data-h={h}
      className={low ? "split-divider split-divider-low" : "split-divider"}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setOn(true);
      }}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    />
  );
}
