// The words a session's workers and subagents read in, for both apps [D58].
import { maskEmails } from "./accounts";
import { drawingStep } from "./mockup";
import type { Item, Progress } from "./thread";
import { isActiveBackground, type Job, type Row, type WorkerRow, type WorkerStateKind } from "./rows";
import { actionWords, duration, toolObject, VERBS } from "./words";
import { saidStep } from "./thread-rows";

/** A worker as a sentence names it: its name, and its state's kind and word ("Needs you"). */
type Named = { name: string; kind: WorkerStateKind; word: string };

const FINISHED: ReadonlySet<WorkerStateKind> = new Set(["paused", "failed", "stopped", "merged", "doneNotMerged", "done"]);

/** Whether it's finished: the Done section's, not the strip's. */
export const finished = (worker: { kind: WorkerStateKind }) => FINISHED.has(worker.kind);

/** Whether the strip and End hold it: at work, waiting, or paused, its toggle resuming it. */
export const onHand = (worker: { kind: WorkerStateKind }) => worker.kind === "paused" || !finished(worker);

/** A reviewer: no row and no count in a worker list; its line is under the worker it reviews [D48]. */
export const reviewer = (worker: { reviews?: string | null }) => Boolean(worker.reviews);

/**
 * A turn header's word on a session's workers: how many are at work, how many paused, and when one at work was last
 * heard from, by its row's `updated` (a warm worker's `ended` is its last run's). Reviewers aren't counted [D48].
 */
export function workHeaderStats(rows: readonly { updated?: number; worker?: { parent: string; kind: WorkerStateKind; reviews?: string | null } | null }[], parent: string) {
  let [activeCount, pausedCount, lastHeard] = [0, 0, 0];
  for (const { worker, updated } of rows) {
    if (!worker || worker.parent !== parent || reviewer(worker)) continue;
    if (worker.kind === "paused") pausedCount++;
    if (finished(worker)) continue;
    activeCount++;
    lastHeard = Math.max(lastHeard, updated ?? 0);
  }
  return { activeCount, pausedCount, lastHeard };
}

/** Whether an ended turn's header shimmers: it is the latest, and waits on a worker that isn't paused. */
export const waitsOnWorkers = (fold: { waits?: unknown } | undefined, waiting: boolean | undefined, active: number, paused: number) => Boolean(fold?.waits && waiting && active > paused);

/** A reviewer's model as its review names it: "GPT-6.3 Astra", without its effort. */
export const reviewerModel = (worker: { model?: string }) => worker.model?.split(" · ")[0] || "another model";

/** Its worker's line while a review runs: "Reviewing · GPT-6.3 Astra"; the review has no row of its own. */
export const reviewingWords = (reviewer: { model?: string }) => `Reviewing · ${reviewerModel(reviewer)}`;

/** A state word inside a line: "Needs you" reads "needs you". */
export const lowerFirst = (word: string) => word.charAt(0).toLowerCase() + word.slice(1);

/** A worker the app no longer has. */
export const UNKNOWN_WORKER = "a worker";

/** A batch's names as its row says them: past three, the first two and how many more, which its list names. */
export const batchSplit = <T>(workers: readonly T[]) => {
  const named = workers.length > 3 ? workers.slice(0, 2) : workers;
  return { named, more: workers.length - named.length };
};
export const moreWords = (more: number) => `${more} more`;
/** What goes before the `at`-th of `count` names: ", ", or " and " before the last. */
export const nameJoin = (at: number, count: number) => (at === 0 ? "" : at === count - 1 ? " and " : ", ");

/** "A", "A and B", "A, B and C"; past three, "A, B and 4 more": a batch row's words, its list naming each. */
export const batchNames = (workers: readonly Named[]) => {
  const { named, more } = batchSplit(workers);
  const names = [...named.map((worker) => worker.name), ...(more > 0 ? [moreWords(more)] : [])];
  return names.map((name, at) => nameJoin(at, names.length) + name).join("");
};

