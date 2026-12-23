// Which rows the list draws, from the session and what the user has opened: drawing only, no thread rules.
// Rust sends groups and work folds ready-made; this hides what a closed one covers and places the work header.
import { liveLine } from "./session/turn";
import type { Item, Session, Setup, Turn, Work, WorkFold } from "./thread";
import { foldKind } from "./words";

export type Group = Extract<Item, { kind: "group" }>;
type TeamItem = Extract<Item, { kind: "team" }>;

/** Space above a row: the first row, the user's message, a steer into a running turn, a new turn, a new part of a turn,
 * the next step of an opened group, the user's message right under another (one stack, as in the CLI) [D189, D193]. */
export type Gap = "first" | "input" | "steer" | "turn" | "part" | "step" | "stack";

export type Line =
  | { type: "setup"; id: string; gap: Gap; setup: NonNullable<Session["setup"]> }
  /** A finished answer's actions, after the turn's rows. */
  | { type: "marks"; id: string; gap: Gap; item: Extract<Item, { kind: "message" }>; turn: Turn | undefined }
  /** An item: `step` when it is one of an opened group's steps; `batch`, subagents started together, its item first; `results`, how each of
   * several workers ended, one after another, its item first. */
  | { type: "item"; id: string; gap: Gap; item: Item; turn: Turn | undefined; step: boolean; actions?: boolean; batch?: Extract<Item, { kind: "childAgent" }>[]; results?: TeamItem[]; /** The user's message with another right under it: its actions take no row of their own [D193]. */ under?: boolean }
  /**
   * A group row. `steps`: what it shows opened, in one capped box; `live`: its running step or thinking, drawn under its line;
   * `members`: every step it holds, which its words say [D755].
   */
  | { type: "group"; id: string; gap: Gap; item: Group; turn: Turn | undefined; open: boolean; steps: StepLine[]; live?: Item; members: Item[] }
  /** "Working for 12s" over a running turn's work, then each of its folds' ("Worked for 3m 4s"); `open` null: nothing to
   * fold; `toggleKey`: what a click toggles in the opened set. */
  | { type: "work"; id: string; gap: Gap; turn: Turn; work: Work | undefined; open: boolean | null; fold?: WorkFold; toggleKey?: string };

type GroupLine = Extract<Line, { type: "group" }>;
export type StepLine = Extract<Line, { type: "item" }>;

/** The id of a turn's work header, which is also what it toggles. */
export const workKey = (turnId: string) => `work:${turnId}`;

/** What a running turn's header toggles: its work shut away till it ends, when it folds as any turn [D93]. */
export const shutKey = (turnId: string) => `shut:${turnId}`;

const isLive = (turn: Turn | undefined) => turn?.status === "running" || turn?.held === true;

/** A live block stays open after finishing if explicitly reopened, or while a group inside it is open. */
export function toggleLine(was: ReadonlySet<string>, key: string, lines: readonly Line[]): Set<string> {
  const next = new Set(was);
  const added = !next.delete(key);
  if (added) next.add(key);
  const line = lines.find((line) => line.type === "work" ? line.toggleKey === key : line.id === key);
  if (line?.type === "work") {
    next.delete(`inside:${line.id}`);
    if (key !== line.id) added ? next.delete(line.id) : next.add(line.id);
  } else if (line?.type === "group" && isLive(line.turn)) {
    const id = workKey(line.item.turnId);
    const inside = `inside:${id}`;
    if (added && !was.has(id)) next.add(id).add(inside);
    else if (!added && next.has(inside) && !lines.some((other) => other.type === "group" && other.item.turnId === line.item.turnId && next.has(other.id))) {
      next.delete(id);
      next.delete(inside);
    }
  }
  return next;
}

/**
 * The opened set with these groups and work folds (`ids`, as `lines` has them) open: one shut away (a `shut:` toggle key,
 * a running turn's or a latest stopped one's) by dropping that key, any other by adding its key, as a click would.
 */
export function openedWith(was: ReadonlySet<string>, ids: readonly string[], lines: readonly Line[]): Set<string> {
  const next = new Set(was);
  for (const id of ids) {
    const line = lines.find((each) => each.id === id);
    const key = (line?.type === "work" && line.toggleKey) || id;
    if (key.startsWith("shut:")) next.delete(key);
    else next.add(key);
  }
  return next;
}

