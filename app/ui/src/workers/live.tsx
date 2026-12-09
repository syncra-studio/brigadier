import { type ReactNode, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { doingWords, VERBS } from "../components/thread/tool";
import { ParentName } from "../components/thread/cards";
import { ask, type Row, useDaemon, useThread, view } from "../daemon";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { CardSection } from "../panel/card";
import { Line } from "../panel/source/rows";
import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { maskEmails } from "../../../shared/accounts";
import { openTab } from "../shell/tab-store";
import type { Item, Session, StepKind, Turn } from "../thread/item";
import type { Source } from "../thread/thread";
import { SessionOfThread } from "../accounts/limit";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { type ComposerRow, SessionComposer } from "../session/composer";
import { SentBubbles, useSending } from "../session/sent";
import { withAnswers } from "../session/decisions";
import { finished, onHand, reviewer, type Worker, WorkerChip, type WorkerStateKind, WorkersPanel } from "./chip";
import { WORKERS_LABEL, WorkerList } from "./list";
import { BatchRow, StillRunningRow, TeamStepRow } from "./sentence";
import { type Act, ComputerRow, computerStep, StripRow, WorkersStrip } from "./strip";
import { RailItem } from "../components/composer/rail";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ImageSquare } from "../icons";
import { asSubagent, SUBAGENTS_LABEL, SubagentView, useAgents } from "./subagents";
import { WorkerDetails, WorkerHeader, WorkerThread } from "./view";

/*
 * 4.2's drawn parts on Rust's rows [D3010, D3012, D3013, D3018]: a worker's row carries `worker`, which Rust folds
 * (its state word, times, receipt); this only maps it and wires Stop to Rust's `workers <id> stop`.
 */

export type { WorkerRow } from "../../../shared/rows";
import type { WorkerRow } from "../../../shared/rows";
import { teamNamed, UNKNOWN_WORKER } from "../../../shared/workers";
import { PARENT } from "../../../shared/cards";
import { busy, type Mockup, statusOf } from "../../../shared/mockup";
import { useMockups } from "../mockup/store";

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