const FINISHED_KINDS: ReadonlySet<WorkerStateKind> = new Set(["merged", "doneNotMerged", "done"]);

/** A failed worker Brigadier cut off, not its work: Rust's row word for it (workers/row.rs, issue 929). */
const cutOff = (worker: Named) => worker.kind === "failed" && worker.word === "Cut off";

/**
 * How the batch went: working while any is on hand, else finished, with errors when one failed; cut off when every one
 * was, as their own lines say. Workers whose End has its own "Ended" row (`endRows`) keep their start, so the end reads
 * once, in its place [D328]. A batch of one reads as that worker's own line: needs you, paused, its merge.
 */
export function batchWords(workers: readonly Named[], endRows = false): string {
  const [only] = workers;
  if (workers.length === 1 && !(endRows && only!.kind === "stopped")) return outcomeWords(only!);
  if (workers.some(onHand)) return "started working";
  if (workers.length > 0 && workers.every(cutOff)) return "cut off";
  if (workers.some((worker) => worker.kind === "failed")) return "finished with errors";
  if (workers.some((worker) => FINISHED_KINDS.has(worker.kind))) return "finished";
  return endRows ? "started working" : "stopped";
}

/** One agent's own outcome in the opened batch: a worker's merge said there alone [D175]; not merged yet, its page says (D80). */
export function outcomeWords(worker: Named): string {
  switch (worker.kind) {
    case "working":
      return "started working";
    case "merged":
      return `finished · ${worker.word}`;
    case "doneNotMerged":
    case "done":
      return "finished";
    default:
      return lowerFirst(worker.word);
  }
}

/** How a result row's run ended, as the worker's row would have said it then: "finished · Merged into main" [D3006]. */
const RAN: Record<string, [WorkerStateKind, string]> = {
  stopped: ["stopped", "Stopped"],
  cut: ["failed", "Cut off"],
  context: ["failed", "Context full"],
  refused: ["failed", "Refused by its provider"],
  limit: ["limit", "Hit its limit"],
};

/**
 * A team row's workers as it says them, never their later state: a start row's whose run is over keep their start, a
 * result row its own run's outcome [D328]. Others read as they are now.
 */
function teamNamed<W extends Named & { id: string }>(item: Extract<Item, { kind: "team" }>, workers: readonly W[]): W[] {
  const [kind, word]: [WorkerStateKind, string] =
    item.word === "started"
      ? ["working", "Working"]
      : item.word === "finished"
        ? item.merge
          ? item.merge.ok
            ? ["merged", `Merged into ${item.merge.into}`]
            : ["doneNotMerged", "Finished · not merged"]
          : ["done", "Finished"]
        : (RAN[item.how ?? item.word] ?? ["failed", "Failed"]);
  return workers.map((worker) => {
    const name = worker.name === UNKNOWN_WORKER ? (item.names?.[worker.id] ?? UNKNOWN_WORKER) : worker.name;
    // A start whose worker has no row yet is one that works, not one that ended.
    const own = item.word !== "started" || item.done?.includes(worker.id) || (worker.name === UNKNOWN_WORKER && name !== UNKNOWN_WORKER);
    return own ? { ...worker, name, kind, word } : worker;
  });
}

type TeamItem = Extract<Item, { kind: "team" }>;
/** The workers a line's team rows name, each once. */
export const resultIds = (results: readonly TeamItem[]) => [...new Set(results.flatMap((item) => item.workers))];

/** Those workers as the line says them: each once, by its last row. */
export const resultsNamed = <W extends Named & { id: string }>(results: readonly TeamItem[], workers: readonly W[]): W[] => [
  ...new Map(results.flatMap((item) => teamNamed(item, workers.filter((worker) => item.workers.includes(worker.id)))).map((worker) => [worker.id, worker])).values(),
];