/** A user message that starts a turn: a steer joins the running one [D183]. */
const opens = (item: Item | undefined) => item?.kind === "message" && item.role === "user" && !item.steer;

/** A step or a reply: where the work of a turn with no input starts. */
const works = (item: Item) => ["reasoning", "group", "tool", "fileChange", "childAgent", "approval", "question", "team", "team_step", "team_still"].includes(item.kind) || (item.kind === "message" && item.role === "assistant");

/** A running turn's rows from `at` did real work: a step, a worker row, or a reply another followed; never thinking, an empty group, or a lone or `kept` reply. */
const worked = (items: readonly Item[], at: number, turnId: string, kept: readonly number[] = []) => {
  let said = 0;
  for (const item of items.slice(at)) {
    if (item.turnId !== turnId || item.hidden) continue;
    if (["tool", "fileChange", "childAgent", "approval", "compaction", "peer", "team", "team_step", "team_still"].includes(item.kind)) return true;
    if (item.kind === "message" && item.role === "assistant" && !kept.includes(item.n!) && ++said > 1) return true;
  }
  return false;
};

/** A drawn row's number in the session: a header's is its first folded row's. */
export const numberOf = (line: Line): number | undefined => (line.type === "work" ? line.fold?.folded[0] : "item" in line ? line.item.n : undefined);

/** How a worker's run ended. */
const isResult = (item: Item): item is TeamItem => item.kind === "team" && item.word !== "started";

/** Brigadier's own words to the agent (a Resume, a carry-on): no row, as the old app's, only the work they start shows. */
const unsaid = (item: Item): item is Extract<Item, { kind: "message" }> & { origin: "system" } => item.kind === "message" && item.role === "user" && item.origin === "system";

const within = (n: number | undefined, [first, last]: [number, number]) => n !== undefined && n >= first && n <= last;

export const running = (item: Item) => "progress" in item && (item.progress === "running" || item.progress === "pending");

/** A group's steps that show, thoughts only where they do. */
const stepsOf = (items: readonly Item[], at: number, span: [number, number], thoughts: boolean) => {
  const steps: Item[] = [];
  for (let next = at + 1; next < items.length && within(items[next]!.n, span); next++) if (!items[next]!.hidden && (thoughts || items[next]!.kind !== "reasoning")) steps.push(items[next]!);
  return steps;
};

/**
 * From a worker's result at `at`, till anything else shows: every result, on one line, and the steps between and after
 * them as one group under it, `members` its steps; `to`: the last row either holds.
 */
function resultRun(items: readonly Item[], at: number, thoughts: boolean) {
  const run: { results: TeamItem[]; group?: Group; members: Item[]; to: number } = { results: [], members: [], to: 0 };
  for (let next = at; next < items.length; next++) {
    const item = items[next]!;
    if (item.hidden) continue;
    if (item.turnId !== items[at]!.turnId || item.n === undefined) break;
    if (isResult(item)) run.results.push(item);
    else if (item.kind === "group") {
      run.members.push(...stepsOf(items, next, item.span, thoughts));
      run.group = run.group ? { ...run.group, run: item.run, span: [run.group.span[0], item.span[1]] } : item;
    } else if (!within(item.n, run.group?.span ?? [0, 0]) && item.kind !== "reasoning" && !unsaid(item)) break;
    run.to = item.n;
  }
  return run;
}

/** Whether the thread's last row already draws a live working indicator, so Thread shouldn't draw a second one. */
function tailLive(tail: Line | undefined, last: Turn | undefined, reconnectTurn: string | undefined): boolean {
  if (!tail) return false;
  if (tail.type === "setup") return tail.setup.state === "running";
  if (tail.type === "work") return tail.open === false && tail.turn.id === last?.id;
  if (tail.type === "marks") return false;
  if (tail.type === "group") return Boolean(tail.live || (tail.item.run && tail.turn?.status === "running" && !tail.turn.quiet));
  const { item } = tail;
  if (item.kind === "childAgent") return (tail.batch ?? [item]).some(running);
  if (running(item)) return true;
  if (item.kind === "reasoning") return item.streaming;
  if (item.kind === "approval") return item.decision === null;
  if (item.kind === "question") return item.answer === null && !item.withdrawn;
  if (item.kind === "switch") return item.state === "switching";
  if (item.kind === "peer") return item.state === "sending" || (item.wait && item.state === "sent" && !item.waited);
  if (item.kind === "browser_handoff") return item.status === "waiting";
  if (item.kind === "notice" && "reason" in item && item.reason === "failed") return !item.resumed && reconnectTurn === item.turnId;
  return false;
}

