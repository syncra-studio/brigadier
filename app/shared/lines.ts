// Which rows the list draws, from the session and what the user has opened: drawing only, no thread rules.
// Rust sends groups and work folds ready-made; this hides what a closed one covers and places the work header.
import { liveLine } from "./session/turn";
import type { Item, Session, Setup, Turn, Work } from "./thread";

export type Group = Extract<Item, { kind: "group" }>;

/** Space above a row: the first row, the user's message, a new turn, a new part of a turn, the next step of an opened group,
 * the user's message right under another (one stack, as in the CLI) [D189, D193]. */
export type Gap = "first" | "input" | "turn" | "part" | "step" | "stack";

export type Line =
  | { type: "setup"; id: string; gap: Gap; setup: NonNullable<Session["setup"]> }
  /** A finished answer's actions, after the turn's rows. */
  | { type: "marks"; id: string; gap: Gap; item: Extract<Item, { kind: "message" }>; turn: Turn | undefined }
  /** An item: `step` when it is one of an opened group's steps; `batch`, subagents started together, its item first. */
  | { type: "item"; id: string; gap: Gap; item: Item; turn: Turn | undefined; step: boolean; actions?: boolean; batch?: Extract<Item, { kind: "childAgent" }>[]; /** The user's message with another right under it: its actions take no row of their own [D193]. */ under?: boolean }
  /**
   * A group row. `steps`: what it shows opened, in one capped box; `live`: its running step or thinking, drawn under its line;
   * `members`: every step it holds, which its words say [D755].
   */
  | { type: "group"; id: string; gap: Gap; item: Group; turn: Turn | undefined; open: boolean; steps: StepLine[]; live?: Item; members: Item[] }
  /** "Working for 12s" over a running turn's work, "Worked for 3m 4s" once done; `open` null: nothing to fold. */
  | { type: "work"; id: string; gap: Gap; turn: Turn; work: Work | undefined; open: boolean | null };

type GroupLine = Extract<Line, { type: "group" }>;
export type StepLine = Extract<Line, { type: "item" }>;

/** The id of a turn's work header, which is also what it toggles. */
export const workKey = (turnId: string) => `work:${turnId}`;

/** What a running turn's header toggles: its work shut away till it ends, when it folds as any turn [D93]. */
export const shutKey = (turnId: string) => `shut:${turnId}`;

/** A user message that starts a turn: a steer joins the running one [D183]. */
const opens = (item: Item | undefined) => item?.kind === "message" && item.role === "user" && !item.steer;

/** A turn's own end said under it: its failure or its Stop, never work, so they open no work header alone [D85]. */
const ends = (item: Item) => (item.kind === "notice" && "reason" in item && item.reason === "failed") || (item.kind === "line" && item.reason === "stopped");

/** A step or a reply: where the work of a turn with no input starts. */
const works = (item: Item) => ["reasoning", "group", "tool", "fileChange", "childAgent", "approval", "question", "team", "team_step", "team_still"].includes(item.kind) || (item.kind === "message" && item.role === "assistant");

/** A running turn's rows from `at` did real work: a step, or a reply another followed; never thinking, an empty group, a lone or `kept` reply or a worker's end alone. */
const worked = (items: readonly Item[], at: number, turnId: string, kept: readonly number[] = []) => {
  let said = 0;
  for (const item of items.slice(at)) {
    if (item.turnId !== turnId || item.hidden) continue;
    if (["tool", "fileChange", "childAgent", "approval", "compaction", "peer", "team_step", "team_still"].includes(item.kind) || (item.kind === "team" && item.word === "started")) return true;
    if (item.kind === "message" && item.role === "assistant" && !kept.includes(item.n!) && ++said > 1) return true;
  }
  return false;
};

const within = (n: number | undefined, [first, last]: [number, number]) => n !== undefined && n >= first && n <= last;

export const running = (item: Item) => "progress" in item && (item.progress === "running" || item.progress === "pending");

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

/**
 * A function giving the lines to draw. `open` holds the ids of opened groups and work headers; everything else
 * stays closed. It walks again only from the turn where the items first differ from last time, so a streaming
 * update costs the last turn plus one pass of reference checks; a change to turns, work or `open` walks it all.
 */