/** "5 workers finished", "4 workers finished, Parser fix failed": one that finished alone, and each that didn't, by name. */
export function resultWords(workers: readonly Named[]): string {
  const good = workers.filter((worker) => FINISHED_KINDS.has(worker.kind));
  const ended = new Map<string, string[]>();
  for (const worker of workers) if (!good.includes(worker)) ended.set(outcomeWords(worker), [...(ended.get(outcomeWords(worker)) ?? []), worker.name]);
  return [
    ...(good.length > 1 ? [`${good.length} workers finished`] : good.map((worker) => `${worker.name} ${outcomeWords(worker)}`)),
    ...[...ended].map(([word, names]) => `${names.map((name, at) => nameJoin(at, names.length) + name).join("")} ${word}`),
  ].join(", ");
}

/** A message to a worker, before its name. */
export const messagedVerb = (byUser: boolean) => (byUser ? "You messaged" : "Messaged");

/** Workers ended, paused or resumed, as their row says it like their start's: "A and B paused". The user's own End says so, as a rewind's cut does (D199, D3041, D384). */
export function stepNamed<W extends Named>(step: { type: "stopped" | "paused" | "resumed"; byUser?: boolean; rewound?: boolean }, workers: readonly W[]): { named: W[]; words: string } {
  const word = step.type !== "stopped" ? step.type : step.rewound ? "cut off by a rewind" : step.byUser ? "ended by you" : "ended";
  return { named: workers.map((worker) => ({ ...worker, kind: "stopped", word })), words: `${batchNames(workers)} ${word}` };
}

/** "2 workers still running": Stop ended the parent's turn only [D3009, D3011]. */
export const stillRunning = (n: number) => `${n} ${n === 1 ? "worker" : "workers"} still running`;

const SUBAGENT_STATES: Record<Progress, [WorkerStateKind, string]> = {
  pending: ["working", "Waiting"],
  running: ["working", "Working"],
  done: ["done", "Finished"],
  failed: ["failed", "Failed"],
  cancelled: ["stopped", "Stopped"],
};

/** The step a subagent is at, of those run side by side: one held for the user first (its header counts it as waiting), else the last still going, else its last. */
function liveStep(log: readonly Item[] | undefined) {
  const tools = log?.filter((item) => item.kind === "tool");
  const last = (progress: Progress) => tools?.findLast((tool) => tool.progress === progress);
  return last("pending") ?? last("running") ?? tools?.at(-1);
}

/** A subagent's live step: its log's last step, as the thread's row for it reads ("Reading blocks.ts", "Ran: build it"). */
function lastStep(log: readonly Item[] | undefined): string | undefined {
  const step = liveStep(log);
  if (!step) return undefined;
  const kind = step.step ?? "other";
  const object = toolObject(kind, step.name, step.input, step.server);
  const command = kind === "run" || Boolean(step.command);
  const told = command && step.description ? saidStep(kind, step.description) : null;
  const [doing, done, waiting] = told?.verbs ?? VERBS[kind];
  // Held for an approval, as the thread's row says it.
  if (step.progress === "pending") return `Waiting to ${waiting} ${told?.said ?? object}`;
  if (step.progress === "running" && step.server) return `${object}: ${actionWords(step.name)}`;
  return `${step.progress === "running" ? doing : done} ${told?.said ?? (step.progress === "failed" && !command ? `${object} — failed` : object)}`;
}

/** A subagent's row as a worker: its row's id (its glyph never changes as its own id comes in), its task as its name [D78, D115]. */
export function subagentOf(item: Extract<Item, { kind: "childAgent" }>) {
  // One at work whose step is held for an approval waits, as its row's step says.
  const held = item.progress === "running" && liveStep(item.log)?.progress === "pending";
  const [kind, word] = SUBAGENT_STATES[held ? "pending" : item.progress];
  return { id: item.id, name: item.title?.split(/\s+/).filter(Boolean).slice(0, 3).join(" ") || "A subagent", brief: item.title || undefined, kind, word, startedAt: item.startedAt ?? 0, lastAt: item.endedAt ?? undefined, now: lastStep(item.log) };
}

