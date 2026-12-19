// The words a session's workers and subagents read in, for both apps [D58].
import type { Item, Progress } from "./thread";
import type { WorkerStateKind } from "./rows";
import { actionWords, toolObject, VERBS } from "./words";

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
export function teamNamed<W extends Named & { id: string }>(item: Extract<Item, { kind: "team" }>, workers: readonly W[]): W[] {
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
  return workers.map((worker) => (item.word !== "started" || item.done?.includes(worker.id) ? { ...worker, kind, word } : worker));
}

/** The lead's step on its team, before the names: the user's own End says so, as a rewind's cut does; ending reads "Ended" (D199, D3041, D384). */
export const teamStepVerb = (step: { type: "messaged" | "stopped" | "paused" | "resumed"; byUser?: boolean; rewound?: boolean }) =>
  step.type === "messaged" ? (step.byUser ? "You messaged" : "Messaged") : step.type === "stopped" ? (step.rewound ? "Rewind cut off" : step.byUser ? "You ended" : "Ended") : step.type === "paused" ? "Paused" : "Resumed";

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
  const said = command && step.description ? step.description : null;
  const colon = said ? ":" : "";
  const [doing, done, waiting] = VERBS[kind];
  // Held for an approval, as the thread's row says it.
  if (step.progress === "pending") return `Waiting to ${waiting}${colon} ${said ?? object}`;
  if (step.progress === "running" && step.server) return `${object}: ${actionWords(step.name)}`;
  return `${step.progress === "running" ? doing : done}${colon} ${said ?? (step.progress === "failed" && !command ? `${object} — failed` : object)}`;
}

/** A subagent's row as a worker: its row's id (its glyph never changes as its own id comes in), its task as its name [D78, D115]. */
export function subagentOf(item: Extract<Item, { kind: "childAgent" }>) {
  // One at work whose step is held for an approval waits, as its row's step says.
  const held = item.progress === "running" && liveStep(item.log)?.progress === "pending";
  const [kind, word] = SUBAGENT_STATES[held ? "pending" : item.progress];
  return { id: item.id, name: item.title?.split(/\s+/).filter(Boolean).slice(0, 3).join(" ") || "A subagent", brief: item.title || undefined, kind, word, startedAt: item.startedAt ?? 0, lastAt: item.endedAt ?? undefined, now: lastStep(item.log) };
}
