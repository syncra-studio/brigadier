// Which rows the list draws, from the session and what the user has opened: drawing only, no thread rules.
// Rust sends groups and work folds ready-made; this hides what a closed one covers and places the work header.
import { type Block, blockMaker, blockOpen, headerOf, headOf, isLive, type Part, shutKey, workKey } from "./blocks";
import { baseName } from "./files";
import { type Used, usedBy } from "./live-work";
import { shownPictures } from "./markdown";
import { foldsOf, worked } from "./old-folds";
import { liveLine } from "./session/turn";
import type { Item, Session, Turn, Work, WorkFold } from "./thread";

export { isLive, shutKey, workKey } from "./blocks";
export { launching, pendingSetup, threadSetup, withSetup } from "./session/setup";

export type Group = Extract<Item, { kind: "group" }>;
type TeamItem = Extract<Item, { kind: "team" }>;
export type Picture = Extract<Item, { kind: "image" }>;

/** Space above a row: the first row, the user's message, a steer into a running turn, a new turn, a new part of a turn,
 * the next step of an opened group, the user's message right under another (one stack, as in the CLI) [D189, D193]. */
export type Gap = "first" | "input" | "steer" | "turn" | "part" | "step" | "stack";

export type Line =
  | { type: "setup"; id: string; gap: Gap; setup: NonNullable<Session["setup"]> }
  /** A finished answer's actions, after the turn's rows. */
  | { type: "marks"; id: string; gap: Gap; item: Extract<Item, { kind: "message" }>; turn: Turn | undefined }
  /** An item: `step` when it is one of an opened group's steps; `batch`, subagents started or cards put up together, its item first; `results`, how each of
   * several workers ended, one after another, its item first. */
  | { type: "item"; id: string; gap: Gap; item: Item; turn: Turn | undefined; step: boolean; actions?: boolean; batch?: Extract<Item, { kind: "childAgent" | "offer" }>[]; results?: TeamItem[]; /** Every picture its turn made, in one row. */ pictures?: Picture[]; /** The row a turn's pictures or mockup cards came under. */ over?: Line; /** What a turn's live card shows. */ used?: Used; /** The user's message with another right under it: its actions take no row of their own [D193]. */ under?: boolean }
  /**
   * A group row. `steps`: what it shows opened, in one capped box; `live`: its running step or thinking, drawn under its line;
   * `members`: every step it holds, which its words say [D755].
   */
  | { type: "group"; id: string; gap: Gap; item: Group; turn: Turn | undefined; open: boolean; steps: StepLine[]; live?: Item; members: Item[] }
  /** "Working for 12s" over a running turn's work, then each of its folds' ("Worked for 3m 4s"); `open` null: nothing to
   * fold; `toggleKey`: what a click toggles in the opened set; `drawn`: rows it folds that still show, by `n`; `waiting`: the latest, ended with no reply;
   * `parts`: over a block of several turns, what each folds, `turn` the last one's under the block's id. */
  | { type: "work"; id: string; gap: Gap; turn: Turn; work: Work | undefined; open: boolean | null; fold?: WorkFold; toggleKey?: string; drawn?: number[]; waiting?: boolean; parts?: readonly Part[] };

type GroupLine = Extract<Line, { type: "group" }>;
type WorkLine = Extract<Line, { type: "work" }>;
export type StepLine = Extract<Line, { type: "item" }>;

/** Set while a group opened as its block ran is open: it shows in its shut block, after that too, till the block is clicked. */
const insideKey = (turnId: string) => `inside:${workKey(turnId)}`;

/** The block a group is in, by its first turn. */
const blockAt = (line: GroupLine) => (line.turn ? headOf(line.turn) : line.item.turnId);