/** One worker as both apps draw it. `word` is its state in a word or two ("Needs you", "Limit until 15:10"). */
export type Worker = {
  id: string;
  name: string;
  kind: WorkerStateKind;
  word: string;
  /** Rust's state for its session: its live line goes by it [D170]. */
  state?: string;
  /** What it does right now while it works ("Running pnpm build", "Thinking…"), else its state word. */
  now?: string;
  startedAt: number;
  /** When its CLI last said anything, for a finished one's "4m ago". */
  lastAt?: number;
  /** When its log last changed: a held block's quiet clock starts again [D552]. */
  heardAt?: number;
  added?: number;
  removed?: number;
  /** The provider adapter's id, for its mark in the Agents header. */
  backend?: string;
  model?: string;
  brief?: string;
  /** What routing picked for it [D3018]. */
  receipt?: string;
  /** On its lead's Mockups board: End stops its frame there, but the board has no pause. */
  board?: boolean;
  /** What its review does now, or did, or why it didn't run. */
  review?: string;
  /** Its review runs: its line is the row's one line [D60]. */
  reviewing?: boolean;
  /** A reviewer: the worker it reviews [D48]. */
  reviews?: string;
  /** What its parent asked for, where that isn't what ran [D2037]. */
  asked?: string;
  /** Why it runs on that, in a line [D2037]. */
  why?: string;
  /** A folder chat's worker: the repos it claimed [D494]. */
  repos?: string[];
  /** Rust's line under its name in the list, finished or not [D384]. */
  note?: string;
  /** Its branch and merge as Rust's row has them. */
  branch?: string;
  base?: string;
  commits?: number;
  dirty?: number;
  merge?: WorkerRow["merge"];
  mergeNote?: string;
  files?: string[];
  overlaps?: WorkerRow["overlaps"];
};

type WorkerListRow = Pick<Row, "id" | "title" | "state" | "updated" | "backend"> & { worker: WorkerRow };

/**
 * The old strip's words for a call: a command reads by what the agent said it does, as its thread row [D214]; one
 * with no description and shell bits, "Running a command" (its D195).
 */
