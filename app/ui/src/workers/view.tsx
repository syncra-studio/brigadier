import { Fragment, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Virtualizer, type VirtualizerHandle } from "virtua";

import { cx } from "../components/cx";
import { Section } from "../components/section";
import { TooltipIconButton } from "../components/icon-button";
import { ProviderMark } from "../components/composer/model-picker";
import { ArrowLeft, ChevronRight, InfoCircle, Spinner, X } from "../icons";
import { Button } from "../components/button";
import { RefreshesRow } from "../components/thread/work";
import { STEPS } from "../components/thread/activity-row";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { Body } from "../components/thread/body";
import { Pictures } from "../components/thread/pictures";
import { SetupRow } from "../components/thread/setup";
import type { Item, Setup, Turn, Work } from "../thread/item";
import { OfferRow } from "../offer/card";
import { KeptHold } from "../thread/kept";
import { type Line, lineMaker } from "../thread/lines";
import { drawnAt, onShow, shownRow, takeShown } from "../thread/place";
import { Markdown } from "../thread/markdown";
import { AnswerRefs } from "../thread/refs";
import { AppRow } from "../thread/app-card";
import { DrawingRow } from "../thread/drawing";
import { GroupLine } from "../components/thread/body";
import { LiveLine } from "../components/thread/message";
import { px } from "../components/resize-handle";
import { duration, hhmm, useSecond } from "../thread/words";
import { useProviderMark } from "../session/model";
import { AgentKindTag, finished, onHand, waiting, type Worker } from "./chip";
import { liveLine } from "../../../shared/session/turn";
import { useWorkWord } from "../../../shared/thread-rows";
import { refreshesOf } from "../../../shared/refreshes";
import { reviewerModel, reviewTime, reviewWork } from "../../../shared/workers";

/*
 * One worker in its tab, as the old app's WorkerDetail, WorkerThread and WorkerBrief [D3013] under a
 * header [D82]: back, its glyph, its name and, at the end, "‹model› · ‹effort›"; below, its brief as the thread's first bubble, what routing picked
 * for it [D3018], how long it worked, and its thread; the user messages it from its own composer below or the parent's [D293].
 */

/** Its header [D82]: back from its details, its glyph, its name and kind tag, its provider mark + model + effort, and its Details icon. View only. */
export function WorkerHeader({ worker, subagent = false, details = false, onBack, onToggleDetails }: {
  worker: Worker;
  subagent?: boolean;
  details?: boolean;
  /** Back to its thread from its details; none beside the rail, which is the way back to the rest. */
  onBack?: () => void;
  onToggleDetails: () => void;
}) {
  const mark = useProviderMark(worker.backend);
  return (
    <header data-slot="worker-header" className="flex h-10 min-w-0 shrink-0 items-center gap-2 border-b border-border ps-4 pe-2.5">
      {onBack && (
        <TooltipIconButton tooltip="Back to thread" look="toolbar" size="icon-sm" onClick={onBack}>
          <ArrowLeft />
        </TooltipIconButton>
      )}
      <WorkerGlyph id={worker.id} outline={subagent} className="size-5.5" />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <h2 className="flex min-w-0">
          <button
            type="button"
            aria-label={`Details: ${worker.name}`}
            aria-pressed={details}
            data-slot="worker-header-name"
            title={worker.name}
            onClick={onToggleDetails}
            className="min-w-0 cursor-pointer truncate rounded-control text-sm font-medium focus-visible:focus-ring"
          >
            {worker.name}
          </button>
        </h2>
        <AgentKindTag subagent={subagent} />
      </div>
      {/* Its provider mark and Rust's "Opus 5.5 · High". */}
      {(mark || worker.model) && (
        <span className="flex max-w-1/2 min-w-0 shrink-0 items-center gap-1.5 text-xs text-faint-foreground">
          {mark && <ProviderMark mark={mark} className="size-icon-sm shrink-0 text-muted-foreground" />}
          {worker.model && <span className="min-w-0 truncate">{worker.model}</span>}
        </span>
      )}
      <TooltipIconButton
        tooltip={details ? "Back to thread" : "Details"}
        look="toolbar"
        size="icon-sm"
        pressed={details}
        data-slot="worker-header-details"
        onClick={onToggleDetails}
      >
        <InfoCircle />
      </TooltipIconButton>
    </header>
  );
}