/** Show activity until a step or the session's own status takes over, under a streaming reply too, and while an answered turn is held open. */
export function threadActivity(tail: Line | undefined, last: Turn | undefined, after: Session["after"], row?: { state?: string; holding?: boolean; reconnect?: { turn: string } | null }) {
  const working = last?.status === "running" || (last?.held === true && row?.holding === true);
  if (after != null || !working || last.quiet || tailLive(tail, last, row?.reconnect?.turn)) return null;
  return liveLine(row?.state);
}

/** `seen`: each work row's id and where in `out` it first is. */
type Walk = { items: readonly Item[]; out: Line[]; starts: number[]; counts: number[]; seen: Map<string, number> };

/** The newest turn drawn: its stopped or failed work stays open till another starts. */
function latestTurn(items: readonly Item[], turns: ReadonlyMap<string, Turn>): string | undefined {
  for (let at = items.length - 1; at >= 0; at--) {
    const turn = turns.get(items[at]!.turnId);
    if (!items[at]!.hidden && turn && !turn.quiet) return turn.id;
  }
  return undefined;
}

/**
 * A function giving the lines to draw. `open` holds the ids of opened groups and work headers; everything else
 * stays closed. It walks again only from the turn where the items first differ from last time, so a streaming
 * update costs the last turn plus one pass of reference checks; a change to turns, work or `open` walks it all.
 * `hasNewer`: an island far up, whose newest turn isn't the thread's, so nothing opens as the latest.
 */
export function lineMaker() {
  let last: (Walk & { turns: ReadonlyMap<string, Turn>; work: ReadonlyMap<string, Work>; open: ReadonlySet<string>; latest: string | undefined }) | null = null;
  return (items: readonly Item[], turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, open: ReadonlySet<string>, hasNewer = false): Line[] => {
    const latest = hasNewer ? undefined : latestTurn(items, turns);
    let from = 0;
    if (last && last.open === open) {
      const was = last;
      const sameMaps = was.turns === turns && was.work === work;
      const shared = Math.min(items.length, was.items.length);
      let same = 0;
      while (same < shared && items[same] === was.items[same]) same++;
      if (sameMaps && was.latest === latest && same === items.length && same === was.items.length) return was.out;
      // Back to the start of the turn holding the first change, where the walk holds no state.
      let at = was.starts.length;
      while (at > 0 && was.starts[at - 1]! > same) at--;
      if (!sameMaps) {
        let cap = 0;
        while (cap < at) {
          const tid = was.items[was.starts[cap]!]?.turnId;
          if (tid === undefined || was.turns.get(tid) !== turns.get(tid) || was.work.get(tid) !== work.get(tid)) break;
          cap++;
        }
        at = cap;
      }
      // A newer turn shuts the one that was latest: it walks again from there.
      if (was.latest !== latest)
        for (const tid of [was.latest, latest]) {
          const k = tid === undefined ? -1 : was.starts.findIndex((start) => was.items[start]?.turnId === tid);
          if (k >= 0) at = Math.min(at, k + 1);
        }
      if (at > 0) from = at - 1;
    }
    let walk: Walk = { items, out: [], starts: [], counts: [], seen: new Map() };
    if (last && from > 0) {
      const { out, starts, counts, seen } = last;
      const kept = counts[from]!;
      // Only the rows walked again are looked at, so a token never costs the whole thread.
      for (let at = kept; at < out.length; at++) if (seen.get(out[at]!.id) === at) seen.delete(out[at]!.id);
      walk = { items, out: out.slice(0, kept), starts: starts.slice(0, from), counts: counts.slice(0, from), seen };
    }
    lines(walk, from > 0 ? last!.starts[from]! : 0, turns, work, open, latest, hasNewer);
    last = { ...walk, turns, work, open, latest };
    return walk.out;
  };
}