export function nowWords({ step, name, input, description }: NonNullable<WorkerRow["now"]>) {
  const told = step === "run" && description ? saidStep(step, description) : null;
  if (told) return `${told.verbs[0]} ${told.said}`;
  return step === "run" && /[;&|<>`$(]/.test(input) ? "Running a command" : `${VERBS[step][0]} ${toolObject(step, name, input)}`;
}

/** A worker's list row as a worker; `nowOf`, its newest call in words. */
export const asWorker = (row: WorkerListRow, nowOf = nowWords): Worker => ({
  id: row.id,
  name: row.title,
  kind: row.worker.kind,
  state: row.state,
  word: row.worker.word,
  startedAt: row.worker.started,
  // When it last said anything: its last turn's end, else its row's last change (a paused one); a finished one's
  // row changes later on don't move it, so its "4m ago" never ticks off its row.
  lastAt: row.worker.ended ?? (row.worker.kind === "paused" || !finished(row.worker) ? row.updated : undefined),
  heardAt: row.updated,
  backend: row.backend,
  model: row.worker.model,
  brief: row.worker.brief,
  receipt: row.worker.receipt ? maskEmails(row.worker.receipt) : row.worker.receipt,
  review: row.worker.review ?? undefined,
  reviewing: row.worker.reviewing ?? undefined,
  reviews: row.worker.reviews ?? undefined,
  board: Boolean(row.worker.board),
  asked: row.worker.asked ?? undefined,
  why: row.worker.why ?? undefined,
  added: row.worker.added ?? undefined,
  removed: row.worker.removed ?? undefined,
  repos: row.worker.repos,
  note: row.worker.note ?? undefined,
  branch: row.worker.branch ?? undefined,
  base: row.worker.base ?? undefined,
  commits: row.worker.commits ?? undefined,
  dirty: row.worker.dirty ?? undefined,
  merge: row.worker.merge,
  mergeNote: row.worker.mergeNote ?? undefined,
  files: row.worker.files,
  overlaps: row.worker.overlaps,
  // While its review runs, that is what it does [D60].
  now: row.worker.reviewing ? (row.worker.review ?? undefined) : row.worker.drawing ? drawingStep(row.worker.drawing) : row.worker.now ? nowOf(row.worker.now) : undefined,
});

const isWorker = <R extends { worker?: WorkerRow | null }>(row: R): row is R & { worker: WorkerRow } => Boolean(row.worker);

/** Session `parent`'s own workers, reviewers included, oldest first. */
export const workersOf = (rows: readonly (Omit<WorkerListRow, "worker"> & { worker?: WorkerRow | null })[], parent: string, nowOf = nowWords) =>
  rows.filter(isWorker).filter((row) => row.worker.parent === parent).map((row) => asWorker(row, nowOf)).sort((a, b) => a.startedAt - b.startedAt);

/** The workers under a session, theirs too, oldest first, each with its row. */
export function familyOf<R extends { id: string; worker?: WorkerRow | null }>(rows: readonly R[], id: string): (R & { worker: WorkerRow })[] {
  const children = new Map<string, (R & { worker: WorkerRow })[]>();
  for (const row of rows.filter(isWorker)) children.get(row.worker.parent)?.push(row) ?? children.set(row.worker.parent, [row]);
  const under = new Set([id]);
  const family: (R & { worker: WorkerRow })[] = [];
  // A Set's own loop reaches the ones added as it goes: each worker's own workers in turn, each once.
  for (const parent of under) for (const row of children.get(parent) ?? []) if (!under.has(row.id)) (under.add(row.id), family.push(row));
  return family.sort((a, b) => a.worker.started - b.worker.started);
}

/** Worker `id`'s reviewers, oldest first: Rust's `reviews` on each reviewer's row names whose it is [D48]. */
export const reviewersOf = <R extends { worker?: WorkerRow | null }>(rows: readonly R[], id: string) =>
  rows.filter(isWorker).filter((row) => row.worker.reviews === id).sort((a, b) => a.worker.started - b.worker.started);

/** Whether it waits rather than works: for the user, a limit to reset, or the message that continues it. */
export const waiting = (worker: { kind: WorkerStateKind }) => worker.kind === "needsYou" || worker.kind === "limit" || worker.kind === "cliEnded";

/** "4m ago": how long since a finished worker's CLI last said anything. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

type StripWorker = { id: string; kind: WorkerStateKind; reviews?: string; board?: boolean; startedAt: number };

/**
 * The strip's workers and its Pause all: those on hand, oldest first, a review of one of them in that worker's row
 * (`reviewOf`) and no Pause for it, nor for a Mockups board's; Pause all pauses those at work or waiting, else Resume all resumes the paused.
 */
export function pauseResumeTargets<W extends StripWorker>(workers: readonly W[]) {
  const live = workers.filter(onHand).sort((a, b) => a.startedAt - b.startedAt);
  const regular = live.filter((worker) => !reviewer(worker));
  const reviewOf = new Map(live.filter((worker) => regular.some((each) => each.id === worker.reviews)).map((worker) => [worker.reviews!, worker]));
  const reviews = live.filter((worker) => reviewer(worker) && !reviewOf.has(worker.reviews!));
  const pausable = regular.filter((worker) => !worker.board && worker.kind !== "paused" && worker.kind !== "limit" && !reviewOf.has(worker.id)).map((worker) => worker.id);
  const paused = regular.filter((worker) => worker.kind === "paused").map((worker) => worker.id);
  const resuming = pausable.length === 0;
  return { regular, reviewOf, ordered: [...regular, ...reviews], resuming, toggled: resuming ? paused : pausable };
}

/** "2 workers working · 1 waiting · 1 review · 2 subagents working · 1 watch · 1 background command": zeros are left out. */
export function stripWords(workers: readonly { kind: WorkerStateKind; reviews?: string }[], subagents: readonly { word: string }[] = [], background: readonly Pick<Job, "pid">[] = []): string {
  const regular = workers.filter((worker) => !reviewer(worker));
  const reviews = workers.filter(reviewer);
  const stuck = subagents.filter((subagent) => subagent.word === "Waiting").length;
  const helpers = ([[subagents.length - stuck, "working"], [stuck, "waiting"]] as const).filter(([count]) => count > 0);
  const held = regular.filter(waiting).length;
  const paused = regular.filter((worker) => worker.kind === "paused").length;
  const reviewHeld = reviews.filter(waiting).length;
  const reviewCounts = ([[reviews.length - reviewHeld, ""], [reviewHeld, "waiting"]] as const).filter(([count]) => count > 0);
  const watches = background.filter((job) => job.pid === 0).length;
  const commands = background.length - watches;
  const counts = [
    [regular.length - held - paused, "working"],
    [held, "waiting"],
    [paused, "paused"],
  ] as const;
  return [
    ...counts.filter(([count]) => count > 0).map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "worker" : "workers"} ${word}` : `${count} ${word}`)),
    ...reviewCounts.map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "review" : "reviews"}${word ? ` ${word}` : ""}` : `${count} ${word}`)),
    ...helpers.map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "subagent" : "subagents"} ${word}` : `${count} ${word}`)),
    ...(watches > 0 ? [`${watches} ${watches === 1 ? "watch" : "watches"}`] : []),
    ...(commands > 0 ? [`${commands} ${commands === 1 ? "background command" : "background commands"}`] : []),
  ].join(" · ");
}