/** Its details page, as the old WorkerDetails: its state since the header dropped it [D885], why this model, its review, and the instructions it was started with. */
export function WorkerDetails({ worker }: { worker: Worker }) {
  return (
    <div data-slot="worker-details" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 wrap-anywhere">
      <div className="flex flex-col gap-4">
        <h3 className="text-sm font-medium">Details</h3>
        <Section title="Status">
          <p className="text-sm">{worker.word}</p>
          {worker.startedAt > 0 && <p className="text-xs text-muted-foreground">Started {hhmm(worker.startedAt)}</p>}
        </Section>
        {worker.model && <Section title="Why this model">
          <p className="text-sm">{worker.model}</p>
          {worker.receipt && <p className="text-xs text-muted-foreground">{worker.receipt}</p>}
          {worker.why && <p className="text-xs text-muted-foreground first-letter:uppercase">{worker.why}</p>}
          {worker.asked && <p className="text-xs text-muted-foreground">{worker.asked}</p>}
        </Section>}
        {worker.review && <Section title="Review">
          <p className="text-sm">{worker.review}</p>
        </Section>}
        {worker.brief && <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Instructions</h3>
          <div className="text-sm leading-relaxed">
            <AnswerRefs text={worker.brief} done>
              <Markdown text={worker.brief} keep={`instructions:${worker.id}`} />
            </AnswerRefs>
          </div>
        </section>}
      </div>
    </div>
  );
}

/** The brief, as the thread's first bubble: three lines, then "Show brief" for the rest. */
function WorkerBrief({ id, text }: { id: string; text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || open) return;
    const measure = () => setLong(text.length > 0 && element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, text]);
  return (
    <div data-slot="worker-brief" className="flex max-w-full min-w-0 flex-col gap-1 self-end rounded-thread bg-muted px-3 py-2 text-sm">
      <div ref={body} data-slot="worker-instructions" className={cx("min-w-0 leading-relaxed wrap-anywhere", !open && "line-clamp-3")}>
        <AnswerRefs text={text} done>
          <Markdown text={text} keep={`brief:${id}`} />
        </AnswerRefs>
      </div>
      {(long || open) && (
        <button type="button" onClick={() => setOpen(!open)} className="cursor-pointer self-start rounded-control text-xs text-row-foreground hover:text-foreground focus-visible:focus-ring">
          {open ? "Show less" : "Show brief"}
        </button>
      )}
    </div>
  );
}

/** "Working for 1m 2s" while it works, "Worked for 3m 10s" once finished, "Ended after 3m 10s" when ended, with no hairline as the thread's [D93]. */
function WorkHeader({ worker, turns }: { worker: Worker; turns: readonly Turn[] }) {
  const done = finished(worker);
  const waits = waiting(worker);
  const now = useSecond(!done && !waits);
  // Its turns' time, so the waits between its messages don't count; from its start while it has none.
  const ms = turns.length === 0 ? (done ? (worker.lastAt ?? now) : now) - worker.startedAt : turns.reduce((sum, turn) => sum + Math.max(0, (turn.endedAt ?? now) - turn.startedAt), 0);
  const took = duration(ms);
  // Held before its first turn, it hasn't worked yet: Needs you or Limit until says why.
  if (turns.length === 0 && waits) return null;
  return (
    <div data-slot="worker-work-header" className="text-sm text-faint-foreground tabular-nums">
      {worker.kind === "stopped"
        ? `Ended after ${took}`
        : worker.kind === "paused"
          ? `Paused · worked for ${took}`
          : waits
            ? `${worker.word} · worked for ${took}`
            : done
              ? `Worked for ${took}`
              : `Working for ${took}`}
    </div>
  );
}