/** What a header folds as the walk goes: its span, the rows in it that stay, and whether thoughts show (a settled fold opened). */
type Fold = { span: [number, number]; kept: readonly number[]; open: boolean; thoughts: boolean };

/** A turn's work from a Rust that sends one fold, or a fake session's. */
function oneFold(turn: Turn, work: Work): WorkFold {
  const kind = foldKind(turn, work);
  return { id: workKey(turn.id), kind, ms: work.ms, waitedMs: turn.waitedMs, folded: work.folded, kept: work.kept, denied: turn.denied ?? work.denied, openWhenLatest: kind === "stopped" || kind === "failed" };
}

function lines({ items, out, starts, counts, seen }: Walk, from: number, turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, open: ReadonlySet<string>, latest: string | undefined, hasNewer: boolean): void {
  let fold: Fold | null = null;
  let group: { span: [number, number]; line: GroupLine } | null = null;
  let results: ReturnType<typeof resultRun> | null = null;
  let before: Item | undefined;
  // A turn its agent woke for on its own, with no input: its header goes over its first step, reply or steer [D106, D118, D189].
  let woke: string | null = null;
  let marks: Extract<Line, { type: "marks" }> | null = null;
  // The turn walked: Rust's folds for it still to place, whether it has a header, and `out`'s length after its input (-1: none).
  let turn: Turn | undefined;
  let folds: WorkFold[] = [];
  let next = 0;
  let headed = false;
  let input = -1;
  const end = () => {
    const last = out.at(-1);
    // Straight under its reply it's part of that row, so hovering the reply shows the time [D297].
    if (marks && last?.type === "item" && last.item === marks.item) last.actions = true;
    else if (marks) out.push(marks);
    marks = null;
  };
  const push = (line: Line) => {
    if (line.type === "work" && !seen.has(line.id)) seen.set(line.id, out.length);
    out.push(line);
  };
  // Over a turn's work, even a wake's or a "Continued for": 12 under what's above, never the input's 32.
  const gap = (item: Item | null, step: boolean): Gap => {
    const last = out.at(-1);
    if (!last) return "first";
    if (!item) return "turn";
    const underInput = last.type === "item" && last.item.kind === "message" && last.item.role === "user";
    // A message right under another stacks with it, as in the CLI; a steer under its own turn's header is that block's [D189, D193].
    if (item.kind === "message" && item.role === "user") return underInput ? "stack" : !item.steer ? "input" : last.type === "work" && last.turn.id === item.turnId ? "part" : "steer";
    if (underInput) return "turn";
    const was = last.type === "work" ? last.turn.id : last.type === "setup" ? undefined : last.item.turnId;
    if (was !== undefined && was !== item.turnId) return "turn";
    return step ? "step" : "part";
  };
  const header = (turn: Turn, id: string, at: Item | undefined, rest: Partial<Extract<Line, { type: "work" }>>) => {
    const line: Line = { type: "work", id: seen.has(id) ? `${id}:${at?.id ?? out.length}` : id, gap: gap(null, false), turn, work: undefined, open: null, ...rest };
    push(line);
    headed = true;
    return line.id;
  };
  // A settled fold, nothing to open when it folds nothing (an empty span): shut unless opened, but a stopped or failed turn's open while it's the latest, shut by a click [D99].
  const place = (turn: Turn, done: Work, each: WorkFold, at?: Item) => {
    const id = seen.has(each.id) ? `${each.id}:${at?.id ?? out.length}` : each.id;
    const shown = Boolean(each.openWhenLatest && turn.id === latest);
    const toggleKey = shown ? shutKey(turn.id) : id;
    const opened = shown ? !open.has(toggleKey) : open.has(toggleKey);
    header(turn, id, at, { work: done, fold: each, open: each.folded[1] < each.folded[0] ? null : opened, toggleKey });
    fold = { span: each.folded, kept: each.kept ?? [], open: opened, thoughts: opened };
  };
  // The turn's end: a fold with no row of its own (an empty span) goes last, as a live turn's header till its first row;
  // a turn stopped or failed before any output, or with actions turned down and no fold, still says so under its input.
  const finish = () => {
    const done = turn && !isLive(turn) ? work.get(turn.id) : undefined;
    if (turn && done) while (next < folds.length) place(turn, done, folds[next++]!);
    else if (turn && isLive(turn) && !turn.quiet && turn.workStart != null && !headed && !seen.has(workKey(turn.id))) header(turn, workKey(turn.id), undefined, {});
    else if (turn && !isLive(turn) && !headed && input >= 0 && out.length === input && (turn.status !== "done" || turn.denied)) header(turn, workKey(turn.id), undefined, {});
    end();
  };

  for (let at = from; at < items.length; at++) {
    const item = items[at]!;
    if (item.hidden) continue;
    // Each turn starts the walk afresh, so an update walks again from its turn alone.
    if (!before || item.turnId !== before.turnId) {
      finish();
      fold = null;
      group = null;
      results = null;
      starts.push(at);
      counts.push(out.length);
      turn = turns.get(item.turnId);
      const done = turn && work.get(turn.id);
      folds = turn && done ? (done.folds?.length ? done.folds : [oneFold(turn, done)]) : [];
      next = 0;
      headed = false;
      input = -1;
      woke = opens(item) ? null : item.turnId;
    } else if (opens(item)) end();
    // With no opening message drawn (a Resume's), the header goes over its first row even when that's a steer, so the steer sits in the block [D189].
    const wakes = woke === item.turnId && (works(item) || (item.kind === "message" && item.steer === true));
    if (wakes) woke = null;
    // A turn held open for its subagents draws as running: one block, never folded till it ends [D118].
    const live = isLive(turn);
    const done = turn && !live ? work.get(turn.id) : undefined;
    const n = item.n;
    if (turn && done) {
      // Each fold's header over its first row, a thought too; a steer starts the next ("Continued for").
      while (n !== undefined && next < folds.length && n >= folds[next]!.folded[0]) place(turn, done, folds[next++]!, item);
    } else if (turn && live && !turn.quiet && turn.workStart !== undefined) {
      // Rust says where the live header sits, after what woke the turn, so it never moves as work comes [D85, D93].
      if (!headed && turn.workStart !== null && n !== undefined && n >= turn.workStart) {
        const opened = turn.liveFoldable ? !open.has(shutKey(turn.id)) : null;
        header(turn, workKey(turn.id), item, { open: opened, toggleKey: shutKey(turn.id) });
        // Shut while it runs: all it has done so far and does next, till the turn ends [D93].
        fold = opened === false ? { span: [turn.workStart, Number.MAX_SAFE_INTEGER], kept: turn.kept ?? [], open: false, thoughts: false } : null;
      }
    } else if (turn?.stopping && turn.workStart !== undefined) {
      // The user's Stop drawn before Rust's folds come: the same header, stopped, opened.
      if (!headed && turn.workStart !== null && n !== undefined && n >= turn.workStart) header(turn, workKey(turn.id), item, {});
    } else if (turn && live && !turn.quiet) {
      // A Rust or fake session that doesn't say where: over the first row after the input once the turn did real work.
      if ((wakes || (opens(before) && before!.turnId === item.turnId)) && worked(items, at, turn.id, turn.kept)) {
        const opened = !open.has(shutKey(turn.id));
        header(turn, workKey(turn.id), item, { open: opened, toggleKey: shutKey(turn.id) });
        fold = opened ? null : { span: [n ?? 0, Number.MAX_SAFE_INTEGER], kept: turn.kept ?? [], open: false, thoughts: false };
      }
    } else if (turn && !live && !headed && input >= 0 && turn.denied) header(turn, workKey(turn.id), item, {});
    // Past its last row a fold holds nothing more; an empty span folds nothing [D85, D118].
    if (fold && !within(n, fold.span)) fold = null;
    before = item;
    // Thoughts show only in a settled fold opened, never in the live thread, as the CLIs keep thinking out of view [D172].
    const thoughts = fold?.thoughts === true;
    if (unsaid(item)) {
      if (!item.steer) input = out.length;
      continue;
    }

    if (fold && !fold.open && !fold.kept.includes(n!)) continue;
    if (results && !within(n, [0, results.to])) results = null;
    // On the line of the first result of its run, or in the one group under it.
    if (results && (isResult(item) || (item.kind === "group" && item.id !== results.group?.id))) continue;
    if (group && within(item.n, group.span)) {
      // A running step is its group's line until it ends, and the run's latest thought while nothing runs: it never
      // shows apart and moves [D173, D227, D230]. A thought once the run went on is one of its lines [D752].
      if (live && (running(item) || (group.line.item.run && item.kind === "reasoning"))) {
        group.line.live = item;
        continue;
      }
      if (group.line.live?.kind === "reasoning") group.line.live = undefined;
      if (item.kind === "reasoning" && !thoughts) continue;
      if (group.line.open) group.line.steps.push({ type: "item", id: item.id, gap: "step", item, turn, step: true });
      continue;
    }
    group = null;
    if (item.kind === "reasoning" && !thoughts) continue;
    // What came after the reply follows it, so the reply's actions stay directly under it [D204].
    if (item.after) end();
    if (item.kind === "group") {
      // Every run of steps between the agent's words, one step or many, is one group line, the same live,
      // ended, stopped, resumed or reloaded: one line saying what its steps did [D697, D755].
      const all = results?.group ?? item;
      const members = results?.members ?? stepsOf(items, at, item.span, thoughts);
      // A run that ended with one step is that step's own row: nothing to sum up [D762]. Thoughts alone are each their
      // own row, by their first words, never a bare "Thought" [D172].
      const [only] = members;
      if (!(live && all.run) && ((members.length === 1 && !running(only!)) || members.every((member) => member.kind === "reasoning"))) continue;
      const line: GroupLine = { type: "group", id: item.id, gap: gap(item, false), item: all, turn, open: open.has(item.id), steps: [], members };
      push(line);
      group = { span: all.span, line };
      continue;
    }
    // A send-as-new line, a `!` command, Overnight's moment or a pick in a held block follows the reply, so the reply's actions stay directly under it [D204, D316, D76].
    if (item.kind === "started" || item.kind === "forked" || item.kind === "shell" || item.kind === "overnight" || item.kind === "switch" || (item.kind === "line" && item.reason === "model")) end();
    // A turn's actions stay on its last reply, never under the divider that ended it; with no reply drawn, none [D171, D186].
    if (marks && item.kind === "line" && ["stopped", "interrupted", "paused", "review-ended", "stalled"].includes(item.reason)) {
      const reply = out.findLast((line) => line.type === "item" && line.item === marks!.item);
      if (reply?.type === "item") reply.actions = true;
      marks = null;
    }
    if (item.kind === "message" && item.role === "assistant" && item.final) {
      marks = { type: "marks", id: `${item.id}:marks`, gap: "step", item, turn };
    }
    // The CLI's subagents started one after another are one row [D103].
    const last = out.at(-1);
    if (item.kind === "childAgent" && last?.type === "item" && last.item.kind === "childAgent" && last.item.turnId === item.turnId) {
      last.batch = [...(last.batch ?? [last.item]), item];
      continue;
    }
    if (isResult(item)) results = resultRun(items, at, thoughts);
    const space = gap(item, false);
    // A copy, not a change: an earlier walk's line may be kept as it was.
    if (space === "stack") out[out.length - 1] = { ...(out.at(-1) as StepLine), under: true };
    push({ type: "item", id: item.id, gap: space, item, turn, step: false, ...(isResult(item) && results!.results.length > 1 ? { results: results!.results } : {}) });
    if (opens(item)) input = out.length;
  }
  finish();
  // A turn just begun with no row at all, not even what woke it: its header is there already.
  const newest = hasNewer ? undefined : [...turns.values()].at(-1);
  if (newest && newest !== turn && isLive(newest)) {
    turn = newest;
    headed = false;
    finish();
  }
}