export function toggleLine(was: ReadonlySet<string>, key: string, lines: readonly Line[]): Set<string> {
  const next = new Set(was);
  const added = !next.delete(key) && Boolean(next.add(key));
  const line = lines.find((line) => line.type === "work" ? line.toggleKey === key : line.id === key);
  if (line?.type === "work") {
    next.delete(insideKey(line.turn.id));
    if (key.startsWith("shut:")) added ? next.delete(line.id) : next.add(line.id);
  } else if (line?.type === "group") {
    const head = blockAt(line);
    if (!isLive(line.turn) && !lines.some((other) => other.type === "work" && other.turn.id === head && blockOpen(other.turn))) return next;
    if (added) next.add(insideKey(head));
    else if (!lines.some((other) => other.type === "group" && blockAt(other) === head && next.has(other.id))) next.delete(insideKey(head));
  }
  return next;
}

/**
 * The opened set with these groups and work folds (`ids`, as `lines` has them) open: one shut away (a `shut:` toggle key,
 * a latest stopped turn's) by dropping that key, any other by adding its key, as a click would.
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

/** A drawn row's number in the session: a header's is its first folded row's; a turn's pictures and mockup cards, out of their place, have none. */
export const numberOf = (line: Line): number | undefined => (line.type === "work" ? (line.fold?.folded[0] ?? line.turn.workStart ?? undefined) : "item" in line && !("over" in line) ? line.item.n : undefined);

/** How a worker's run ended. */
const isResult = (item: Item): item is TeamItem => item.kind === "team" && item.word !== "started";

/** Brigadier's own words to the agent (a Resume, a carry-on): no row, as the old app's, only the work they start shows. */
const unsaid = (item: Item): item is Extract<Item, { kind: "message" }> & { origin: "system" } => item.kind === "message" && item.role === "user" && item.origin === "system";

const within = (n: number | undefined, [first, last]: [number, number]) => n !== undefined && n >= first && n <= last;

/** A row of a run that is a step itself: a thought or a worker's line only stands among them. */
export const isStep = (item: Item) => item.kind !== "reasoning" && item.kind !== "team" && item.kind !== "team_step";

export const running = (item: Item) => "progress" in item && (item.progress === "running" || item.progress === "pending");

/** A group's steps that show, thoughts only where they do. */
const stepsOf = (items: readonly Item[], at: number, span: [number, number], thoughts: boolean) => {
  const steps: Item[] = [];
  for (let next = at + 1; next < items.length && within(items[next]!.n, span); next++) if (!items[next]!.hidden && (thoughts || items[next]!.kind !== "reasoning")) steps.push(items[next]!);
  return steps;
};

/** The workers' results from `at` on, nothing else shown between: one line. */
function resultsFrom(items: readonly Item[], at: number): TeamItem[] {
  const run: TeamItem[] = [];
  for (const item of items.slice(at)) {
    if (item.hidden || item.kind === "reasoning" || unsaid(item)) continue;
    if (!isResult(item) || item.turnId !== items[at]!.turnId) break;
    run.push(item);
  }
  return run;
}

/** Whether the thread's last row already draws a live working indicator, so Thread shouldn't draw a second one. */
function tailLive(tail: Line | undefined, last: Turn | undefined, reconnectTurn: string | undefined): boolean {
  if (!tail) return false;
  if (tail.type === "setup") return tail.setup.state === "running";
  if (tail.type === "work" || tail.type === "marks") return false;
  if (tail.type === "group" && tail.item.seen) return Boolean(tail.live && running(tail.live));
  if (tail.type === "group") return Boolean(tail.live || (tail.item.run && tail.turn?.status === "running" && !tail.turn.quiet));
  const { item } = tail;
  // Its row stands still while they work.
  if (item.kind === "childAgent") return false;
  if ("over" in tail) return Boolean(tail.pictures?.some(running)) || tailLive(tail.over, last, reconnectTurn);
  if (running(item)) return true;
  if (item.kind === "reasoning" || (item.kind === "message" && item.role === "assistant")) return item.streaming === true;
  if (item.kind === "approval") return item.decision === null;
  if (item.kind === "question") return item.answer === null && !item.withdrawn;
  if (item.kind === "switch") return item.state === "switching";
  if (item.kind === "peer") return item.state === "sending" || (item.wait && item.state === "sent" && !item.waited);
  if (item.kind === "drawing") return item.rev === 0 && !item.failed;
  if (item.kind === "browser_handoff") return item.status === "waiting";
  if (item.kind === "notice" && "reason" in item && item.reason === "failed") return !item.resumed && reconnectTurn === item.turnId;
  return false;
}