const NO_WORK: ReadonlyMap<string, Work> = new Map();
const NO_REVIEWS: readonly TimelineReview[] = [];

/** One row of its thread: a group, a reply with no actions, a message it was sent as a bubble, or the thread's own row. */
function Row({ line, onToggle }: { line: Shown; onToggle: (id: string) => void }) {
  if (line.type === "group") return <GroupLine {...line} onToggle={onToggle} />;
  const { item } = line;
  if (item.kind === "message" && item.origin !== "system") {
    // A reply still streaming shows from its first word.
    if (item.streaming && !item.text.trim()) return null;
    return item.role === "user" ? (
      <div data-slot="worker-received" className="max-w-full min-w-0 self-end rounded-thread bg-muted px-3 py-2 text-sm">
        <AnswerRefs text={item.text} done>
          <Markdown text={item.text} keep={item.id} />
        </AnswerRefs>
      </div>
    ) : (
      <div className="min-w-0 leading-relaxed wrap-anywhere text-foreground">
        <AnswerRefs text={item.text} done={!item.streaming}>
          <Markdown text={item.text} keep={item.id} streaming={item.streaming} />
        </AnswerRefs>
      </div>
    );
  }
  if (line.pictures) return <Pictures pictures={line.pictures} />;
  // Its drawings and setup cards act as the worker's own: live.tsx gives its thread the worker's session.
  if (item.kind === "drawing") return <DrawingRow item={item} />;
  if (item.kind === "app") return <AppRow item={item} />;
  if (item.kind === "offer") return <OfferRow items={(line.batch as (typeof item)[]) ?? [item]} />;
  return <Body item={item} turn={line.turn} step={false} used={line.used} />;
}

type Shown = Extract<Line, { type: "item" | "group" }>;

/**
 * What it does right now as the thread's last line, when its last row doesn't say it: the turn's latest run (its live
 * step or its own Thinking line), a running or waiting step, thinking, or a reply as it streams, does.
 */
function thinking(rows: readonly Shown[]): boolean {
  // A reply not yet begun draws nothing: the row above it says what it does; and its pictures come under its latest step.
  const last = rows.findLast((line) => !(line.type === "item" && (line.pictures || line.item.kind === "message" && line.item.streaming && !line.item.text.trim())));
  if (last?.type === "group") return !last.item.run;
  const item = last?.item;
  if ((item?.kind === "tool" || item?.kind === "fileChange" || item?.kind === "childAgent") && (item.progress === "running" || item.progress === "pending")) return false;
  return !((item?.kind === "reasoning" || item?.kind === "message") && item.streaming);
}

/** Its live line while it's `on`, timed as the thread's own. */
const useLiveLine = (on: boolean, worker: Worker, rows: readonly Shown[]) => useWorkWord(on && thinking(rows) ? liveLine(worker.state) : null, rows.at(-1));

/**
 * Its thread, read only, as the old WorkerTranscript: the brief, the receipt, how long it worked, its earlier rows
 * folded once it's over ("4 previous messages"), its last three, the live line while it works, and what it waits for.
 */
/** A thread's rows as the panel draws them: Rust's groups, without the thread's turn headers (so nothing folds under one) and answer actions, each group opening on its own. */
function useShown(items: readonly Item[], turns: readonly Turn[]) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const lines = useMemo(lineMaker, []);
  const byId = useMemo(() => new Map(turns.map((turn) => [turn.id, { ...turn, liveFolds: false }])), [turns]);
  const rows = useMemo(() => lines(items, byId, NO_WORK, opened).filter((line): line is Shown => line.type === "item" || line.type === "group"), [lines, items, byId, opened]);
  // Gathered under its own header, as the thread's are.
  const refreshes = useMemo(() => refreshesOf(items, byId), [items, byId]);
  return { rows, toggle, refreshes };
}

/** A review in its worker's timeline: one in the worker's own thread, at its start [option A]. */
export type TimelineReview = { id: string; at: number; live: boolean; node: ReactNode };

