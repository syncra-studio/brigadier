import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { ParentName } from "../components/thread/cards";
import { ask, type Row, sideSource, useDaemonStatus, useRow, useThreadId, view } from "../daemon";
import { useFamilyRows, useRowsOf } from "../daemon-hooks";
import { sideNow } from "../thread/side";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { type BackgroundProcess, useBackgroundStop, watchesOf } from "../panel/background";
import { NavFold } from "../components/nav";
import { StateDot } from "../components/state-dot";
import { RobotHead } from "../icons";
import { CardLine, Turn as TurnMark } from "../panel/card-faces";
import { openBackgroundHistory } from "../panel/open";
import { Line } from "../panel/source/rows";
import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { openTab } from "../shell/tab-store";
import type { Item, Session, Turn } from "../thread/item";
import type { Source } from "../thread/thread";
import { SessionOfThread } from "../accounts/limit";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { type ComposerRow, SessionComposer } from "../session/composer";
import { SentBubbles, useSending } from "../session/sent";
import { withAnswers } from "../session/decisions";
import { finished, onHand, reviewer, waiting, type Worker, WorkerChip, WorkersPanel } from "./chip";
import { AGENTS_LABEL, WorkerList } from "./list";
import { BatchRow, StillRunningRow, TeamStepRow } from "./sentence";
import { ComputerRow, computerStep, RowTime, WorkersStrip } from "./strip";
import { act as boardAct } from "../mockup/acts";
import { useBoardOf } from "../mockup/board";
import { BOARD_ROW, boardRow, BoardRowLines } from "../mockup/board-card";
import { asSubagent, SubagentView, useAgents } from "./subagents";
import { ReviewBlock, WorkerDetails, WorkerHeader, WorkerThread } from "./view";

/*
 * 4.2's drawn parts on Rust's rows [D3010, D3012, D3013, D3018]: a worker's row carries `worker`, which Rust folds
 * (its state word, times, receipt); this only maps it and wires Stop to Rust's `workers <id> stop`.
 */

;
import { isActiveBackground, type WorkerRow } from "../../../shared/rows";
import { asWorker, familyOf, reviewersOf, teamNamed, UNKNOWN_WORKER, workersOf, workerThread } from "../../../shared/workers";
import { PARENT } from "../../../shared/cards";

/** A session's own workers, oldest first; a worker of theirs is in its own parent's [G]. */
export function useWorkers(parent: string): Worker[] {
  const family = useFamilyRows(parent);
  return useMemo(() => workersOf(family, parent), [family, parent]);
}

/** The workers under a session, theirs too, oldest first, each with its row. */
export function useFamily(id: string): { worker: Worker; row: Row }[] {
  const family = useFamilyRows(id);
  return useMemo(() => familyOf(family, id).map((row) => ({ worker: asWorker(row), row })), [family, id]);
}

/** Workers named by id, a gone one as "a worker" that ended: how it went is gone with it. */
function useNamed(ids: readonly string[]): Worker[] {
  return useRowsOf(ids).map((row, at) => {
    const id = ids[at]!;
    return row?.worker ? asWorker(row as Row & { worker: WorkerRow }) : { id, name: UNKNOWN_WORKER, kind: "stopped", word: "Ended", startedAt: 0 };
  });
}

/** The user's End, Pause and Resume: Rust does each and logs "You ended …", "Paused …" or "Resumed …" in the parent [D3011, D3041]. */
const act = (parent: string) => (how: "stop" | "pause" | "resume" | "land" | "retry" | "reset", ids: readonly string[]) => run(["workers", parent, how, ...ids]);

/** The user's Stop them: as End, its failure a toast. */
const stop = (parent: string, ids: readonly string[]) =>
  act(parent)("stop", ids).then(() => true).catch((cause) => {
    showToast(`Couldn't stop ${ids.length === 1 ? "the worker" : "the workers"}: ${errorText(cause)}`, { tone: "error" });
    return false;
  });

/** The Agents tab on a worker of the session, or on a subagent of its agent CLI [D80]. */
type TeamKind = "workers" | "subagents";

/**
 * Opens a worker in its Workers tab: its chip in a message, or a message just sent to it [D81]. However deep, that's
 * its family's first session's, the tab on screen, since a worker's own view sits in it.
 */