export function lineMaker() {
  let last: (Walk & { turns: ReadonlyMap<string, Turn>; work: ReadonlyMap<string, Work>; open: ReadonlySet<string> }) | null = null;
  return (items: readonly Item[], turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, open: ReadonlySet<string>): Line[] => {
    let from = 0;
    if (last && last.open === open) {
      const sameMaps = last.turns === turns && last.work === work;
      const shared = Math.min(items.length, last.items.length);
      let same = 0;
      while (same < shared && items[same] === last.items[same]) same++;
      if (sameMaps && same === items.length && same === last.items.length) return last.out;
      // Back to the start of the turn holding the first change, where the walk holds no state.
      let at = last.starts.length;
      while (at > 0 && last.starts[at - 1]! > same) at--;
      if (!sameMaps) {
        let cap = 0;
        while (cap < at) {
          const tid = last.items[last.starts[cap]!]?.turnId;
          if (tid === undefined || last.turns.get(tid) !== turns.get(tid) || last.work.get(tid) !== work.get(tid)) break;
          cap++;
        }
        at = cap;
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
    lines(walk, from > 0 ? last!.starts[from]! : 0, turns, work, open);
    last = { ...walk, turns, work, open };
    return walk.out;
  };
}

function lines({ items, out, starts, counts, seen }: Walk, from: number, turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, open: ReadonlySet<string>): void {
  let fold: [number, number] | null = null;
  let kept: number[] = [];
  // Thoughts show only in a turn's "Worked for" opened, never in the live thread, as the CLIs keep thinking out of view [D172].
  let thoughts = false;
  let group: { span: [number, number]; line: GroupLine } | null = null;
  let before: Item | undefined;
  // A turn its agent woke for on its own, with no input: its header goes over its first step, reply or steer [D106, D118, D189].
  let woke: string | null = null;
  let marks: Extract<Line, { type: "marks" }> | null = null;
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
  const gap = (item: Item | null, step: boolean): Gap => {
    const last = out.at(-1);
    if (!last) return "first";
    // A message right under another stacks with it, as in the CLI; under its own turn's header (a steer) it's that block's [D189, D193].
    if (item?.kind === "message" && item.role === "user") return last.type === "item" && last.item.kind === "message" && last.item.role === "user" ? "stack" : last.type === "work" && last.turn.id === item.turnId ? "part" : "input";
    if (last.type === "item" && last.item.kind === "message" && last.item.role === "user") return "turn";
    if (item && last.type !== "work" && last.type !== "setup" && last.item.turnId !== item.turnId) return "turn";
    return step ? "step" : "part";
  };

  // A turn stopped or failed before any output still says so under its input.
  const bare = () => {
    const turn = opens(before) ? turns.get(before!.turnId) : undefined;
    if (turn && turn.status !== "running" && turn.status !== "done") push({ type: "work", id: workKey(turn.id), gap: "turn", turn, work: undefined, open: null });
  };

  for (let at = from; at < items.length; at++) {
    const item = items[at]!;
    if (item.hidden) continue;
    // A turn that begins with a switch note rather than an input also ends the bare turn before it.
    if (opens(item) || (before && item.turnId !== before.turnId)) {
      bare();
      end();
      // A running turn's shut work ends with it.
      fold = null;
      thoughts = false;
    }
    if (opens(item)) {
      starts.push(at);
      counts.push(out.length);
      woke = null;
    } else if (item.turnId !== before?.turnId) woke = item.turnId;
    // With no opening message drawn (a Resume's), the header goes over its first row even when that's a steer, so the steer sits in the block [D189].
    const wakes = woke === item.turnId && (works(item) || (item.kind === "message" && item.steer === true));
    if (wakes) woke = null;
    const turn = turns.get(item.turnId);
    // A turn held open for its subagents draws as running: one block, never folded till it ends [D118].
    const live = turn?.status === "running" || turn?.held === true;
    const done = turn && work.get(turn.id);
    // A turn's work starts right after its input, unless the answer comes straight away: a note before its
    // first step is work too, so a turn that isn't done (running, stopped, failed) or one Rust gave work always has the header.
    // A Stop the turn went on from, by Continue, is no end of it: its line starts the work [D82, D154].
    if (turn && (wakes || (opens(before) && before!.turnId === item.turnId)) && (!ends(item) || live || turn.status === "done") && (live ? worked(items, at, turn.id, turn.kept) : turn.status !== "done" || done !== undefined || Boolean(turn.denied))) {
      const key = workKey(turn.id);
      const foldable = done !== undefined && !live;
      const opened = foldable ? open.has(key) : live ? !open.has(shutKey(turn.id)) : null;
      // A turn its agent woke to carry on runs again, the view still holding its earlier work [D106]. A turn with a
      // header already (a carry-on message in it) has its next one a row of its own, opened and shut as the turn.
      const again = seen.has(key);
      const id = again ? `${key}:${item.id}` : key;
      push({ type: "work", id, gap: out.length === 0 ? "first" : wakes ? "input" : "turn", turn, work: foldable ? done : undefined, open: opened });
      // Shut while it runs: all it has done so far and does next, till the turn ends [D93].
      fold = foldable && !opened ? done.folded : live && !opened ? [item.n ?? 0, Number.MAX_SAFE_INTEGER] : null;
      kept = (live ? turn.kept : done?.kept) ?? [];
      thoughts = foldable && opened === true;
    }
    // Its first row too: an empty span (a worktree's turn with only its reply) folds nothing [D85, D118].
    if (fold && !within(item.n, fold)) fold = null;
    before = item;
    // Brigadier's own words to the agent (a Resume, a carry-on) are no row, as the old app's: only the work they start shows.
    if (item.kind === "message" && item.role === "user" && item.origin === "system") continue;

    if (fold && !kept.includes(item.n!)) continue;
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
    if (item.kind === "group") {
      // Every run of steps between the agent's words, one step or many, is one group line, the same live,
      // ended, stopped, resumed or reloaded: one line saying what its steps did [D697, D755].
      const members: Item[] = [];
      for (let next = at + 1; next < items.length && within(items[next]!.n, item.span); next++) if (!items[next]!.hidden && (thoughts || items[next]!.kind !== "reasoning")) members.push(items[next]!);
      // A run that ended with one step is that step's own row: nothing to sum up [D762]. Thoughts alone are each their
      // own row, by their first words, never a bare "Thought" [D172].
      const [only] = members;
      if (!(live && item.run) && ((members.length === 1 && !running(only!)) || members.every((member) => member.kind === "reasoning"))) continue;
      const line: GroupLine = { type: "group", id: item.id, gap: gap(item, false), item, turn, open: open.has(item.id), steps: [], members };
      push(line);
      group = { span: item.span, line };
      continue;
    }
    // A send-as-new line, a `!` command, Overnight's moment or a pick in a held block follows the reply, so the reply's actions stay directly under it [D204, D316, D76].
    if (item.after || item.kind === "started" || item.kind === "forked" || item.kind === "shell" || item.kind === "overnight" || item.kind === "switch" || (item.kind === "line" && item.reason === "model")) end();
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
    const space = gap(item, false);
    // A copy, not a change: an earlier walk's line may be kept as it was.
    if (space === "stack") out[out.length - 1] = { ...(out.at(-1) as StepLine), under: true };
    push({ type: "item", id: item.id, gap: space, item, turn, step: false });
  }
  bare();
  end();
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
export function withSetup(rows: Line[], id: string, setup: Setup | null | undefined): Line[] {
  const at = setup?.after ? rows.findIndex((row) => row.id === setup.after) : -1;
  if (!setup || at < 0) return rows;
  const next = rows[at + 1];
  if (next?.type === "work" && next.open === false) return rows;
  const input = rows[at]!;
  const turn = input.type === "item" ? input.turn : undefined;
  const line: Line = { type: "setup", id: `${id}:setup`, gap: next?.type === "work" || turn ? "part" : "turn", setup };
  if (next?.type === "work") return [...rows.slice(0, at + 2), line, ...rows.slice(at + 2)];
  if (!turn) return [...rows.slice(0, at + 1), line, ...rows.slice(at + 1)];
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