/** Show activity until a step, a streaming reply or the session's own status takes over, and while an answered turn is held open. */
export function threadActivity(tail: Line | undefined, last: Turn | undefined, after: Session["after"], row?: { state?: string; holding?: boolean; optimizing?: boolean; reconnect?: { turn: string } | null }) {
  const working = last?.status === "running" || (last?.held === true && row?.holding === true);
  if (after != null || !working || last.quiet || tailLive(tail, last, row?.reconnect?.turn)) return null;
  return liveLine(row?.state, row?.optimizing);
}

/** `seen`: each work row's id and where in `out` it first is. */
type Walk = { items: readonly Item[]; out: Line[]; starts: number[]; counts: number[]; seen: Map<string, number>; held?: Held };

/** The rows on screen, by `n`, that a fold leaves where they are while the reader is among them; `open`: the opened set then; `used`: it left some. */
type Held = { rows: ReadonlySet<number | undefined>; open: ReadonlySet<string>; used: boolean };

/** Every row a line draws, by `n`. */
const rowsOf = (line: Line): (number | undefined)[] => (line.type === "item" ? [line.item, ...(line.batch ?? []), ...(line.results ?? [])].map((item) => item.n) : line.type === "group" ? [line.item.n] : []);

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
 * `reading`: the reader has scrolled up, so no row of the newest turns leaves the screen till they are back at the end.
 */
export function lineMaker() {
  let last: (Walk & { turns: ReadonlyMap<string, Turn>; work: ReadonlyMap<string, Work>; open: ReadonlySet<string>; latest: string | undefined; blocks: ReadonlyMap<string, Block> }) | null = null;
  const blocksOf = blockMaker();
  return (items: readonly Item[], turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, open: ReadonlySet<string>, hasNewer = false, reading = false): Line[] => {
    const latest = hasNewer ? undefined : latestTurn(items, turns);
    const blocks = blocksOf(turns, work);
    let from = 0;
    // The two newest turns' rows, and all of the newest block's.
    const header = last?.seen.get(workKey(last.blocks.get(last.latest ?? "")?.head ?? ""));
    const held: Held | undefined = reading && last ? { rows: new Set(last.out.slice(Math.min(last.counts.at(-2) ?? 0, header ?? Infinity)).flatMap(rowsOf)), open: last.open, used: last.held?.used ?? false } : undefined;
    // Back at the end, what was held folds.
    if (last && last.open === open && (reading || !last.held?.used)) {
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
          if (tid === undefined || was.turns.get(tid) !== turns.get(tid) || was.work.get(tid) !== work.get(tid) || was.blocks.get(tid)?.mode !== blocks.get(tid)?.mode) break;
          cap++;
        }
        at = cap;
      }
      // A newer turn shuts the one that was latest: it walks again from there, a stopped or failed block from its first turn.
      if (was.latest !== latest)
        for (const tid of [was.latest, latest]) {
          const block = blocks.get(tid ?? "");
          const k = tid === undefined ? -1 : was.starts.findIndex((start) => was.items[start]?.turnId === tid || (block?.fold?.openWhenLatest && blocks.get(was.items[start]?.turnId ?? "") === block));
          if (k >= 0) at = Math.min(at, k + 1);
        }
      if (at > 0) from = at - 1;
    }
    let walk: Walk = { items, out: [], starts: [], counts: [], seen: new Map(), held };
    if (last && from > 0) {
      const { out, starts, counts, seen } = last;
      const kept = counts[from]!;
      // Only the rows walked again are looked at, so a token never costs the whole thread.
      for (let at = kept; at < out.length; at++) if (seen.get(out[at]!.id) === at) seen.delete(out[at]!.id);
      walk = { items, out: out.slice(0, kept), starts: starts.slice(0, from), counts: counts.slice(0, from), seen, held };
    }
    lines(walk, from > 0 ? last!.starts[from]! : 0, turns, work, blocks, open, latest, hasNewer);
    last = { ...walk, turns, work, blocks, open, latest };
    return walk.out;
  };
}