export function WorkerThread({ worker, items, turns, partial, setup, footer, reviews = NO_REVIEWS }: {
  worker: Worker;
  items: readonly Item[];
  turns: readonly Turn[];
  /** Its earlier rows aren't loaded. */
  partial?: boolean;
  setup?: Setup | null;
  /** Messages on their way, under its last row [D108]. */
  footer?: ReactNode;
  /** Its reviews, each between its rows by when it began: its work before, its fixes after. */
  reviews?: readonly TimelineReview[];
}) {
  const [open, setOpen] = useState(false);
  const { rows, toggle, refreshes } = useShown(items, turns);
  // Each review before the first row of a turn begun after it, else after its last.
  const place = reviews.map((review) => {
    const at = rows.findIndex((line) => (line.turn?.startedAt ?? 0) > review.at);
    return at < 0 ? rows.length : at;
  });
  const working = worker.kind === "working";
  // Never while it waits on its lead or stalls: Rust's state says it isn't thinking [D170]. While its review runs, the
  // review says what happens.
  const word = useLiveLine(working && !reviews.some((review) => review.live), worker, rows);
  // Its history folded once it's over, as it was when its rows first came: one that ends while watched keeps its rows
  // where they are, so nothing moves into the fold or jumps.
  const [fold, setFold] = useState<number | null>(null);
  if (fold === null && rows.length > 0) setFold(working || worker.kind === "stopped" ? 0 : Math.max(0, rows.length - 3));
  const folded = open ? 0 : (fold ?? 0);
  // One placed in the fold shows over its first open row: a fold never hides a review.
  const reviewsAt = (index: number) => reviews.map((review, k) => (place[k] === index || (index === folded && place[k] < folded)) && <Fragment key={review.id}>{review.node}</Fragment>);
  const count = rows.slice(0, fold ?? 0).reduce((sum, line) => sum + (line.type === "group" ? line.item.steps.reduce((n, step) => n + step.n, 0) : 1), 0);
  const data = useMemo(() => [HEAD, ...rows.slice(folded)], [rows, folded]);

  // A live one follows new output while the view is scrolled to the bottom, as its rows are measured too.
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const hold = () => {
    pinned.current = false;
  };
  const follow = () => {
    const element = scroll.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  };
  useLayoutEffect(follow, [rows]);
  // A trailing review streams below the list: its growth is followed too.
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(follow);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, []);
  // A row asked for from elsewhere (a setup card just put up), the fold it's in opened first.
  const list = useRef<VirtualizerHandle>(null);
  const shown = useSyncExternalStore(onShow, () => shownRow(worker.id));
  useEffect(() => {
    if (shown === undefined || rows.length === 0) return;
    const at = drawnAt(rows, items, shown);
    if (at < folded) return setOpen(true);
    takeShown(worker.id);
    pinned.current = false;
    // The list's first entry is its head.
    list.current?.scrollToIndex(at - folded + 1, { align: "center" });
  }, [shown, rows, items, folded, worker.id]);
  return (
    <div
      ref={scroll}
      data-slot="worker-thread"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-6 text-sm wrap-anywhere"
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < px("--spacing-row");
      }}
    >
      <div ref={content} className="mx-auto max-w-reading min-w-0">
        <KeptHold value={hold}>
        <Virtualizer ref={list} scrollRef={scroll} data={data} itemSize={54} onResize={follow}>
          {(line, index) =>
            line === HEAD ? (
              <div key={HEAD} className="flex flex-col gap-4 pt-5 pb-4">
                {worker.brief && <WorkerBrief id={worker.id} text={worker.brief} />}
                {worker.receipt && <p data-slot="worker-picked" className="text-sm text-muted-foreground">{worker.receipt}</p>}
                <div>
                  <WorkHeader worker={worker} turns={turns} />
                  {refreshes.length > 0 && <RefreshesRow keep={`${worker.id}:refreshes`} refreshes={refreshes} partial={partial} />}
                </div>
                {/* Its worktree, first in its work as in the thread [D70]. */}
                {setup && <SetupRow keep={`${worker.id}:setup`} setup={setup} />}
                {count > 0 && (
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => ((pinned.current = false), setOpen(!open))}
                    className="flex min-h-7 w-full cursor-pointer items-center gap-1 border-b border-border text-start text-sm text-faint-foreground hover:text-foreground focus-visible:focus-ring"
                  >
                    {count} previous {count === 1 ? "message" : "messages"}
                    <ChevronRight aria-hidden className={cx("size-3", open ? "-rotate-90" : "rotate-90")} />
                  </button>
                )}
              </div>
            ) : (
              <div key={line.id} className="flex flex-col gap-4 pb-4 empty:pb-0">
                {reviewsAt(folded + index - 1)}
                <Row line={line} onToggle={toggle} />
              </div>
            )
          }
        </Virtualizer>
        <div className="flex flex-col gap-4 empty:hidden">
          {reviewsAt(rows.length)}
          {word && <LiveLine line={word} turn={turns.at(-1)?.id} />}
          {/* What it waits for: the user, or a limit's reset. */}
          {(worker.kind === "needsYou" || worker.kind === "limit") && <p data-slot="worker-waits" className="text-sm text-quiet-foreground">{worker.word}</p>}
          {footer}
        </div>
        </KeptHold>
      </div>
    </div>
  );
}