/**
 * While the session's agent is on its way and Rust has no word of its launch yet, its step shows starting under the
 * worktree, so the start reads in its order and its row runs on till the agent is up.
 */
export function launching(setup: Setup, cli: string | null): Setup {
  if (setup.state === "failed" || setup.steps.some((step) => step.kind === "cli" || (step.kind !== "background" && !(step.kind === "build" && step.beside) && step.state !== "done"))) return setup;
  return { ...setup, state: "running", steps: [...setup.steps, { kind: "cli", state: "running", cli, error: null }] };
}

/** Only its own turn can keep a setup open while the agent launches. */
export function threadSetup(setup: Session["setup"], items: Session["items"] | undefined, last: Turn | undefined, cli: string | null) {
  if (setup?.after == null || last?.status !== "running" || last.quiet) return setup;
  const input = items?.findLast((item) => item.kind === "message" && item.role === "user");
  return setup.after === input?.id ? launching(setup, cli) : setup;
}

/** The requested branch until Rust reports its first setup step. */
export function pendingSetup(base: string): Setup {
  return { state: "running", after: null, steps: [{ kind: "worktree", state: "running", branch: null, base, error: null }] };
}

/**
 * The worktree's setup row under its input, first in that turn [D70]: folded away with its turn's work, and under its
 * header opened [D77]. Until the input's row is in, the footer draws setup below the pending message.
 */