/** `mockup`: a mockup worker's record, pushed with the open thread; its words are the tab's, Rust's row's till it's in. */
const asWorker = (row: Row & { worker: WorkerRow }, mockup?: Mockup): Worker => ({
  id: row.id,
  name: row.title,
  kind: row.worker.kind,
  state: row.state,
  // A mockup's words are its record's, but while its worker waits on the user's answer, as an approval, it says so.
  word: (mockup && row.state !== "waiting_answer" && row.state !== "sign_in" && statusOf(mockup)) || row.worker.word,
  startedAt: row.worker.started,
  // When it last said anything: its last turn's end, else its row's last change (a paused one).
  lastAt: row.worker.ended ?? row.updated,
  heardAt: row.updated,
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
  const rows = useDaemon().rows ?? [];
  const mockups = useMockups();
  return rows.filter((row): row is Row & { worker: WorkerRow } => row.worker?.parent === parent).map((row) => asWorker(row, mockups.get(row.id))).toSorted((a, b) => a.startedAt - b.startedAt);
}

/** The workers under a session, theirs too, oldest first, each with its row. */
export function useFamily(id: string): { worker: Worker; row: Row }[] {
  const rows = useDaemon().rows ?? [];
  const workers = rows.filter((row): row is Row & { worker: WorkerRow } => Boolean(row.worker));
  const under = new Set([id]);
  // A Set's own loop reaches the ones added as it goes: each worker's own workers in turn.
  for (const parent of under) for (const row of workers) if (row.worker.parent === parent) under.add(row.id);
  under.delete(id);
  const mockups = useMockups();
  return workers.filter((row) => under.has(row.id)).map((row) => ({ worker: asWorker(row, mockups.get(row.id)), row })).toSorted((a, b) => a.worker.startedAt - b.worker.startedAt);
}

/** Workers named by id, a gone one as "a worker" that ended: how it went is gone with it. */
function useNamed(ids: readonly string[]): Worker[] {
  const rows = useDaemon().rows ?? [];
  const mockups = useMockups();
  return ids.map((id) => {
    const row = rows.find((each) => each.id === id);
    return row?.worker ? asWorker(row as Row & { worker: WorkerRow }, mockups.get(id)) : { id, name: UNKNOWN_WORKER, kind: "stopped", word: "Ended", startedAt: 0 };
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

/** The Workers tab, the session's own workers, or the Subagents tab, its agent CLI's own [D80]. */
export type TeamKind = "workers" | "subagents";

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
  const row = (useDaemon().rows ?? []).find((each) => each.id === id);
  const mockup = useMockups().get(id);
  return (
    <WorkersPanel.Provider value={{ open: () => onOpen?.("worker", id) }}>
      <WorkerChip worker={row?.worker ? asWorker(row as Row & { worker: WorkerRow }, mockup) : null} />
    </WorkersPanel.Provider>
  );
}

/** The parent's thread rows Rust builds from its notes and results [D3009, D3010]. */
export type TeamItem = Extract<Item, { kind: "team" | "team_step" | "team_still" }>;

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
 * The strip over the composer: while the session uses the computer its row [4.23], then its workers still at work or
 * waiting [D3010], a worker at the computer saying its step there, then its subagents while they run; a mockup's is
 * its own strip.
 */
export function SessionWorkersStrip({ id }: { id: string }) {
  const mockups = useMockups();
  const rows = useDaemon().rows ?? [];
  const use = (of: string) => rows.find((row) => row.id === of)?.computerUse;
  const workers = useWorkers(id)
    .filter((worker) => !ofMockup(mockups, worker.id) && !reviewer(worker))
    .map((worker) => {
      const at = use(worker.id);
      return at ? { ...worker, now: at.state === "queued" ? computerStep(at) : `${at.app}: ${computerStep(at)}` } : worker;
    });
  const mine = use(id);
  // Its Stop is named by the session it stops, a worker's by its own title.
  const chat = rows.find((each) => each.id === id);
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
        computer={mine && <ComputerRow id={id} chat={chat?.title || "Untitled"} use={mine} />}
      />
    </Opens>
  );
}

/** A mockup still drawing, waiting on the user, or being built; or its worker still on hand, its review not done. */
const alive = (mockup: Mockup, worker: Worker) => busy(mockup) || mockup.status.kind === "ready" || mockup.status.kind === "waitingNotes" || onHand(worker);

/**
 * Each live mockup this session shows, its worker's strip row above the workers' strip [mockup-rebuild D44, D46]:
 * "▣ Mockup · ‹title› · ‹the tab's words›", Open for its tab, Pause, and ✕, which asks first as End mockup does.
 */
export function SessionMockupStrip({ id }: { id: string }) {
  const rows = useDaemon().rows ?? [];
  const [ending, setEnding] = useState<{ go: () => void; cancel: () => void } | null>(null);
  const live = [...useMockups().values()].flatMap((mockup) => {
    const row = rows.find((each) => each.id === mockup.worker);
    if (!row?.worker || !(mockup.lead === id || mockup.sessions.some((s) => s.id === id))) return [];
    // Its words are the tab's always, never its worker's call at work.
    const worker = { ...asWorker(row as Row & { worker: WorkerRow }, mockup), name: `Mockup · ${mockup.title}`, now: undefined };
    return alive(mockup, worker) ? [{ mockup, worker }] : [];
  });
  // ✕ is End mockup: asked first, the strip's End waiting on the answer.
  const asking = (lead: string): Act => (how, ids) =>
    how !== "stop"
      ? act(lead)(how, ids)
      : new Promise((resolve, reject) => {
          let went = false;
          setEnding({ go: () => ((went = true), void run(["mockup", ids[0]!, "end"]).then(resolve, reject)), cancel: () => !went && resolve(null) });
        });
  if (live.length === 0) return null;
  return (
    <RailItem label="Mockups">
      <ul data-slot="mockup-strip" className="flex flex-col px-1 py-1">
        {live.map(({ mockup, worker }) => (
          <StripRow key={mockup.id} worker={worker} lone busy={busy(mockup)} act={asking(mockup.lead)} icon={<ImageSquare className="size-4 shrink-0" />} onOpen={() => openTab(id, "mockup", worker.id)} />
        ))}
      </ul>
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => !open && (ending?.cancel(), setEnding(null))}
        title="End this mockup?"
        description="Its worker stops drawing. What it drew stays in its tab."
        confirm="End mockup"
        destructive
        onConfirm={() => (ending?.go(), setEnding(null))}
      />
    </RailItem>
  );
}

/**
 * The Workers or Subagents tab [D80–D83]: their list, newest first, or the one its target
 * names, view only; ← goes back to the list in the same tab. Closing it stops nothing.
 */
export function TeamTab({ owner, kind, target }: { owner: string; kind: TeamKind; target?: string }) {
  const workers = useWorkers(owner).filter((worker) => !reviewer(worker));
  const family = useFamily(owner);
  const agents = useAgents(owner);
  // Its list is its own workers; a chip opens any worker under it, theirs too [D81].
  const worker = kind === "workers" ? family.find((each) => each.worker.id === target)?.worker : undefined;
  const agent = kind === "subagents" ? agents.find((each) => each.id === target) : undefined;
  const back = () => openTab(owner, kind);
  return (
    <Opens owner={owner} tab={kind}>
      {worker ? (
        <WorkerView key={worker.id} worker={worker} owner={owner} onBack={back} />
      ) : agent ? (
        <SubagentView key={agent.id} item={agent} onBack={back} />
      ) : (
        <WorkerList workers={(kind === "workers" ? workers : agents.map(asSubagent)).toReversed()} label={kind === "workers" ? WORKERS_LABEL : SUBAGENTS_LABEL} />
      )}
    </Opens>
  );
}

const NO_ITEMS: Item[] = [];
const NO_TURNS: Turn[] = [];

/**
 * A worker opened: its header, and its thread or its details, Rust's snapshot of it, asked again as its row changes
 * [D3013]; under its thread the lead's own composer, to message it directly [D293]. Its asks in a turn the user
 * started, and its hold, are answered there [D305, D130].
 */
function WorkerView({ worker, owner, onBack }: { worker: Worker; owner: string; onBack: () => void }) {
  const { rows, daemon } = useDaemon();
  const row = rows?.find((row) => row.id === worker.id) as ComposerRow | undefined;
  const updated = row?.updated;
  // Its asks name the session that answers them [D131].
  const parent = rows?.find((each) => each.id === (row?.worker?.parent ?? owner))?.title || PARENT;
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
  const rest = useMemo(() => items.filter((item) => item !== brief), [items, brief]);
  // A message on its way shows under its thread until Rust's has it, Try again if refused [D108].
  const sending = useSending(worker.id);
  const arriving = useArriving(worker.id, answered);
  return (
    <section aria-label={`Worker: ${worker.name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkerHeader
        worker={worker}
        details={details}
        onBack={() => (details ? setDetails(false) : onBack())}
        onToggleDetails={() => setDetails(!details)}
      />
      <ParentName value={parent}>
        {details ? (
          <WorkerDetails worker={worker} />
        ) : (
          // Its own folder, where its images are kept [D289].
          <SessionOfThread value={{ id: worker.id, offline: daemon === null }}>
            <WorkerThread worker={worker} items={rest} turns={shown?.turns ?? NO_TURNS} setup={shown?.setup} footer={(sending || arriving.length > 0) && <><SentBubbles id={worker.id} source={answered} hover /><ArrivingBubbles list={arriving} /></>} />
          </SessionOfThread>
        )}
      </ParentName>
      {!details && (
        <SessionOfThread value={{ id: worker.id, offline: daemon === null }}>
          <SessionComposer id={worker.id} row={row} offline={daemon === null} source={answered} placeholder={`Message ${worker.name}`} worker />
        </SessionOfThread>
      )}
    </section>
  );
}

/**
 * The card's one row for a session's workers or its CLI's own subagents [D142 D150]: up to 4 glyphs,
 * those at work first, and "2 working", with "1 finished" at its end when some finished; else "2 finished" [D176]. It opens their
 * tab on the list; no controls here, they're in the composer strip and the thread.
 */
export function TeamCard({ owner, title, workers, tab }: { owner: string; title: string; workers: readonly Worker[]; tab?: TeamKind }) {
  if (workers.length === 0) return null;
  return (
    <Opens owner={owner} tab={tab}>
      <CardSection title={title} fold={tab ?? "workers"}>
        <TeamLine workers={workers} outline={tab === "subagents"} />
      </CardSection>
    </Opens>
  );
}

/** `outline`: subagents' glyphs, outlined as everywhere a subagent shows. */
function TeamLine({ workers, outline }: { workers: readonly Worker[]; outline: boolean }) {
  const { open } = useContext(WorkersPanel);
  const active = workers.filter(onHand);
  const done = workers.length - active.length;
  const glyphs = (active.length > 0 ? active : workers).slice(0, 4);
  return (
    <Line
      onClick={() => open(null)}
      icon={<span className="flex items-center gap-1">{glyphs.map((worker) => <WorkerGlyph key={worker.id} id={worker.id} outline={outline} className="size-4" />)}</span>}
      end={active.length > 0 && done > 0 && `${done} finished`}
      className={active.length === 0 ? "text-muted-foreground" : undefined}
    >
      {active.length > 0 ? `${active.length} working` : `${done} finished`}
    </Line>
  );
}

/** A mockup's worker or its reviewer: the Mockups strip and the thread's mockup rows tell of them (D77, amends mockup-rebuild D46). */
const ofMockup = (mockups: ReadonlyMap<string, Mockup>, id: string) => mockups.has(id) || [...mockups.values()].some((mockup) => mockup.review?.by === id);

/** The session's workers in the summary card [D142]. */
export function WorkersCard({ owner }: { owner: string }) {
  const mockups = useMockups();
  return <TeamCard owner={owner} title={WORKERS_LABEL} workers={useWorkers(owner).filter((worker) => !ofMockup(mockups, worker.id) && !reviewer(worker))} />;
}