/** The virtual list's first entry: the brief, receipt, time and fold above its rows. */
const HEAD = "head" as const;

/**
 * A review in its worker's timeline [option A]: "Review by ‹model› · Reviewing for 1m 2s" and End review while it
 * runs, then how it went; under it, on the thread's step rule, the reviewer's own rows, its findings streaming in.
 */
export function ReviewBlock({ reviewer, items, turns, partial, onEnd }: { reviewer: Worker; items: readonly Item[]; turns: readonly Turn[]; partial?: boolean; onEnd: () => Promise<unknown> | void }) {
  // Its brief is the review's ask, not its work.
  const work = useMemo(() => reviewWork(items), [items]);
  const { rows, toggle, refreshes } = useShown(work, turns);
  const live = onHand(reviewer);
  const word = useLiveLine(reviewer.kind === "working", reviewer, rows);
  const now = useSecond(live);
  const model = reviewerModel(reviewer);
  const [ending, setEnding] = useState(false);
  const end = () => {
    if (ending) return;
    setEnding(true);
    void Promise.resolve(onEnd()).finally(() => setEnding(false));
  };
  return (
    <section data-slot="worker-review" data-state={live ? "running" : reviewer.kind} aria-label={`Review by ${model}`} className="flex min-w-0 flex-col">
      <div className="flex min-h-6 min-w-0 items-center gap-2 text-sm text-row-foreground">
        <WorkerGlyph id={reviewer.id} className="size-4 shrink-0" />
        <span className={cx("min-w-0 truncate", live && "shimmer")}>Review by {model}</span>
        <span aria-hidden className="text-row-object">·</span>
        <span className="min-w-0 flex-1 truncate text-faint-foreground tabular-nums">{reviewTime(reviewer, now)}</span>
        {live && (
          <Button size="xs" variant="ghost" data-slot="worker-review-end" disabled={ending} aria-busy={ending} onClick={end} className="text-row-foreground hover:text-foreground">
            {ending ? <Spinner aria-hidden className="size-icon-xs animate-spin motion-reduce:animate-none" /> : <X />}
            End review
          </Button>
        )}
      </div>
      {(rows.length > 0 || refreshes.length > 0 || live) && (
        <div className={STEPS}>
          {/* Its rows are in its worker's thread, which goes to none of them. */}
          {refreshes.length > 0 && <RefreshesRow keep={`${reviewer.id}:refreshes`} refreshes={refreshes.map(({ row, ...rest }) => rest)} partial={partial} />}
          {rows.map((line) => <Row key={line.id} line={line} onToggle={toggle} />)}
          {word && <LiveLine line={word} turn={turns.at(-1)?.id} />}
        </div>
      )}
    </section>
  );
}