export const openWorker = (owner: string, worker: string) => openTab(view.rows?.find((each) => each.id === worker)?.worker?.root ?? owner, "workers", worker);

/** A worker named anywhere opens it in its parent's Workers tab, `tab`'s; null opens the list [D81]. */
export function Opens({ owner, tab = "workers", open: first, children }: { owner: string; tab?: TeamKind; open?: (worker: string | null) => unknown; children: ReactNode }) {
  const open = (worker: string | null) => first?.(worker) || openTab(owner, tab, worker ?? undefined);
  return <WorkersPanel.Provider value={{ open }}>{children}</WorkersPanel.Provider>;
}

/**
 * A worker @-mentioned, in the composer, a sent message or an answer: its pill, as the old app's Mentions'
 * TaskByNumber.
 */
export function MentionedWorker({ id, onOpen }: { id: string; onOpen?: (kind: "worker", id: string) => void }) {
  const row = useRow(id);
  return (
    <WorkersPanel.Provider value={{ open: () => onOpen?.("worker", id) }}>
      <WorkerChip worker={row?.worker ? asWorker(row as Row & { worker: WorkerRow }) : null} />
    </WorkersPanel.Provider>
  );
}

/** The parent's thread rows Rust builds from its notes and results [D3009, D3010]. */
type TeamItem = Extract<Item, { kind: "team" | "team_step" | "team_still" }>;

export function TeamRow({ item }: { item: TeamItem }) {
  const owner = useThreadId() ?? "";
  const workers = useNamed(item.workers);
  const row =
    item.kind === "team" ? (
      // A batch's start, and how each run ended in its own place: "X finished · Merged into main" [D103, D175, D328].
      <BatchRow keep={item.id} workers={teamNamed(item, workers)} endRows={item.word === "started"} />
    ) : item.kind === "team_step" ? (
      <TeamStepRow
        keep={item.id}
        step={
          item.type === "stopped"
            ? { type: "stopped", byUser: item.byUser, rewound: item.rewound, workers }
            : item.type === "messaged"
              ? { type: "messaged", byUser: item.byUser, worker: workers[0]!, text: item.text }
              : { type: item.type, workers }
        }
      />
    ) : (
      <StillRows owner={owner} workers={workers} />
    );
  return <Opens owner={owner}>{row}</Opens>;
}

/** "2 workers still running · Stop them", while any of them still runs. */
function StillRows({ owner, workers }: { owner: string; workers: Worker[] }) {
  const [pending, setPending] = useState<readonly string[]>([]);
  const live = workers.filter((worker) => !finished(worker));
  const stopping = live.some((worker) => pending.includes(worker.id));
  if (pending.length > 0 && !stopping) setPending([]);
  if (live.length === 0) return null;
  return (
    <StillRunningRow
      workers={live}
      stopping={stopping}
      onStop={() => {
        if (stopping) return;
        const ids = live.map((worker) => worker.id);
        setPending(ids);
        void stop(owner, ids).then((ok) => { if (!ok) setPending([]); });
      }}
    />
  );
}

/**
 * The strip over the composer: while the session uses the computer its row [4.23], then its workers and active
 * reviewers still on hand [D3010], its running subagents, and active background commands, processes, or watches
 * from the session and its active workers; a Mockups board's one row stands for its own workers.
 */
