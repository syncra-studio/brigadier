import { type ReactNode, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { doingWords, VERBS } from "../components/thread/tool";
import { ParentName } from "../components/thread/cards";
import { ask, type Row, useDaemonStatus, useRow, useRows, useThread, view } from "../daemon";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { type BackgroundProcess, useBackgroundStop, watchesOf } from "../panel/background";
import { CardSection } from "../panel/card";
import { openBackgroundHistory } from "../panel/open";
import { Line } from "../panel/source/rows";
import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { maskEmails } from "../../../shared/accounts";
import { openTab } from "../shell/tab-store";
import type { Item, Session, Turn } from "../thread/item";
import type { Source } from "../thread/thread";
import { SessionOfThread } from "../accounts/limit";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { type ComposerRow, SessionComposer } from "../session/composer";
import { SentBubbles, useSending } from "../session/sent";
import { withAnswers } from "../session/decisions";
import { finished, onHand, reviewer, type Worker, WorkerChip, WorkersPanel } from "./chip";
import { AGENTS_LABEL, WorkerList } from "./list";
import { BatchRow, StillRunningRow, TeamStepRow } from "./sentence";
import { ComputerRow, computerStep, WorkersStrip } from "./strip";
import { asSubagent, SubagentView, useAgents } from "./subagents";
import { ReviewBlock, WorkerDetails, WorkerHeader, WorkerThread } from "./view";

/*
 * 4.2's drawn parts on Rust's rows [D3010, D3012, D3013, D3018]: a worker's row carries `worker`, which Rust folds
 * (its state word, times, receipt); this only maps it and wires Stop to Rust's `workers <id> stop`.
 */

;
import { isActiveBackground, type WorkerRow } from "../../../shared/rows";
import { teamNamed, UNKNOWN_WORKER } from "../../../shared/workers";
import { PARENT } from "../../../shared/cards";

/**
 * The old strip's words for a call: a command reads by what the agent said it does, as its thread row [D214]; one
 * with no description and shell bits, "Running a command" (its D195).
 */
const nowOf = ({ step, name, input, description }: NonNullable<WorkerRow["now"]>) =>
  step === "run" && description
    ? `${VERBS.run[0]}: ${description}`
    : step === "run" && /[;&|<>`$(]/.test(input)
      ? "Running a command"
      : doingWords(step, name, input);

const asWorker = (row: Row & { worker: WorkerRow }): Worker => ({
  id: row.id,
  name: row.title,
  kind: row.worker.kind,
  state: row.state,
  word: row.worker.word,
  startedAt: row.worker.started,
  // When it last said anything: its last turn's end, else its row's last change (a paused one).
  lastAt: row.worker.ended ?? row.updated,
  heardAt: row.updated,
  backend: row.backend,
  model: row.worker.model,
  brief: row.worker.brief,
  receipt: row.worker.receipt ? maskEmails(row.worker.receipt) : row.worker.receipt,
  review: row.worker.review ?? undefined,
  reviewing: row.worker.reviewing ?? undefined,
  reviews: row.worker.reviews ?? undefined,
  asked: row.worker.asked ?? undefined,
  why: row.worker.why ?? undefined,
  added: row.worker.added ?? undefined,
  removed: row.worker.removed ?? undefined,
  repos: row.worker.repos,
  note: row.worker.note ?? undefined,
  // While its review runs, that is what it does [D60].
  now: row.worker.reviewing ? (row.worker.review ?? undefined) : row.worker.now ? nowOf(row.worker.now) : undefined,
});

/** A session's own workers, oldest first; a worker of theirs is in its own parent's [G]. */
export function useWorkers(parent: string): Worker[] {
  const rows = useRows() ?? [];
  return rows.filter((row): row is Row & { worker: WorkerRow } => row.worker?.parent === parent).map(asWorker).toSorted((a, b) => a.startedAt - b.startedAt);
}

/** The workers under a session, theirs too, oldest first, each with its row. */
export function useFamily(id: string): { worker: Worker; row: Row }[] {
  const rows = useRows() ?? [];
  const workers = rows.filter((row): row is Row & { worker: WorkerRow } => Boolean(row.worker));
  const under = new Set([id]);
  // A Set's own loop reaches the ones added as it goes: each worker's own workers in turn.
  for (const parent of under) for (const row of workers) if (row.worker.parent === parent) under.add(row.id);
  under.delete(id);
  return workers.filter((row) => under.has(row.id)).map((row) => ({ worker: asWorker(row), row })).toSorted((a, b) => a.worker.startedAt - b.worker.startedAt);
}

/** Workers named by id, a gone one as "a worker" that ended: how it went is gone with it. */
function useNamed(ids: readonly string[]): Worker[] {
  const rows = useRows() ?? [];
  return ids.map((id) => {
    const row = rows.find((each) => each.id === id);
    return row?.worker ? asWorker(row as Row & { worker: WorkerRow }) : { id, name: UNKNOWN_WORKER, kind: "stopped", word: "Ended", startedAt: 0 };
  });
}

/** The user's End, Pause and Resume: Rust does each and logs "You ended …", "Paused …" or "Resumed …" in the parent [D3011, D3041]. */
const act = (parent: string) => (how: "stop" | "pause" | "resume", ids: readonly string[]) => run(["workers", parent, how, ...ids]);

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
export function Opens({ owner, tab = "workers", children }: { owner: string; tab?: TeamKind; children: ReactNode }) {
  const open = (worker: string | null) => openTab(owner, tab, worker ?? undefined);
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
  const owner = useThread()?.id ?? "";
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
 * from the session and its active workers; a mockup's is its own strip.
 */
export function SessionWorkersStrip({ id }: { id: string }) {
  const rows = useRows() ?? [];
  const use = (of: string) => rows.find((row) => row.id === of)?.computerUse;
  // Active reviewers stay in the strip so a running review isn't invisible while spinning the session.
  const workers = useWorkers(id)
    .filter((worker) => !reviewer(worker) || onHand(worker))
    .map((worker) => {
      const at = use(worker.id);
      return at ? { ...worker, now: at.state === "queued" ? computerStep(at) : `${at.app}: ${computerStep(at)}` } : worker;
    });
  const mine = use(id);
  // Its Stop is named by the session it stops, a worker's by its own title.
  const chat = rows.find((each) => each.id === id);
  const family = useFamily(id);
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
  return (
    <Opens owner={id}>
      <WorkersStrip
        workers={workers}
        act={act(id)}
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
 * A worker opened: its header, and its thread or its details, Rust's snapshot of it, asked again as its row changes
 * [D3013]; under its thread the lead's own composer, to message it directly [D293]. Its asks in a turn the user
 * started, and its hold, are answered there [D305, D130].
 */
function WorkerView({ worker, owner }: { worker: Worker; owner: string }) {
  const { daemon } = useDaemonStatus();
  const row = useRow(worker.id) as ComposerRow | undefined;
  const updated = row?.updated;
  // Its asks name the session that answers them [D131].
  const parent = useRow(row?.worker?.parent ?? owner)?.title || PARENT;
  const source = useMemo(() => {
    let session: Session | null = null;
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
      get: () => session,
      set(next: Session) {
        session = next;
        for (const listener of listeners) listener();
      },
    } satisfies Source & { set(next: Session): void };
  }, [worker.id]);
  const [details, setDetails] = useState(false);
  useEffect(() => {
    let live = true;
    ask({ op: "peek", session: worker.id }, (reply) => live && reply.ok && source.set(reply.session));
    return () => {
      live = false;
    };
  }, [worker.id, updated, source]);
  // Its asks answered here show answered at once, till its next peek has them [D305].
  const answered = useMemo(() => withAnswers(source), [source]);
  const shown = useSyncExternalStore(answered.subscribe, answered.get);
  const items = shown?.items ?? NO_ITEMS;
  // Its first message is the brief, which the view shows above.
  const brief = items.find((item) => item.kind === "message" && item.role === "user");
  const reviewers = useReviewers(worker.id);
  const by = reviewers.map((reviewer) => reviewer.id).join(" ");
  // A review's findings are in its block, not again as the message they reached it in.
  const rest = useMemo(() => {
    const from = new Set(by.split(" "));
    return items.filter((item) => item !== brief && !(item.kind === "message" && item.from && from.has(item.from)));
  }, [items, brief, by]);
  const reviews = reviewers.map((reviewer) => ({ id: reviewer.id, at: reviewer.startedAt, live: onHand(reviewer), node: <TimelineReview reviewer={reviewer} owner={owner} /> }));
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
        {!details && <SessionComposer id={worker.id} row={row} offline={daemon === null} source={answered} placeholder={`Message ${worker.name}`} worker />}
      </SessionOfThread>
    </section>
  );
}

/** Worker `id`'s reviews, oldest first: Rust's `reviews` on each reviewer's row names whose it is [D48]. */
function useReviewers(id: string): Worker[] {
  const rows = useRows() ?? [];
  return rows.filter((row): row is Row & { worker: WorkerRow } => row.worker?.reviews === id).map(asWorker).toSorted((a, b) => a.startedAt - b.startedAt);
}

/** One review in its worker's timeline: the reviewer's own thread, asked again as its row changes; End review stops it. */
function TimelineReview({ reviewer, owner }: { reviewer: Worker; owner: string }) {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    let live = true;
    ask({ op: "peek", session: reviewer.id }, (reply) => live && reply.ok && setSession(reply.session));
    return () => {
      live = false;
    };
  }, [reviewer.id, reviewer.heardAt]);
  return <ReviewBlock reviewer={reviewer} items={session?.items ?? NO_ITEMS} turns={session?.turns ?? NO_TURNS} onEnd={() => void stop(owner, [reviewer.id])} />;
}

/**
 * The card's one row for a session's workers and its CLI's own subagents [D142 D150]: up to 4 glyphs (a subagent's
 * outlined), those at work first, and "2 working", with "1 finished" at its end when some finished; else "2 finished"
 * [D176]. It opens the Agents tab on the one it picks; no controls here, they're in the composer strip and the thread.
 */
export function AgentsCard({ owner }: { owner: string }) {
  const workers = useWorkers(owner).filter((worker) => !reviewer(worker));
  const agents = useAgents(owner);
  const subagents = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  const all = useMemo(() => [...workers, ...agents.map(asSubagent)], [workers, agents]);
  if (all.length === 0) return null;
  return (
    <Opens owner={owner}>
      <CardSection title={AGENTS_LABEL} fold="workers">
        <TeamLine workers={all} subagents={subagents} />
      </CardSection>
    </Opens>
  );
}

function TeamLine({ workers, subagents }: { workers: readonly Worker[]; subagents: ReadonlySet<string> }) {
  const { open } = useContext(WorkersPanel);
  const active = workers.filter(onHand);
  const done = workers.length - active.length;
  const glyphs = (active.length > 0 ? active : workers).slice(0, 4);
  return (
    <Line
      onClick={() => open(null)}
      icon={<span className="flex items-center gap-1">{glyphs.map((worker) => <WorkerGlyph key={worker.id} id={worker.id} outline={subagents.has(worker.id)} className="size-4" />)}</span>}
      end={active.length > 0 && done > 0 && `${done} finished`}
      className={active.length === 0 ? "text-muted-foreground" : undefined}
    >
      {active.length > 0 ? `${active.length} working` : `${done} finished`}
    </Line>
  );
}
