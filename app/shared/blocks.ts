// One work block over every turn of one ask (Rust's `block` and `waits`): its one header's turn and fold, and what each
// of its turns folds in it. lines.ts draws it.
import { foldsOf } from "./old-folds";
import { type Job, jobName, type Row, startedAt } from "./rows";
import type { Turn, Work, WorkFold } from "./thread";
import { duration, foldKind } from "./words";
import { liveBackground, workHeaderStats } from "./workers";

/** The id of a turn's work header, which is also what it toggles. */
export const workKey = (turnId: string) => `work:${turnId}`;

/** What a running turn's header toggles, and the latest stopped or failed one's: its work, open till shut. */
export const shutKey = (turnId: string) => `shut:${turnId}`;

export const isLive = (turn: Turn | undefined) => turn?.status === "running" || turn?.held === true;

/** The first turn of the block a turn is in, whose id is the block's. */
export const headOf = (turn: Turn) => turn.block ?? turn.id;

/** Whether the block this turn is the last of is still open: it works, or waits on something. */
export const blockOpen = (turn: Turn) => isLive(turn) || turn.waits !== undefined || turn.stopping === true;

/** What one turn folds in its block. */
export type Part = { turn: Turn; work: Work | undefined; fold: WorkFold | undefined };

export type Block = {
  head: string;
  open: boolean;
  /** The header's own turn, the last one's under the block's id with the block's clock, and its fold once that ended. */
  turn: Turn;
  work: Work | undefined;
  fold: WorkFold | undefined;
  /** Its turns, the last at the end, and each one's folds. */
  turns: readonly Turn[];
  folds: ReadonlyMap<string, readonly WorkFold[]>;
  parts: readonly Part[];
  /** Changes when every turn's rows draw anew: as it closes, or opens again. */
  mode: string;
};

const folds = (fold: WorkFold) => fold.folded[1] >= fold.folded[0];

/** What `turn` folds: Rust's folds, or while it runs all its work so far. */
function spansOf(turn: Turn, work: Work | undefined): WorkFold[] {
  if (!isLive(turn) && !turn.stopping) return work ? foldsOf(turn, work, workKey(turn.id)) : [];
  return turn.workStart == null ? [] : [{ id: workKey(turn.id), kind: "work", ms: 0, folded: [turn.workStart, Number.MAX_SAFE_INTEGER], kept: turn.kept }];
}

function blockOf(turns: readonly Turn[], work: ReadonlyMap<string, Work>): Block {
  const [first, last] = [turns[0]!, turns.at(-1)!];
  const head = headOf(first);
  const open = blockOpen(last);
  const spans = new Map(turns.map((turn) => [turn.id, spansOf(turn, work.get(turn.id))]));
  const live = isLive(last) || last.stopping === true;
  const parts = turns.flatMap((turn) => spans.get(turn.id)!.map((fold): Part => (live && turn === last ? { turn, work: undefined, fold: undefined } : { turn, work: work.get(turn.id), fold })));
  const all = [...spans.values()].flat();
  const some = all.filter(folds);
  const from = all[0]?.folded[0];
  const earlier = turns.slice(0, live ? -1 : undefined).reduce((sum, turn) => sum + (work.get(turn.id)?.ms ?? 0), 0);
  const base = { head, open, turns, folds: spans, parts };
  if (live) {
    const above = turns.slice(0, -1).some((turn) => spans.get(turn.id)!.some(folds));
    const turn = { ...last, id: head, startedAt: last.startedAt - earlier, workStart: from ?? last.workStart, liveFolds: last.liveFolds || above };
    return { ...base, turn, work: undefined, fold: undefined, mode: `${head} open` };
  }
  const kind = foldKind(last, work.get(last.id));
  const waited = (last.endedAt ?? last.startedAt) - (first.startedAt - (first.idleMs ?? 0)) - earlier;
  const denied = turns.reduce((sum, turn) => sum + (turn.denied ?? work.get(turn.id)?.denied ?? 0), 0);
  const fold: WorkFold = {
    id: workKey(head),
    kind,
    ms: earlier,
    waitedMs: waited,
    folded: some.length ? [some[0]!.folded[0], some.at(-1)!.folded[1]] : [from ?? 0, (from ?? 0) - 1],
    denied: denied || undefined,
    openWhenLatest: kind === "stopped" || kind === "failed",
  };
  return { ...base, turn: { ...last, id: head }, work: work.get(last.id), fold, mode: `${head} ${open ? "open" : "shut"}` };
}