export function SessionWorkersStrip({ id }: { id: string }) {
  const chat = useRow(id);
  const family = useFamily(id);
  const use = (of: string) => (of === id ? chat : family.find((each) => each.row.id === of)?.row)?.computerUse;
  const board = useBoardOf(id, (each) => each);
  const boardWorker = useMemo(() => boardRow(board), [board]);
  const onBoard = (worker: string | undefined) => Boolean(worker && boardWorker && board?.agents.some((agent) => agent.id === worker));
  // Active reviewers stay in the strip so a running review isn't invisible while spinning the session.
  const workers = useWorkers(id)
    .filter((worker) => (!reviewer(worker) || onHand(worker)) && !onBoard(worker.id) && !onBoard(worker.reviews))
    .map((worker) => {
      const at = use(worker.id);
      return at ? { ...worker, now: at.state === "queued" ? computerStep(at) : `${at.app}: ${computerStep(at)}` } : worker;
    });
  const mine = use(id);
  // Its Stop is named by the session it stops, a worker's by its own title.
  const allBackground: BackgroundProcess[] = [
    ...[...(chat?.background ?? []).filter(isActiveBackground), ...watchesOf(chat)].map((job) => ({ ...job, session: id, owner: null })),
    ...family
      .filter(({ worker }) => onHand(worker))
      .flatMap(({ worker, row }) => [...(row.background ?? []).filter(isActiveBackground), ...watchesOf(row)].map((job) => ({ ...job, session: row.id, owner: worker }))),
  ];
  const { jobs: background, stop: stopBackground } = useBackgroundStop(allBackground);
  const agents = useAgents(id);
  const subagents = useMemo(
    () => agents.filter((agent) => agent.progress === "pending" || agent.progress === "running").map(asSubagent).toSorted((a, b) => a.startedAt - b.startedAt),
    [agents],
  );
  const acts = act(id);
  // The Mockups board is one row, on the Chat tab and in the minichat alike.
  return (
    <Opens owner={id}>
      <WorkersStrip
        workers={boardWorker ? [boardWorker, ...workers] : workers}
        boardLines={<BoardRowLines session={id} />}
        act={async (how, ids) => {
          if (ids.includes(BOARD_ROW) && how === "stop" && (boardWorker?.kind === "working" || boardWorker?.kind === "limit")) boardAct(id, { verb: "stop" });
          const rest = ids.filter((each) => each !== BOARD_ROW);
          return rest.length ? acts(how, rest) : undefined;
        }}
        subagents={subagents}
        openSubagent={(agent) => openTab(id, "subagents", agent)}
        background={background}
        onStopBackground={stopBackground}
        onOpenBackground={() => openBackgroundHistory(chat?.worker?.root ?? id)}
        computer={mine && <ComputerRow id={id} chat={chat?.title || "Untitled"} use={mine} />}
      />
    </Opens>
  );
}

/**
 * The Agents tab [D80–D83]: a rail of the session's workers and its CLI's own subagents, newest first, beside the one
 * its target names, else the newest at work, else the newest done. Closing it stops nothing.
 */
export function TeamTab({ owner, kind, target }: { owner: string; kind: TeamKind; target?: string }) {
  const { daemon } = useDaemonStatus();
  const teamCtx = useMemo(() => ({ id: owner, offline: daemon === null }), [owner, daemon]);
  const ownerBackend = useRow(owner)?.backend;
  const workers = useWorkers(owner).filter((worker) => !reviewer(worker));
  const family = useFamily(owner);
  const agents = useAgents(owner);
  const subagents = useMemo(() => agents.map(asSubagent), [agents]);
  const ids = useMemo(() => new Set(subagents.map((agent) => agent.id)), [subagents]);
  const all = useMemo(() => [...workers, ...subagents].toSorted((a, b) => b.startedAt - a.startedAt), [workers, subagents]);
  // Its rail is its own workers; a chip opens any worker under it, theirs too [D81].
  const named = target === undefined ? undefined : kind === "subagents" ? (ids.has(target) ? target : undefined) : family.some((each) => each.worker.id === target) ? target : undefined;
  const shown = named ?? (all.find((each) => !finished(each)) ?? all[0])?.id;
  const worker = shown === undefined || ids.has(shown) ? undefined : family.find((each) => each.worker.id === shown)?.worker;
  const agent = shown === undefined ? undefined : agents.find((each) => each.id === shown);
  const open = (id: string | null) => openTab(owner, id !== null && ids.has(id) ? "subagents" : "workers", id ?? undefined);
  if (all.length === 0 && !worker && !agent) return <p className="m-auto text-sm text-faint-foreground">No {AGENTS_LABEL.toLowerCase()} yet</p>;
  return (
    <WorkersPanel.Provider value={{ open }}>
      <div className="flex min-h-0 min-w-0 flex-1">
        <WorkerList workers={all} subagents={ids} selected={shown} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {worker ? (
            <WorkerView key={worker.id} worker={worker} owner={owner} />
          ) : (
            agent && (
              <SessionOfThread value={teamCtx}>
                <SubagentView key={agent.id} item={agent} backend={ownerBackend} />
              </SessionOfThread>
            )
          )}
        </div>
      </div>
    </WorkersPanel.Provider>
  );
}

const NO_ITEMS: Item[] = [];
const NO_TURNS: Turn[] = [];