export function withSetup(rows: Line[], id: string, setup: Setup | null | undefined, open: ReadonlySet<string>): Line[] {
  const at = setup?.after ? rows.findIndex((row) => row.id === setup.after) : -1;
  if (!setup || at < 0) return rows;
  let next = rows[at + 1];
  // Over a turn that folds nothing else, the header opens and shuts the setup alone.
  if (next?.type === "work" && next.fold && next.open === null) {
    const key = next.toggleKey!;
    next = { ...next, open: key.startsWith("shut:") ? !open.has(key) : open.has(key) };
    rows = [...rows.slice(0, at + 1), next, ...rows.slice(at + 2)];
  }
  if (next?.type === "work" && next.open === false) return rows;
  const input = rows[at]!;
  const turn = input.type === "item" ? input.turn : undefined;
  const line: Line = { type: "setup", id: `${id}:setup`, gap: next?.type === "work" || turn ? "part" : "turn", setup };
  if (next?.type === "work") return [...rows.slice(0, at + 2), line, ...rows.slice(at + 2)];
  // Its header is further down, under a row that came before its work: never a second one.
  if (!turn || rows.some((row, i) => i > at && row.type === "work" && row.turn.id === turn.id)) return [...rows.slice(0, at + 1), line, ...rows.slice(at + 1)];
  // The header is there before the turn's first step, under the id that step's header has, so nothing moves when it comes [D85].
  const head: Line = { type: "work", id: workKey(turn.id), gap: "turn", turn, work: undefined, open: null };
  return [...rows.slice(0, at + 1), head, line, ...rows.slice(at + 1)];
}

