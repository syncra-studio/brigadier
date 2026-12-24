import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Virtualizer, type CacheSnapshot, type VirtualizerHandle } from "virtua";

import type { Item, Session } from "./item";
import { cameUnder, lastHeld } from "../../../shared/arrivals";
import { lineMaker, numberOf, openedWith, threadActivity, threadSetup, toggleLine, withSetup, type Line } from "./lines";
import { MessageRail } from "./rail";
import { LineRow } from "./rows";
import { COLUMN } from "../components/composer/composer";
import { Find } from "./find";
import { Follow, OLDER } from "./follow";
import { SelectionBar } from "./selection-bar";
import { KeptHold } from "./kept";
import { heights, keepHeights, keepOpened, opened, type Heights, type Phase, type Space } from "./left";
import { arrive, drawnAt, glides, onShow, shownRow, takePlace, takeShown } from "./place";
import { fadeIn } from "./slide";
import { store, useAgentLabel, useAgents } from "../onboarding/api";
import { cx } from "../components/cx";
import { Skeleton } from "../components/skeleton";
import { JumpSign, LiveLine, datedMessages } from "../components/thread/message";
import { type Paged, useRow } from "../daemon";
import { ScrollFade } from "../components/scroll-fade";
import { useWorkWord } from "../../../shared/thread-rows";

/**
 * Where the session comes from: null while it loads. After find went to an island far up (`after` set), `newer` asks
 * for the page under the rows held and `latest` for the newest rows again [D503].
 */
export type Source = { subscribe(listener: () => void): () => void; get(): Session | null; older?(): void; newer?(): void; latest?(): void };
/** `sent(id)`: this window sent the message under this row or command id, so it gets the space below and the glide. */
export type ThreadHandle = { toBottom(): void; toIndex(index: number): void; scrollBy(offset: number): void; sent(id: string): void };

/** Rows on their way, in the old app's shapes [D48]: a message, then a reply's lines. */
function Placeholder() {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      <Skeleton className="ml-auto h-10 w-2/5 rounded-bubble" />
      <Skeleton className="mt-4 h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
    </div>
  );
}

/** A thread still on its way: blank for a moment, as an open is mostly quicker, then its placeholder. */
function Loading() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" className={`${COLUMN} pt-8`}>
      <span className="sr-only">Loading conversation</span>
      {late && <Placeholder />}
    </div>
  );
}