/**
 * Session `id`'s thread as a source: followed live beside the open thread while `follow` (one such at a time), else
 * Rust's snapshot read for each `at`, and while `at` again as its row changes, at most every 1.5s; its kept rows
 * meanwhile. One followed while another holds the side (a second review, a note's chat) reads so too.
 */
function useLive(id: string, follow: boolean, at?: unknown): Source {
  const read = useMemo(() => {
    let session: Session | null = null;
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
      get: () => session ?? sideSource(id, false).get(),
      set(next: Session) {
        session = next;
        for (const listener of listeners) listener();
      },
    } satisfies Source & { set(next: Session): void };
  }, [id]);
  const tick = useRow(at ? id : undefined)?.updated;
  const last = useRef({ at: 0, asked: 0 });
  useEffect(() => {
    const timer = setTimeout(() => {
      if (follow && sideNow() === id) return;
      const asked = ++last.current.asked;
      last.current.at = performance.now();
      ask({ op: "peek", session: id }, (reply) => asked === last.current.asked && reply.ok && read.set(reply.session));
    }, Math.max(0, last.current.at + 1500 - performance.now()));
    return () => clearTimeout(timer);
  }, [id, follow, at, tick, read]);
  return useMemo(() => {
    if (!follow) return read;
    const followed = sideSource(id);
    // While another holds the side, the rows read here are the newer.
    return { ...followed, subscribe: (listener) => ((off, offRead) => () => (off(), offRead()))(followed.subscribe(listener), read.subscribe(listener)), get: () => (sideNow() === id ? followed.get() : read.get()) } satisfies Source;
  }, [id, follow, read]);
}

/**
 * A worker opened: its header, and its thread or its details, streamed as it goes, a review's instead while one runs
 * [D3013]; under its thread the lead's own composer, to message it directly [D293]. Its asks in a turn the user
 * started, and its hold, are answered there [D305, D130].
 */
