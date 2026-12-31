import { type KeyboardEvent, memo, type PointerEvent, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from "react";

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
import { TabIcon, useTabName } from "../shell/other-tab";
import { PANE_BAR, TabBar } from "../shell/tab-bar";
import { isMoved, type Tab, TAB_KINDS, tabAnywhere, useTabs } from "../shell/tab-store";
import { TabContent, useInProject } from "../shell/tab-views";
import { Toolbar } from "../shell/toolbar";
import { useShown } from "../sidebar/actions";
import { useSeen } from "../sidebar/seen";
import { useSpaces } from "../sidebar/spaces";
import { type SessionRow, useSameRow } from "../sidebar/words";
import { chatOf, chatsOf, paneOf, type Split, tabOf } from "../../../shared/splits";
import { SplitDrop } from "./drop";
import { aim, fill, filled, goTo, making, rectOf, resize, splitOf, takeOut, usePaneNow, used } from "./layout";
import { SplitMap } from "./map";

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

// How far a divider goes, as Rust keeps it (core's spaces/splits.rs).
const [LEAST, MOST] = [300, 700];
/** Chromium says nothing as the keyboard goes from one web page straight to another's, so it's looked at this often. */
const PAGE_LOOK_MS = 250;

/** The pane tab `id` shows in: its own, or its chat's. */
function paneWith(id: string | undefined): string | undefined {
  const at = tabAnywhere(id ?? "");
  return at ? (isMoved(at.owner, id!) ? paneOf(at.owner, id!) : at.owner) : undefined;
}

/**
 * A split's panes side by side: chats, each with its own strip and page, and tabs moved out of one. The chat last used
 * (`active`, the hash's) is what the window's own parts act on: its toolbar and side stand here once, for it. `front` is
 * the pane in use, that chat's or its tab's. A press or a key in another makes that one it.
 */
function Panes({ split, active }: { split: Split; active: string }) {
  const rows = useShown(use(RowsHere), active);
  const offline = useDaemonStatus().daemon === null;
  const held = aim.use();
  const full = filled.use() === split.id && !held;
  // The divider's place while it's dragged, kept in Rust as it's let go.
  const [sizes, setSizes] = useState<Partial<Pick<Split, "share" | "tops">> | null>(null);
  const shown = held ? making(split, held.id, held.spot) : { ...split, ...sizes };
  // In one order whatever the layout, so moving one never draws another anew.
  const ids = split.cols.flat().sort();
  const [first] = useState(ids);
  const key = chatsOf(split).sort().join(" ");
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
    if (hand || pane?.matches(":not([data-rest])")) return;
    if (!pane && at?.matches("input, textarea, select, [contenteditable=true], [role=dialog] *")) return;
    if (pane) (at as HTMLElement).blur();
    if (!tabOf(front)) focusComposer(active);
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
  // The pane under the window's own buttons, and the one its toolbar stands over.
  const [start, end] = full ? [front, front] : [shown.cols[0]![0], shown.cols.at(-1)![0]];
  const divided = !full && !held;
  return (
    <main data-slot="tabbed-main" data-split className="split-main relative flex min-h-0 flex-1">
      <div data-slot="split-panes" data-sizing={sizes !== null || undefined} className={cx("split-panes relative min-w-0 flex-1", expanded && "hidden")}>
        {ids.map((id) => {
          const gone = (full && id !== front) || id === held?.id;
          const rect = full && id === front ? { x: 0, y: 0, w: 1, h: 1 } : rectOf(gone ? split : shown, id);
          const row = rows?.find((each) => each.id === chatOf(id));
          const take = () => touch(id);
          return (
            <section
              key={id}
              data-slot="split-pane"
              aria-label={row?.title || "Untitled"}
              data-x={rect.x}
              data-y={rect.y}
              data-w={rect.w}
              data-h={rect.h}
              data-start={id === start || undefined}
              data-tools={(id === end && !(side.shown && !side.narrow)) || undefined}
              data-rest={id !== front || undefined}
              data-gone={gone || undefined}
              data-new={!first.includes(id) || undefined}
              inert={gone}
              className="split-place split-pane group/pane flex flex-col"
              onPointerDownCapture={take}
              onKeyDownCapture={take}
              // Tab lands here with its key down in the one before.
              onKeyUpCapture={(event: KeyboardEvent) => event.key === "Tab" && take()}
            >
              <PaneHere value={chatOf(id)}>
                <PaneRests value={id !== front}>
                  {tabOf(id) ? <TabPane id={id} split={split} full={full} gone={gone} /> : <Pane id={id} row={row} offline={offline} split={split} active={id === active} full={full} gone={gone} />}
                </PaneRests>
              </PaneHere>
            </section>
          );
        })}
        {divided && shown.cols.length > 1 && (
          <Divider
            at={shown.share}
            onSize={(share) => setSizes({ share })}
            onDone={() => {
              if (sizes?.share) resize(split, { share: sizes.share });
              setSizes(null);
            }}
          />
        )}
        {divided &&
          shown.cols.map((col, at) => {
            if (col.length < 2) return null;
            const { x, w } = rectOf(shown, col[0]!);
            return (
              <Divider
                key={at}
                at={shown.tops[at] ?? 500}
                over={{ x, w }}
                onSize={(top) => setSizes({ tops: shown.tops.with(at, top) as Split["tops"] })}
                onDone={() => {
                  if (sizes?.tops) resize(split, { tops: sizes.tops });
                  setSizes(null);
                }}
              />
            );
          })}
      </div>
      <SplitTools owner={active} />
      <Side owner={active} project={project} />
    </main>
  );
}

/** At a pane's top end: over the whole main area or back beside the others, and out of the split. */
function paneTools(split: Split, id: string, full: boolean, out: () => void): ReactNode {
  return full ? (
    <button type="button" onClick={() => fill(split, id, false)} className="app-no-drag flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-capsule bg-fill ps-2.5 pe-3 text-label font-medium text-chat-title hover:bg-fill-hover focus-visible:focus-ring">
      <SplitMap cols={split.cols} share={split.share} on={id} />
      Back to the split
    </button>
  ) : (
    <TitlebarTips>
      <div className="split-tools app-no-drag flex shrink-0 items-center gap-1">
        <TooltipIconButton look="bar" tooltip="Fill the main area" onClick={() => fill(split, id, true)}>
          <Expand />
        </TooltipIconButton>
        <TooltipIconButton look="bar" tooltip="Take out of the split" onClick={out}>
          <X />
        </TooltipIconButton>
      </div>
    </TitlebarTips>
  );
}

/** One chat of a split: its own tab strip over its own page. */
const Pane = memo(function Pane({ id, row, offline, split, active, full, gone }: { id: string; row: SessionRow | undefined; offline: boolean; split: Split; active: boolean; full: boolean; gone: boolean }) {
  useSeen(useRowHere(gone ? undefined : id));
  return (
    <>
      <TabBar owner={id} row={useSameRow(row)} offline={offline && active} tools={paneTools(split, id, full, () => takeOut(split, id, active ? id : null))} />
      <SessionThread id={id} />
    </>
  );
});

/** One tab of a chat in a pane of its own: its icon and name over what it shows. */
function TabPane({ id, split, full, gone }: { id: string; split: Split; full: boolean; gone: boolean }) {
  const owner = chatOf(id);
  const tab = useTabs(owner).tabs.find((each) => each.id === tabOf(id));
  return (
    <>
      <header data-slot="session-tabs" className={cx(PANE_BAR, "session-tab-bar")}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 ps-2 text-label font-medium text-chat-title">{tab && <TabHead owner={owner} tab={tab} />}</div>
        {paneTools(split, id, full, () => takeOut(split, id, id))}
      </header>
      <div data-slot="page-surface" className="relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-content-card bg-background page-surface-clip">
        {tab && (
          <div role="tabpanel" aria-label={TAB_KINDS[tab.kind].name} className="absolute inset-0 flex flex-col space-tint">
            <TabContent owner={owner} tab={tab} active={!gone} />
          </div>
        )}
      </div>
    </>
  );
}

function TabHead({ owner, tab }: { owner: string; tab: Tab }) {
  return (
    <>
      <TabIcon owner={owner} tab={tab} />
      <span className="truncate">{useTabName(owner, tab)}</span>
    </>
  );
}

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
    <div ref={box} className="split-toolbar absolute -end-0.5 z-10 flex h-tab-bar items-center win:pe-caption">
      <Toolbar key={owner} owner={owner} />
    </div>
  );
}

/** The gap between two columns, or (`over`: the column it's in) between two chats one above the other: dragged, it sizes both. */
function Divider({ at, over, onSize, onDone }: { at: number; over?: { x: number; w: number }; onSize: (at: number) => void; onDone: () => void }) {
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
    const along = over ? (event.clientY - box.top) / box.height : (across + gap.offsetWidth / 2) / (box.width + gap.offsetWidth);
    onSize(Math.round(Math.min(Math.max(along * 1000, LEAST), MOST)));
  };
  return (
    <div
      role="separator"
      aria-label="Resize"
      aria-orientation={over ? "horizontal" : "vertical"}
      aria-valuenow={Math.round(at / 10)}
      data-slot="split-divider"
      data-sizing={on || undefined}
      data-x={over ? over.x : at / 1000}
      data-y={over ? at / 1000 : undefined}
      data-w={over?.w}
      className={over ? "split-divider split-divider-low" : "split-divider"}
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