type Agent = Extract<Item, { kind: "childAgent" }>;
/** A thread's subagent rows (not a moved one's old row); `live`, only those still running, oldest first. */
export const subagentItems = (items: readonly Item[] | undefined, live = false): Agent[] =>
  (items ?? []).filter((item): item is Agent => item.kind === "childAgent" && !item.hidden && (!live || item.progress === "pending" || item.progress === "running"));

/** A row's CLI watches as jobs with no process of their own: no pid, so no Stop. */
const watchesOf = (row: Pick<Row, "watches"> | undefined): Job[] =>
  (row?.watches ?? []).map(({ started, ...watch }) => ({ ...watch, ...(started === null ? {} : { started }), pid: 0, start_us: 0, ports: [], apps: [] }));

/** A session's live background: its own commands and watches; a worker's are in the worker's own chat only. */
export const liveBackground = (row: Pick<Row, "id" | "background" | "watches"> | undefined) =>
  row ? [...(row.background ?? []).filter(isActiveBackground), ...watchesOf(row)].map((job) => ({ ...job, session: row.id, owner: null })) : [];

/**
 * A worker's thread as its view draws it: its brief, the first message it was sent, shown on its own; the rest
 * without the messages its reviewers' findings reached it in, which are in their review blocks.
 */
export function workerThread(items: readonly Item[], reviewers: ReadonlySet<string>) {
  const brief = items.find((item) => item.kind === "message" && item.role === "user");
  return { brief, rest: items.filter((item) => item !== brief && !(item.kind === "message" && item.from && reviewers.has(item.from))) };
}

/** A review's own rows: its brief is the review's ask, not its work. */
export const reviewWork = (items: readonly Item[]) => items.filter((item) => !(item.kind === "message" && item.role === "user"));

/** A review's line after its model: "Reviewing for 1m 2s" while it runs, then "Took 3m", or "Stopped after 3m". */
export function reviewTime(reviewer: Pick<Worker, "kind" | "word" | "startedAt" | "lastAt">, now: number): string {
  const live = onHand(reviewer);
  const took = duration((live ? now : (reviewer.lastAt ?? now)) - reviewer.startedAt);
  return live ? `Reviewing for ${took}` : FINISHED_KINDS.has(reviewer.kind) ? `Took ${took}` : `${reviewer.word} after ${took}`;
}