/** What a header folds as the walk goes: its span, the rows in it that stay, and whether thoughts show (a settled fold opened). */
type Fold = { span: [number, number]; kept: readonly number[]; open: boolean; thoughts: boolean; drawn: number[] };

function lines({ items, out, starts, counts, seen, held }: Walk, from: number, turns: ReadonlyMap<string, Turn>, work: ReadonlyMap<string, Work>, blocks: ReadonlyMap<string, Block>, open: ReadonlySet<string>, latest: string | undefined, hasNewer: boolean): void {
  let fold: Fold | null = null;
  let group: { span: [number, number]; line: GroupLine } | null = null;
  let results: TeamItem[] = [];
  let before: Item | undefined;
  // A turn its agent woke for on its own, with no input: its header goes over its first step, reply or steer [D106, D118, D189].
  let woke: string | null = null;
  let marks: Extract<Line, { type: "marks" }> | null = null;
  // The turn walked: Rust's folds for it still to place, whether it has a header, and `out`'s length after its input (-1: none).
  let turn: Turn | undefined;
  let block: Block | undefined;
  let folds: readonly WorkFold[] = [];
  let next = 0;
  let headed = false;
  let input = -1;
  // The turn's pictures, in one row right above its reply, wherever they were made [f5].
  let pictures: Picture[] = [];
  let gathered = false;
  // The mockup cards put up since the user last spoke, under all the agent says of them, so its words before and after a draw stay apart: none till it has said it all,
  // which it has too once it works on after words of its own (`said`).
  let boards: Item[] = [];
  let said = false;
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
    const over = last.type === "item" && last.item.kind === "message" && last.item.role === "user" ? last.item : undefined;
    // A message right under another stacks with it, as in the CLI; a steer has the same space over and under it [D189, D193].
    if (item?.kind === "message" && item.role === "user") return over ? "stack" : item.steer ? "steer" : "input";
    if (over || !item) return over?.steer ? "steer" : "turn";
    const was = last.type === "work" ? last.turn.id : last.type === "setup" ? undefined : (blocks.get(last.item.turnId)?.head ?? last.item.turnId);
    if (was !== undefined && was !== (block?.head ?? item.turnId)) return "turn";
    return step ? "step" : "part";
  };
  // The turn's reply, still being written too.
  const reply = () => {
    let text = "";
    for (let at = starts.at(-1) ?? 0; items[at] && items[at]!.turnId === turn?.id; at++) {
      const item = items[at]!;
      if (!item.hidden && item.kind === "message" && item.role === "assistant" && (item.final || (isLive(turn) && at === items.length - 1))) text += `${item.text}\n\n`;
    }
    return text;
  };
  const together = () => {
    // Made after the reply, they come under it.
    if (!pictures.length || gathered) return;
    gathered = true;
    // One the reply shows itself is drawn there alone. shortcut: known by its file's name, which the CLI makes up; a copy saved under another name still shows twice.
    const shown = new Set(shownPictures(reply()).map(baseName));
    pictures = pictures.filter((picture) => !(picture.progress === "done" && picture.name && shown.has(picture.name)));
    if (!pictures.length) return;
    push({ type: "item", id: `${pictures[0]!.turnId}:pictures`, gap: gap(pictures[0]!, false), item: pictures[0]!, turn, step: false, pictures, over: out.at(-1) });
  };
  const cards = () => {
    const over = out.at(-1);
    for (const item of boards) push({ type: "item", id: item.id, gap: gap(item, false), item, turn, step: false, over });
    boards = [];
  };
  const under = () => {
    end();
    cards();
  };
  const header = (turn: Turn, id: string, at: Item | undefined, rest: Partial<Extract<Line, { type: "work" }>>) => {
    const drawn: number[] = [];
    push({ type: "work", id: seen.has(id) ? `${id}:${at?.id ?? out.length}` : id, gap: gap(null, false), turn, work: undefined, open: null, drawn, ...rest });
    headed = true;
    return drawn;
  };
  // A settled fold, nothing to open when it folds nothing (an empty span): shut unless opened, but a stopped or failed turn's open while it's the latest, shut by a click [D99].
  const place = (turn: Turn, done: Work | undefined, each: WorkFold, at?: Item) => {
    if (block) return enter(block, each);
    const id = seen.has(each.id) ? `${each.id}:${at?.id ?? out.length}` : each.id;
    const shown = Boolean(each.openWhenLatest && turn.id === latest);
    const toggleKey = shown ? shutKey(turn.id) : id;
    const opened = shown ? !open.has(toggleKey) : open.has(toggleKey);
    const drawn = header(turn, id, at, { work: done, fold: each, open: each.folded[1] < each.folded[0] ? null : opened, toggleKey, waiting: each.waits && turn.id === latest });
    fold = { span: each.folded, kept: each.kept ?? [], open: opened, thoughts: opened, drawn };
  };
  // A block's one header: over its first turn's work, then where that stands as its later turns go (`from`: the turn walked's first row).
  const top = (block: Block, from = Infinity): WorkLine => {
    const at = seen.get(workKey(block.head));
    const was = at === undefined ? undefined : (out[at] as WorkLine);
    // Shut, it is always a new line: what it holds changed.
    if (was?.turn === block.turn && was.open !== false) return was;
    const line: WorkLine = { type: "work", gap: was?.gap ?? gap(null, false), ...headerOf(block, open, latest), drawn: was?.drawn?.filter((n) => n < from) ?? [] };
    if (at === undefined) push(line);
    else out[at] = line;
    return line;
  };
  const enter = (block: Block, each: WorkFold) => {
    const at = seen.get(workKey(block.head));
    const line = at === undefined ? top(block) : (out[at] as WorkLine);
    const opened = line.open !== false;
    // Open, it draws every row, each earlier run one line.
    fold = opened && block.open ? null : { span: each.folded, kept: each.kept ?? [], open: opened, thoughts: opened, drawn: line.drawn! };
  };
  // The turn's end: a fold with no row of its own (an empty span) goes last, as a live turn's header till its first row;
  // a turn stopped or failed before any output, or with actions turned down and no fold, still says so under its input.
  const finish = () => {
    const done = turn && !isLive(turn) ? work.get(turn.id) : undefined;
    together();
    if (turn && (done || block)) while (next < folds.length) place(turn, done, folds[next++]!);
    else if (turn && !headed && (isLive(turn) ? !turn.quiet && turn.workStart != null && !seen.has(workKey(turn.id)) : input >= 0 && out.length === input && (turn.status !== "done" || turn.denied))) header(turn, workKey(turn.id), undefined, {});
    if (turn && block && !isLive(turn) && (turn.status !== "done" || turn.denied) && !seen.has(workKey(block.head))) top(block);
    (turn?.status === "running" ? end : under)();
  };

  for (let at = from; at < items.length; at++) {
    const item = items[at]!;
    if (item.hidden) continue;
    // Each turn starts the walk afresh, so an update walks again from its turn alone.
    if (!before || item.turnId !== before.turnId) {
      finish();
      fold = null;
      group = null;
      results = [];
      starts.push(at);
      counts.push(out.length);
      turn = turns.get(item.turnId);
      const done = turn && work.get(turn.id);
      block = turn && blocks.get(turn.id);
      if (block && seen.has(workKey(block.head))) top(block, item.n);
      folds = block ? block.folds.get(turn!.id)! : turn && done ? foldsOf(turn, done, workKey(turn.id)) : [];
      next = 0;
      headed = false;
      input = -1;
      [pictures, boards, gathered, said] = [[], [], false, false];
      woke = opens(item) ? null : item.turnId;
    } else if (item.kind === "message" && item.role === "user" && !unsaid(item) && (boards.length || opens(item))) under();
    // With no opening message drawn (a Resume's), the header goes over its first row even when that's a steer, so the steer sits in the block [D189].
    const wakes = woke === item.turnId && (works(item) || (item.kind === "message" && item.steer === true));
    if (wakes) woke = null;
    // A turn held open for its subagents draws as running: one block, never folded till it ends [D118].
    const live = isLive(turn);
    const done = turn && !live ? work.get(turn.id) : undefined;
    const n = item.n;
    if (turn && (done || block)) {
      // Each fold's header over its first row, a thought too; a steer starts the next ("Continued for").
      while (n !== undefined && next < folds.length && n >= folds[next]!.folded[0]) place(turn, done, folds[next++]!, item);
    } else if (turn && live && !turn.quiet && turn.workStart !== undefined) {
      // Rust says where the live header sits, after what woke the turn, so it never moves as work comes [D85, D93].
      if (!headed && turn.workStart !== null && n !== undefined && n >= turn.workStart) {
        // Open while it works, folding once it ends; shut by a click, only what Rust keeps shows [D93].
        const opened = turn.liveFolds ? !open.has(shutKey(turn.id)) : null;
        const drawn = header(turn, workKey(turn.id), item, { open: opened, toggleKey: shutKey(turn.id) });
        fold = opened === false ? { span: [turn.workStart, Number.MAX_SAFE_INTEGER], kept: turn.kept ?? [], open: false, thoughts: false, drawn } : null;
      }
    } else if (turn?.stopping && turn.workStart !== undefined) {
      // The user's Stop drawn before Rust's folds come: the same header, stopped, opened.
      if (!headed && turn.workStart !== null && n !== undefined && n >= turn.workStart) header(turn, workKey(turn.id), item, {});
    } else if (turn && live && !turn.quiet) {
      // A Rust that doesn't say where (old-folds.ts): over the first row after the input once the turn did real work.
      if ((wakes || (opens(before) && before!.turnId === item.turnId)) && worked(items, at, turn.id, turn.kept)) header(turn, workKey(turn.id), item, {});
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

    if (item.kind === "board") said = false;
    else if (item.kind === "message" && item.role === "assistant") said = true;
    else if (live && said && boards.length && works(item)) cards();

    // Shut, it still shows a group the user opened as it ran, and what the reader has on screen till they click its header.
    let stays = false;
    if (fold && !fold.open && !fold.kept.includes(n!)) {
      const head = block?.head ?? item.turnId;
      const reads = held?.rows.has(n!) && [workKey(head), shutKey(head)].every((key) => held.open.has(key) === open.has(key));
      if (held && reads) held.used = true;
      stays = reads || (item.kind === "group" && open.has(item.id) && open.has(insideKey(head)));
      if (!stays && !(group && within(n, group.span))) continue;
      fold.drawn.push(n!);
    }
    // On the line of the first result of its run.
    if (isResult(item) && results.includes(item)) continue;
    if (group && within(item.n, group.span)) {
      // A running step is its group's line until it ends, and the run's latest thought while nothing runs: it never
      // shows apart and moves [D173, D227, D230]. A thought once the run went on is one of its lines [D752].
      if (live && (running(item) || (group.line.item.run && item.kind === "reasoning"))) {
        group.line.live = item;
        continue;
      }
      if (group.line.live?.kind === "reasoning") group.line.live = undefined;
      if (item.kind === "reasoning" && !thoughts) continue;
      const { open: opened, steps } = group.line;
      // A worker that waits on the user shows over its run's closed line, which stays last.
      if (live && !opened && item.kind === "team" && turn?.kept?.includes(n!)) {
        out.splice(out.indexOf(group.line), 0, { type: "item", id: item.id, gap: group.line.gap, item, turn, step: false });
        group.line.gap = "part";
        continue;
      }
      const last = steps.at(-1);
      // Workers that ended one after another are one step, as they are one row.
      if (opened && isResult(item) && last && isResult(last.item)) steps[steps.length - 1] = { ...last, results: [...(last.results ?? [last.item]), item] };
      else if (opened) steps.push({ type: "item", id: item.id, gap: "step", item, turn, step: true });
      continue;
    }
    group = null;
    if (item.kind === "image") {
      pictures.push(item);
      continue;
    }
    if (item.kind === "board") {
      boards.push(item);
      continue;
    }
    if (item.kind === "reasoning" && !thoughts) continue;
    // What came after the reply follows it, so the reply's actions stay directly under it [D204]; the user's press on a mockup, the cards too.
    if (item.kind === "board_line" && !item.name) under(); else if (item.after) end();
    if (item.kind === "group") {
      // Every run of steps between the agent's words, one step or many, is one group line, the same live,
      // ended, stopped, resumed or reloaded: one line saying what its steps did [D697, D755].
      const members = stepsOf(items, at, item.span, thoughts);
      // A run that ended with one step is that step's own row: nothing to sum up [D762]. Thoughts and workers' lines
      // alone are each their own row, by their own words, never a bare "Thought" [D172]; so are workers' lines a live run starts with.
      const bare = !members.some(isStep);
      if (live && item.run ? bare && members.length > 0 : bare || (members.length === 1 && !item.seen && !running(members[0]!) && !stays)) continue;
      const line: GroupLine = { type: "group", id: item.id, gap: gap(item, false), item, turn, open: open.has(item.id), steps: [], members };
      push(line);
      group = { span: item.span, line };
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
    // An open block's reply isn't its answer yet; shut, only its last one is.
    if (item.kind === "message" && item.role === "assistant" && item.final && !(block && (block.open || items.slice(at + 1).some((later) => later.kind === "message" && later.final && blocks.get(later.turnId) === block)))) {
      marks = { type: "marks", id: `${item.id}:marks`, gap: "step", item, turn };
    }
    // Over the reply, still being written too.
    if (item.kind === "message" && item.role === "assistant" && (item.final || (live && at === items.length - 1))) together();
    // The CLI's subagents started one after another are one row [D103]; so are setup cards.
    const last = out.at(-1);
    if ((item.kind === "childAgent" || item.kind === "offer") && last?.type === "item" && last.item.kind === item.kind && last.item.turnId === item.turnId) {
      last.batch = [...(last.batch ?? [last.item as typeof item]), item];
      continue;
    }
    if (isResult(item)) results = resultsFrom(items, at);
    const used = item.kind === "live" ? usedBy(items, starts.at(-1)!, at) : undefined;
    if (used && !used.steps.length) continue;
    const space = gap(item, false);
    // A copy, not a change: an earlier walk's line may be kept as it was.
    if (space === "stack") out[out.length - 1] = { ...(out.at(-1) as StepLine), under: true };
    push({ type: "item", id: item.id, gap: space, item, turn, step: false, used, ...(isResult(item) && results.length > 1 ? { results } : {}) });
    if (opens(item)) input = out.length;
  }
  finish();
  // A turn just begun with no row at all, not even what woke it: its header is there already.
  const newest = hasNewer ? undefined : [...turns.values()].at(-1);
  if (newest && newest !== turn) {
    block = blocks.get(newest.id);
    if (block && seen.has(workKey(block.head))) top(block);
    if (!isLive(newest)) return;
    [turn, folds, next, headed] = [newest, block?.folds.get(newest.id) ?? [], 0, false];
    finish();
  }
}