/** Whether these turns, one ask's, need a block of their own: a lone one with a single clock and fold is drawn as it is. */
const needs = (turns: readonly Turn[], work: ReadonlyMap<string, Work>) => {
  const [turn] = turns;
  return turns.length > 1 || turn!.waits !== undefined || (!isLive(turn) && !turn!.stopping && (Boolean(turn!.idleMs) || (work.get(turn!.id)?.folds?.length ?? 0) > 1));
};

/** A function giving each turn's block, the same object while none of its turns or their work changed. */
export function blockMaker() {
  let last: ReadonlyMap<string, Block> = new Map();
  let had: { turns: ReadonlyMap<string, Turn>; work: ReadonlyMap<string, Work> } | undefined;
  return (turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>): ReadonlyMap<string, Block> => {
    if (had?.turns === turns && had.work === work) return last;
    const asks = new Map<string, Turn[]>();
    for (const turn of turns.values()) {
      if (turn.quiet) continue;
      const ask = asks.get(headOf(turn));
      if (ask) ask.push(turn);
      else asks.set(headOf(turn), [turn]);
    }
    const next = new Map<string, Block>();
    for (const ask of asks.values()) {
      if (!needs(ask, work)) continue;
      const was = last.get(ask.at(-1)!.id);
      const same = was?.turns.length === ask.length && ask.every((turn, at) => turn === was.turns[at] && work.get(turn.id) === had!.work.get(turn.id));
      const block = same ? was : blockOf(ask, work);
      for (const turn of ask) next.set(turn.id, block);
    }
    had = { turns, work };
    return (last = next);
  };
}

/** A block's header but for its place: open till shut while the block is, or as the latest, stopped or failed; else shut till opened. */
export function headerOf({ head, open: going, turn, work, fold, parts, turns }: Block, open: ReadonlySet<string>, latest: string | undefined) {
  const shown = going || Boolean(fold?.openWhenLatest && turns.at(-1)!.id === latest);
  const toggleKey = shown ? shutKey(head) : workKey(head);
  const some = fold ? folds(fold) : turn.liveFolds;
  return { id: workKey(head), turn, work, fold, parts, toggleKey, open: some ? open.has(toggleKey) !== shown : null };
}

const counted = (n: number | undefined, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : "");
/** The workers it waits on, by `rows` once they are known: those at work and those paused. */
const teamOf = (waits: NonNullable<Turn["waits"]>, row: Pick<Row, "id"> | undefined, rows: readonly Row[]) =>
  waits.workers && rows.some(({ worker }) => worker?.parent === row?.id) ? workHeaderStats(rows, row!.id) : { activeCount: waits.workers, pausedCount: 0 };
const jobWords = (job: Job, now: number) => `${jobName(job)} (${duration(now - startedAt(job))})`;

/**
 * What an open block waits on, after its working word on its last line while no turn runs: "waiting for 3 workers · 1
 * subagent" (those still at work, by `rows`), a lone timer or command by name with its time so far, and that the user need
 * not wait with it. All of them finished, "all workers finished" until its agent has their results, then nothing till it
 * wakes. The whole line, with no working word, while it stands still: "Waiting for you" or "3 workers paused".
 */
export function idleWords(turn: Turn | undefined, row: Pick<Row, "id" | "background" | "watches"> | undefined, rows: readonly Row[], now: number): string | null {
  const waits = turn?.waits;
  if (!waits) return null;
  if (waits.you) return "Waiting for you";
  const { activeCount, pausedCount } = teamOf(waits, row, rows);
  const jobs = waits.jobs ? liveBackground(row) : [];
  const [job] = jobs;
  const on = [counted(activeCount, "worker"), counted(waits.subagents, "subagent"), !activeCount && !waits.subagents && jobs.length === 1 && waits.jobs === 1 && (job!.started || job!.start_us) ? jobWords(job!, now) : counted(waits.jobs, "background task")];
  const words = on.filter(Boolean).join(" · ");
  if (words) return `waiting for ${words}, you can keep chatting`;
  if (!waits.workers) return "";
  return pausedCount ? `${counted(pausedCount, "worker")} paused` : "all workers finished";
}

/** Whether that line stands still: nothing is at work while it waits on the user, or on paused workers alone. */
export function idleStill(turn: Turn | undefined, row: Pick<Row, "id"> | undefined, rows: readonly Row[]): boolean {
  const waits = turn?.waits;
  if (!waits || waits.you) return Boolean(waits);
  const { activeCount, pausedCount } = teamOf(waits, row, rows);
  return !activeCount && !waits.subagents && !waits.jobs && pausedCount > 0;
}