function WorkerView({ worker, owner }: { worker: Worker; owner: string }) {
  const { daemon } = useDaemonStatus();
  const row = useRow(worker.id) as ComposerRow | undefined;
  // Its asks name the session that answers them [D131].
  const parent = useRow(row?.worker?.parent ?? owner)?.title || PARENT;
  const reviewers = useReviewers(worker.id);
  // One thread streams beside the open one: its newest review's while one runs, which is what it waits on.
  const reviewing = reviewers.findLast(onHand)?.id;
  const source = useLive(worker.id, reviewing === undefined, onHand(worker));
  const [details, setDetails] = useState(false);
  // Its asks answered here show answered at once, till its next peek has them [D305].
  const answered = useMemo(() => withAnswers(source), [source]);
  const shown = useSyncExternalStore(answered.subscribe, answered.get);
  const items = shown?.items ?? NO_ITEMS;
  const by = reviewers.map((reviewer) => reviewer.id).join(" ");
  // Its first message is the brief, which the view shows above; a review's findings are in its block, not again as the message they reached it in.
  const rest = useMemo(() => workerThread(items, new Set(by.split(" "))).rest, [items, by]);
  const reviews = reviewers.map((reviewer) => ({ id: reviewer.id, at: reviewer.startedAt, live: onHand(reviewer), node: <TimelineReview reviewer={reviewer} owner={owner} follow={reviewer.id === reviewing} /> }));
  // A message on its way shows under its thread until Rust's has it, Try again if refused [D108].
  const sending = useSending(worker.id);
  const arriving = useArriving(worker.id, answered);
  const workerCtx = useMemo(() => ({ id: worker.id, offline: daemon === null }), [worker.id, daemon]);
  return (
    <section aria-label={`Worker: ${worker.name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkerHeader
        worker={worker}
        details={details}
        onBack={details ? () => setDetails(false) : undefined}
        onToggleDetails={() => setDetails(!details)}
      />
      <SessionOfThread value={workerCtx}>
        <ParentName value={parent}>
          {details ? (
            <WorkerDetails worker={worker} />
          ) : (
            // Its own folder, where its images are kept [D289].
            <WorkerThread worker={worker} items={rest} turns={shown?.turns ?? NO_TURNS} setup={shown?.setup} reviews={reviews} footer={(sending || arriving.length > 0) && <><SentBubbles id={worker.id} source={answered} hover /><ArrivingBubbles list={arriving} /></>} />
          )}
        </ParentName>
        {!details && <SessionComposer id={worker.id} row={row} offline={daemon === null} source={answered} placeholder={`Message ${worker.name}`} worker isolated />}
      </SessionOfThread>
    </section>
  );
}

/** Worker `id`'s reviews, oldest first: Rust's `reviews` on each reviewer's row names whose it is [D48]. */
function useReviewers(id: string): Worker[] {
  const family = useFamilyRows(id);
  return useMemo(() => reviewersOf(family, id).map((row) => asWorker(row)), [family, id]);
}

/** One review in its worker's timeline: the reviewer's own thread, streamed while `follow`, else read as it starts and ends; End review stops it. */
function TimelineReview({ reviewer, owner, follow }: { reviewer: Worker; owner: string; follow: boolean }) {
  const source = useLive(reviewer.id, follow, onHand(reviewer));
  const session = useSyncExternalStore(source.subscribe, source.get);
  return <ReviewBlock reviewer={reviewer} items={session?.items ?? NO_ITEMS} turns={session?.turns ?? NO_TURNS} onEnd={() => void stop(owner, [reviewer.id])} />;
}

/**
 * The card's line for a session's workers and its CLI's own subagents [D142 D150]: "2 need you · 4 working", and "46
 * finished" when none needs the user. Each has a row, a subagent's glyph outlined, opening it in the Agents tab; no
 * controls here, they're in the composer strip and the thread.
 */
export function AgentsCard({ owner }: { owner: string }) {
  const workers = useWorkers(owner).filter((worker) => !reviewer(worker));
  const agents = useAgents(owner);
  const subagents = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  // Who needs the user first, then the others held, at work, paused; the finished last, each kind newest first.
  const all = useMemo(() => [...workers, ...agents.map(asSubagent)].toSorted((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt), [workers, agents]);
  const [doneOpen, setDoneOpen] = useState(false);
  if (all.length === 0) return null;
  const done = all.filter((worker) => !onHand(worker));
  const of = (at: number) => all.filter((worker) => rank(worker) === at).length;
  const needs = of(0);
  const row = (worker: Worker) => {
    const ended = !onHand(worker);
    return (
      <Line
        key={worker.id}
        icon={<WorkerGlyph id={worker.id} outline={subagents.has(worker.id)} className={ended ? "opacity-60" : undefined} />}
        title={worker.now ?? worker.note ?? worker.brief?.split("\n")[0]}
        end={
          rank(worker) === 0 ? (
            <>
              <StateDot tone="needs" />
              <span className="text-foreground">{worker.word}</span>
            </>
          ) : rank(worker) === 2 ? (
            <RowTime worker={worker} />
          ) : (
            worker.word
          )
        }
        onClick={() => openTab(owner, subagents.has(worker.id) ? "subagents" : "workers", worker.id)}
      >
        {worker.name}
      </Line>
    );
  };
  return (
    <CardLine
      id="agents"
      icon={<RobotHead />}
      label={AGENTS_LABEL}
      sum={
        <>
          {needs > 0 && <StateDot tone="needs" />}
          {[needs && `${needs} need${needs === 1 ? "s" : ""} you`, of(1) && `${of(1)} waiting`, of(2) && `${of(2)} working`, of(3) && `${of(3)} paused`, !needs && done.length && `${done.length} finished`].filter(Boolean).slice(0, 2).join(" · ")}
        </>
      }
      items={all}
      row={row}
      named={(worker) => worker.name}
      hug
      // Looked for by name, a finished agent shows like any other; else they wait behind one line.
      whole={(found, searching) =>
        searching ? (
          found.map(row)
        ) : (
          <>
            {all.filter(onHand).map(row)}
            {done.length > 0 && (
              <div>
                <button type="button" aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)} className="group/row flex h-7 w-full cursor-pointer items-center gap-1 rounded-row px-2 text-start text-label text-muted-foreground hover:bg-fill focus-visible:focus-ring">
                  Finished <span className="tabular-nums">{done.length}</span>
                  <TurnMark open={doneOpen} />
                </button>
                <NavFold open={doneOpen}>{done.map(row)}</NavFold>
              </div>
            )}
          </>
        )
      }
    />
  );
}

/** Where an agent stands in the card: needs the user, held by something else, at work, paused, finished. */
const rank = (worker: Worker) => (worker.kind === "needsYou" ? 0 : waiting(worker) ? 1 : worker.kind === "paused" ? 3 : finished(worker) ? 4 : 2);