const DRAWN_MAX = 64;
/** Command ids already drawn as pending bubbles, so their real row takes their place without fading in again. */
const drawnPending = new Set<string>();
export function markSentDrawn(cid: string): void {
  if (!cid || drawnPending.has(cid)) return;
  drawnPending.add(cid);
  if (drawnPending.size > DRAWN_MAX) drawnPending.delete(drawnPending.values().next().value!);
}

/** Where in `now` the last row `was` also had is, -1 with none: the ends are looked at first, so only rows that moved cost a whole pass. */
export function lastHeld(was: readonly Line[], now: readonly Line[]): number {
  const end = was.at(-1)?.id;
  if (end === undefined) return -1;
  if (now.at(-1)?.id === end) return now.length - 1;
  if (now[was.length - 1]?.id === end) return was.length - 1;
  const had = new Set(was.map((line) => line.id));
  return now.findLastIndex((line) => had.has(line.id));
}

/** The rows that came under the rest since `was`, to fade in: none when none came, they took others' place (a group),
 * or they are a user message whose pending bubble was already on screen [D130]. */
export function cameUnder(was: readonly Line[], now: readonly Line[]): string[] {
  if (!was.length || now.length <= was.length) return [];
  const last = lastHeld(was, now);
  if (last < 0) return [];
  return now
    .slice(Math.max(last + 1, was.length))
    .filter((line) => !(line.type === "item" && line.item.kind === "message" && line.item.role === "user" && line.item.cid && drawnPending.has(line.item.cid)))
    .map((line) => line.id);
}