/** Under an island: the newer rows' place, asking for them whenever it's drawn, near the view. */
function Newer({ after, newer }: { after: number; newer?: () => void }) {
  useEffect(() => newer?.(), [after, newer]);
  return (
    <div role="status" className="pt-6">
      <span className="sr-only">Loading newer messages</span>
      <Placeholder />
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();

/** The list's known row heights (left.ts's): by id, since the rows held then can start elsewhere. */
function cacheOf(id: string | undefined, data: readonly { id: string }[]): CacheSnapshot | undefined {
  const known = id === undefined ? undefined : heights.get(id);
  return known && [data.map((line) => known.by.get(line.id) ?? -1), known.estimate];
}

/** Whether `now` is `was` with only its last item's words moved on, as every token of a reply leaves it. */
function sameEnds(was: readonly Item[], now: readonly Item[]): boolean {
  const [a, b] = [was.at(-1), now.at(-1)];
  if (!a || !b || was.length !== now.length || was[0] !== now[0] || a.id !== b.id || a.kind !== b.kind) return false;
  return a.kind !== "message" || b.kind !== "message" || (a.role === b.role && a.origin === b.origin && a.sentAt === b.sentAt);
}

/** The space itself: an empty svg as tall as it, since our code sets no inline styles (D68). */
function Spacer({ space }: { space: Space }) {
  const height = space.use();
  return <svg data-spacer aria-hidden className="block" width="1" height={height} />;
}

/**
 * The session's rows, virtualised, with groups and finished turns' work closed until opened. How it scrolls is
 * defined in follow.ts: a message sent here glides up with space below that its reply grows into. `footer` goes
 * under the last row; `id` is the session's, so a source still on another session draws nothing and each session
 * opens where it was left.
 */
export function Thread({ id, source, footer, ref }: { id?: string; source: Source; footer?: ReactNode; ref?: Ref<ThreadHandle> }) {
  const got = useSyncExternalStore(source.subscribe, source.get);
  const session = id === undefined || got?.id === id ? got : null;
  const list = useRef<VirtualizerHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const scrollEl = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const open = opened.get(id ?? "") ?? NONE;
  const setOpen = useCallback(
    (next: (was: ReadonlySet<string>) => ReadonlySet<string>) => {
      keepOpened(id, next(opened.get(id ?? "") ?? NONE));
      redraw();
    },
    [id],
  );
  const turnList = session?.turns;
  const workList = session?.work;
  const turns = useMemo(() => new Map(turnList?.map((turn) => [turn.id, turn])), [turnList]);
  const work = useMemo(() => new Map(workList?.map((each) => [each.turnId, each])), [workList]);
  const items = session?.items;
  // Under an island find went to, the newest rows load as the view gets there.
  const after = session?.after ?? null;
  const lines = useMemo(lineMaker, []);
  // A streaming reply changes no date: the last answer stays while the rows' ends are the same messages.
  const lastDated = useRef<{ items: readonly Item[]; dated: ReturnType<typeof datedMessages> }>(undefined);
  const dated = useMemo(() => {
    const now = items ?? [];
    const was = lastDated.current;
    const dated = was && sameEnds(was.items, now) ? was.dated : datedMessages(now);
    lastDated.current = { items: now, dated };
    return dated;
  }, [items]);
  const threadRows = useMemo(() => (items ? lines(items, turns, work, open, after !== null, away) : []), [lines, items, turns, work, open, after, away]);
  const last = turnList?.at(-1);
  const running = (last?.status === "running" || Boolean(last?.held)) && !last?.quiet;
  const cli = useAgents().list?.find((each) => each.name === turnList?.at(-1)?.backend)?.label ?? null;
  const setup = useMemo(() => threadSetup(session?.setup, items, turnList?.at(-1), cli), [session?.setup, items, turnList, cli]);
  const all = useMemo(() => withSetup(threadRows, session?.id ?? "", setup, open), [threadRows, setup, open, session?.id]);
  // Older rows arriving above: Virtua keeps what is on screen in place when told the list grew at its start, but until
  // its next scroll end it holds every resize to the list's end, so a row growing below would move the screen. So when
  // rows arrive above, everything stays as drawn for one painted frame, in which Virtua measures what was drawn before
  // they came; then they go in, and the rows from the old first on stay as drawn until Virtua's scroll end, the only
  // place it leaves that mode. A Virtua upgrade must re-run the prepend and both-ends checks.
  const drawn = useRef<readonly Line[]>([]);
  const held = useRef<readonly Line[] | null>(null);
  // Older rows waiting for a painted frame: false while they wait, true once it has passed.
  const ripe = useRef<boolean | null>(null);
  const scrolled = useRef(0);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const before = drawn.current[0]?.id;
  const above = before !== undefined && all[0]?.id !== before && all.some((line) => line.id === before);
  const shift = above && ripe.current === true;
  const frozen = held.current ?? (above ? drawn.current : null);
  const from = frozen ? all.findIndex((line) => line.id === frozen[0]?.id) : -1;
  const merged = useMemo(() => (frozen && from >= 0 ? [...all.slice(0, from), ...frozen] : all), [all, frozen, from]);
  const rows = above && !shift ? drawn.current : merged;
  const letGo = useCallback(() => {
    if (!held.current) return;
    held.current = null;
    redraw();
  }, []);
  useLayoutEffect(() => {
    if (!above && !held.current && drawn.current === rows) return void (ripe.current = null);
    drawn.current = rows;
    held.current = rows === all ? null : frozen;
    if (above && !shift) {
      if (ripe.current === null) {
        ripe.current = false;
        // After the next frame is painted, its sizes have reached Virtua.
        requestAnimationFrame(() =>
          setTimeout(() => {
            if (ripe.current !== false) return;
            ripe.current = true;
            redraw();
          }),
        );
      }
      return;
    }
    ripe.current = null;
    if (!shift || rows === all) return;
    // A list too short to scroll gets no scroll end.
    scrolled.current = 0;
    clearTimeout(wait.current);
    wait.current = setTimeout(() => scrolled.current || letGo(), 200);
  }, [rows, all, frozen, above, shift, letGo]);
  const hasFooter = footer !== undefined && footer !== null && footer !== false;
  const data = rows;
  const drawnData = useRef(data);
  // The heights Virtua has measured, by the drawn rows' ids.
  const measured = (): Heights | undefined => {
    const [sizes, estimate] = list.current?.cache ?? [[]];
    const by = new Map<string, number>();
    drawnData.current.forEach((line, at) => {
      const size = sizes[at] ?? -1;
      if (size >= 0) by.set(line.id, size);
    });
    return by.size ? { by, estimate } : undefined;
  };

  const agent = useAgentLabel(turnList?.at(-1)?.backend);
  // Said once a turn ran here, not for one that ended before the view opened.
  const ran = useRef(false);
  if (running) ran.current = true;
  // The latest turn's phase, from its last row: an assistant message under way is its answer, anything else its work.
  const tail = all.at(-1);
  const phase: Phase = !running ? "idle" : tail?.type === "marks" || (tail?.type === "item" && tail.item.kind === "message" && tail.item.role === "assistant") ? "answer" : "work";
  // The newest user message: the latest turn's top.
  const newest = useMemo(() => {
    for (let at = all.length - 1; at >= 0; at--) {
      const line = all[at]!;
      if (line.type === "item" && line.item.kind === "message" && line.item.role === "user") return line.item;
    }
    return undefined;
  }, [all]);
  // The answer whose actions stay in view: the last turn's, gone once a newer message is sent [D82].
  const latest = useMemo(() => {
    for (let at = all.length - 1; at >= 0; at--) {
      const line = all[at]!;
      if (line.type === "marks") return line.id;
      if (line.type !== "item" || line.item.kind !== "message") continue;
      if (line.item.role === "user") return undefined;
      if (line.actions) return line.id;
    }
    return undefined;
  }, [all]);
  // Thinking whenever a turn is actively running and the bottom row isn't already drawing a live indicator,
  // suppressed when Rust's state has its own card or status line [D170, D327].
  const row = useRow(session?.id ?? id);
  const line = useWorkWord(threadActivity(tail, last, after, row), tail);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const space = useMemo(() => store(0), []);
  const follow = useMemo(() => {
    const made: Follow = new Follow(space, {
      older: () => sourceRef.current.older?.(),
      changed: () => setAway(made.shown()),
      offset: (id) => {
        const at = drawnData.current.findIndex((line) => line.id === id);
        return at < 0 || !list.current ? undefined : { start: list.current.getItemOffset(at), size: list.current.getItemSize(at) };
      },
      // The last row drawn from before it: the header that folds it, or a row kept out of the fold.
      stands: ({ row, n }) => {
        const lines = drawnData.current;
        return n === undefined || lines.some((line) => line.id === row) ? row : lines.findLast((line) => (numberOf(line) ?? Infinity) <= n)?.id;
      },
      // From the list's own offsets, never stale as the rows drawn can be mid-scroll.
      seen: (top, whole) => {
        let at = list.current?.findItemIndex(top);
        if (whole && at !== undefined && list.current!.getItemOffset(at) < top && drawnData.current[at + 1]) at++;
        const line = at === undefined ? undefined : drawnData.current[at];
        const start = line ? list.current!.getItemOffset(at!) : 0;
        // Past the last row, in the footer: none, so it's kept by the distance from the end.
        return line && top < start + list.current!.getItemSize(at!) ? { row: line.id, at: Math.round(start - top), n: numberOf(line) } : null;
      },
    });
    return made;
  }, [space]);
  const toggle = useCallback(
    (id: string) => {
      // What the user opens stays where it is instead of the list following the bottom.
      follow.peek();
      setOpen((was) => toggleLine(was, id, drawnData.current));
    },
    [follow, setOpen],
  );
  const hold = useCallback(() => follow.peek(), [follow]);
  if (follow.pending && newest && [newest.id, newest.cid, newest.turnId].includes(follow.pending)) follow.pending = null;

  // Find in the conversation: it reads the scroller, opens folds and scrolls only through these.
  const scroller = useCallback(() => follow.el, [follow]);
  // A stopped or failed turn's work the user shut while it's the latest opens too.
  const openAll = useCallback((ids: readonly string[]) => setOpen((was) => openedWith(was, ids, drawnData.current)), [setOpen]);
  const toIndex = useCallback((index: number) => (follow.away(), list.current?.scrollToIndex(index, { align: "start" })), [follow]);
  const leaveEnd = useCallback(() => follow.away(), [follow]);

  // Rows too few to scroll give no scroll to ask for older ones on: ask until there is more than a little to scroll.
  const fill = () => {
    const el = follow.el;
    if (el && el.clientHeight > 0 && el.scrollHeight - el.clientHeight <= OLDER) source.older?.();
  };
  useImperativeHandle(ref, () => ({
    toBottom: () => follow.jump(running),
    toIndex: (index) => {
      follow.away();
      list.current?.scrollToIndex(index, { align: "start" });
    },
    scrollBy: (offset) => {
      follow.intend(offset < 0 ? "away" : "toward");
      list.current?.scrollBy(offset);
    },
    sent: (cid) => {
      sourceRef.current.latest?.();
      follow.pending = cid;
      // Release the end snap before the pending bubble grows the footer.
      follow.place();
    },
  }), [follow, running]);

  // Before it is opened, so a running turn opens following its work or its answer.
  useLayoutEffect(() => follow.setPhase(phase), [follow, phase]);
  // A footer shows before the session does: a start from Home has only its message there at first.
  const listed = rows.length > 0 || hasFooter;
  // Read by Virtua once, as the list mounts: made as it appears, from the rows it mounts with (so not on `data`).
  const cache = useMemo(() => (listed ? cacheOf(id, data) : undefined), [listed, id]);
  useLayoutEffect(() => {
    const el = listed ? (box.current?.firstElementChild as HTMLElement | null) : null;
    if (!el) return;
    follow.el = el;
    follow.open(id, running);
    const first = id === undefined ? undefined : takePlace(id);
    if (first !== undefined) {
      follow.pending = first;
      requestAnimationFrame(() => follow.place(false));
    }
    const on: [string, EventListener][] = [
      ["wheel", follow.wheel as EventListener],
      ["keydown", follow.key as EventListener],
      ["pointerdown", follow.press as EventListener],
      ["touchstart", follow.touchStart as EventListener],
      ["touchmove", follow.touchMove as EventListener],
      ["touchend", follow.touchEnd],
    ];
    for (const [type, listener] of on) el.addEventListener(type, listener, { passive: true });
    // A wheel, touch, press or key stops the glide before anything else hears it.
    const stops = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const type of stops) el.addEventListener(type, follow.stopPlacing, { capture: true, passive: true });
    // A scrollbar drag ends wherever the pointer is let go.
    addEventListener("pointerup", follow.release);
    addEventListener("pointercancel", follow.release);
    const observer = new ResizeObserver(() => {
      follow.measured();
      fill();
    });
    observer.observe(el);
    // Virtua's sized content (any row growing or shrinking), and the footer under it.
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    const footed = el.querySelector("[data-footer]");
    if (footed) observer.observe(footed);
    return () => {
      const now = measured();
      if (id !== undefined && now) keepHeights(id, now);
      follow.leave(id);
      for (const [type, listener] of on) el.removeEventListener(type, listener);
      for (const type of stops) el.removeEventListener(type, follow.stopPlacing, { capture: true });
      removeEventListener("pointerup", follow.release);
      removeEventListener("pointercancel", follow.release);
      observer.disconnect();
      follow.el = null;
    };
    // Opened once per list: `running` is read as the list appears.
  }, [follow, listed, id]);
  // Under an island the end isn't the newest: it never follows there, so rows coming under it stay below.
  useLayoutEffect(() => {
    if (after !== null) follow.hold();
  }, [follow, data, after]);
  // The jump button under an island: once the newest rows are back, to their end.
  const toLatest = useRef(false);
  useLayoutEffect(() => {
    if (after !== null || !toLatest.current) return;
    toLatest.current = false;
    follow.jump(running);
  }, [after, follow, running]);
  const lastUser = useRef<string>(undefined);
  useLayoutEffect(() => {
    // A rewind or retry removed the send itself. Its space and scroll position go with it.
    const sent = lastUser.current;
    lastUser.current = after === null ? newest?.id : undefined;
    if (sent && after === null && sent !== newest?.id && !items?.some((item) => item.id === sent)) follow.jump(true);
    else if (phase === "idle" && after === null && drawnData.current !== data) {
      const last = lastHeld(drawnData.current, data);
      const came = last < 0 ? undefined : data[last + 1];
      if (came) follow.arrive(came.id);
    }
    // Rows added under the rest (a turn's, or a message from elsewhere) fade in as they slide into place [D130].
    const fresh = after === null ? cameUnder(drawnData.current, data) : [];
    drawnData.current = data;
    follow.redrawn();
    if (phase === "idle") follow.measured();
    else follow.resized();
    if (fresh.length && follow.el) fadeIn(follow.el, fresh);
    fill();
  }, [follow, data, after, newest?.id]);

  // A row asked for from elsewhere (a plan step's Show in chat): there once drawn, its turns loaded first if not held, the fold it's in opened.
  const shown = useSyncExternalStore(onShow, () => shownRow(id));
  const asked = useRef<number | null>(null);
  const unfolded = useRef<number | null>(null);
  useEffect(() => {
    // Older rows still going in above: asked again once they're drawn.
    if (shown === undefined || id === undefined || !data.length || data !== all) return;
    if ((session?.before ?? 0) <= shown && (after === null || shown < after)) {
      const at = drawnAt(data, items ?? [], shown);
      const line = data[at]!;
      if (line.type === "work" && line.open === false && unfolded.current !== shown) {
        unfolded.current = shown;
        return openAll([line.id]);
      }
      takeShown(id);
      asked.current = unfolded.current = null;
      return void requestAnimationFrame(() => {
        follow.away();
        const tall = (list.current?.getItemSize(at) ?? 0) > (follow.el?.clientHeight ?? 0);
        list.current?.scrollToIndex(at, { align: tall ? "start" : "center", smooth: glides(follow.el, line.id) });
        void arrive(follow.el, line.id);
      });
    }
    const jump = (sourceRef.current as { jump?: (n: number) => Promise<Paged> }).jump;
    if (asked.current !== shown && jump) {
      asked.current = shown;
      // Not ready yet: asked again once the rows come; failed otherwise: dropped.
      void jump(shown).then((paged) => {
        if (paged.ok) return;
        asked.current = null;
        if (paged.error !== "loading") takeShown(id);
      });
    }
  }, [shown, data, all, items, session?.before, after, id, openAll, follow]);

  // Words here would flash on every open; the column stays empty for the moment it takes.
  if (!listed && !session) return <Loading />;
  if (!listed) return <p data-slot="thread-empty" className="flex h-full items-center justify-center text-sm text-muted-foreground">No messages yet</p>;
  const jumps = away || after !== null;
  return (
    // The old app's thread type: 14px, smoothed.
    <div ref={box} className="relative h-full text-sm antialiased">
      {/* Its edges fade out, it keeps its scrolling to itself, and it snaps to the end while following there.
          The footer and the space are in its own flow under Virtua's rows, so a change to the space counts at once and
          nothing the browser clamps reaches the screen [D45]. */}
      <div
        ref={scrollEl}
        className="scroll-gutter-both thread-edge-mask end-snap block size-full overflow-y-auto overscroll-y-contain contain-strict"
        onScroll={() => {
          scrolled.current++;
          follow.scroll();
          if (id !== undefined) follow.keep(id);
          if (id !== undefined) keepHeights(id, measured);
        }}
      >
        {/* Clipped while the rows slide (slide.ts), so a slide never adds to what scrolls [D130]. */}
        <div className="data-sliding:overflow-y-clip">
          <KeptHold value={hold}>
          <Virtualizer
            ref={list}
            scrollRef={scrollEl}
            data={data}
            cache={cache}
            shift={shift}
            bufferSize={1200}
            // A row not yet measured is guessed at the shortest a row is drawn (a one-line row with its gap), never at
            // Virtua's average: a guess too tall shrinks once measured and pulls the screen with it [D45].
            itemSize={54}
            onScrollEnd={letGo}
            // After Virtua drew the rows for the scroll: a row being brought back, drawn now, is put in place.
            onScroll={follow.drawn}
            // Rows Virtua measured: put right in the same pass as its own correction, before the paint. The observer
            // below hears the list's height a frame later, as its box is shallower than the rows.
            onResize={() => follow.resized()}
          >
            {/* The newest row a message: its time and actions in view, as its bubble's on its way, which hide their kept room otherwise. */}
            {(line: Line) => <LineRow key={line.id} {...line} dated={dated.has(line.id)} older={line.id !== latest && !(after === null && line.id === tail?.id && line.type === "item" && line.item.kind === "message" && line.item.role === "user")} onToggle={toggle} />}
          </Virtualizer>
          </KeptHold>
        </div>
        <div data-footer>
          <div className={`${COLUMN} pb-8`}>
            {after !== null && <Newer after={after} newer={source.newer} />}
            {line && <div className="pt-3"><LiveLine line={line} turn={last?.status === "running" || last?.held ? last.id : undefined} /></div>}
            {/* With no rows yet, the footer is the first row, with a first row's gap (rows.tsx). */}
            {/* SentBubbles adds 20 above its first bubble. Match a steer's 24 or a new turn's 32. */}
            {hasFooter && after === null && <div data-rows={rows.length > 0 || undefined} data-first={rows.length === 0 || undefined} className={`${!rows.length ? "pt-8" : running && follow.pending ? "pt-1" : "pt-3"} empty:hidden`}>{footer}</div>}
            <Spacer space={space} />
          </div>
          <div data-end aria-hidden className="end-snap-target" />
        </div>
      </div>
      {/* A screen reader hears a turn start and end, as a polite status. */}
      <p role="status" className="sr-only">{running ? `${agent} is working` : ran.current ? `${agent} finished` : ""}</p>
      <MessageRail rows={data} items={items ?? []} list={list} scroller={scroller} box={box} away={leaveEnd} />
      <Find id={id} source={source} scroller={scroller} rows={data} items={items ?? []} onOpen={openAll} toIndex={toIndex} away={leaveEnd} />
      <SelectionBar source={source} scroller={scroller} />
      {/* Over the composer, the old app's: solid up to the jump button's top while it shows, then the text fades out. */}
      <ScrollFade raised={jumps} />
      {/* Kept in place and faded in and out (the old app's look). Centred on the reading column, which the pinned card
          moves aside, never on the pane. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-6 z-20 mx-auto flex w-full max-w-reading justify-center">
        <button
          type="button"
          aria-label="Jump to the latest"
          aria-hidden={!jumps || undefined}
          tabIndex={jumps ? undefined : -1}
          onClick={jumps ? () => (after === null ? follow.jump(running) : ((toLatest.current = true), source.latest?.())) : undefined}
          className={cx(
            "group/jump flex size-control-md cursor-pointer items-center justify-center rounded-capsule border border-border ground-fill ground-halo text-foreground transition-opacity focus-visible:focus-ring motion-reduce:transition-none",
            jumps ? "pointer-events-auto" : "opacity-0",
          )}
        >
          <JumpSign running={running && jumps} />
        </button>
      </div>
    </div>
  );
}
