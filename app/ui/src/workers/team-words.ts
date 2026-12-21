import type { Item } from "../../../shared/thread";
import { batchNames, batchWords, lowerFirst, onHand, outcomeWords, teamNamed, type Worker } from "../../../shared/workers";
import { duration } from "../../../shared/words";

/** One clause of a worker line: "Retry backoff finished", and how long it took after a dot. */
export type Part = { name: string; words: string; time?: string };
/** When a worker's run began and ended, by worker id: only the runs that are over. */
export type Runs = Record<string, { from: number; to: number }>;
export type TeamItem = Extract<Item, { kind: "team" }> & { runs?: Runs };

const WELL: ReadonlySet<Worker["kind"]> = new Set(["working", "merged", "doneNotMerged", "done"]);
/** How a run that is over went; one at work again since had finished. */
const ended = (worker: Worker) => (WELL.has(worker.kind) || onHand(worker) ? "finished" : lowerFirst(worker.word));
const atWork = (worker: Worker) => (worker.kind === "working" ? "working" : lowerFirst(worker.word));

/** The line's clauses, and each worker's own as the line opens. A start says who is over in its own place; a result says how its run went. */
export function teamParts(item: TeamItem, now: readonly Worker[]): { parts: Part[]; own: (worker: Worker) => Part } {
  const result = item.word !== "started";
  const workers = result ? teamNamed(item, now) : now;
  const over = (worker: Worker) => result || item.done?.includes(worker.id) || item.runs?.[worker.id] !== undefined || !onHand(worker);
  const took = (of: readonly Worker[]) => {
    const runs = of.flatMap((worker) => item.runs?.[worker.id] ?? (now.some((each) => each.id === worker.id && !onHand(each)) && worker.startedAt && worker.lastAt ? { from: worker.startedAt, to: worker.lastAt } : []));
    return runs.length === of.length ? duration(Math.max(...runs.map((run) => run.to)) - Math.min(...runs.map((run) => run.from))) : undefined;
  };
  const said = (worker: Worker) => (result && worker.kind === "limit" ? lowerFirst(worker.word) : ended(worker));
  const own = (worker: Worker): Part => {
    const each = workers.find(({ id }) => id === worker.id) ?? worker;
    return over(each) ? { name: each.name, words: said(each), time: took([each]) } : { name: each.name, words: atWork(each) };
  };
  const done = workers.filter(over);
  if (done.length === 0) return { parts: [{ name: batchNames(workers), words: workers.length === 1 ? outcomeWords(workers[0]!) : "started working" }], own };
  const parts = [...new Set(done.map(said))].map((words): Part => {
    const same = done.filter((worker) => said(worker) === words);
    return { name: batchNames(same), words, time: same.length === 1 || same.length === workers.length ? took(same) : undefined };
  });
  const rest = workers.filter((worker) => !over(worker));
  if (rest.length > 0) parts.push({ name: batchNames(rest), words: rest.length === 1 ? atWork(rest[0]!) : "working" });
  return { parts, own };
}

/** The agent CLI's own subagents': the batch's words, then each one's outcome. */
export const subagentParts = (workers: readonly Worker[]): { parts: Part[]; own: (worker: Worker) => Part } => ({
  parts: [{ name: batchNames(workers), words: batchWords(workers) }],
  own: (worker) => ({ name: worker.name, words: outcomeWords(worker) }),
});
