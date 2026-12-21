// The thread's work as blocks: the steps between two replies are one row, on the lines lines.ts makes.
import { type Gap, type Line, type StepLine, threadActivity } from "./lines";
import type { TeamItem } from "./team-words";
import type { FoldKind, Item, Session, StepKind, Turn } from "./thread";
import { groupRowMeta } from "./thread-rows";
import { duration, ORDER } from "./words";

export type BlockLine = {
  type: "block";
  id: string;
  gap: Gap;
  turn: Turn | undefined;
  /** In order: its steps, the thoughts and the words between them. */
  steps: StepLine[];
  /** Its turn still works in it: closed, it shows its newest steps. */
  live: boolean;
  ms?: number;
  kind?: FoldKind;
  denied?: number;
};
/** A row a thread draws. */
export type Row = Exclude<Line, { type: "group" | "marks" }> | BlockLine;

/** What the line maker takes for the opened set: every fold and group open, none shut, since blocks do the folding. */
export const EVERYTHING = { has: (key: string) => !key.startsWith("shut:") } as ReadonlySet<string>;

type Thought = Extract<Item, { kind: "reasoning" }>;
type Draft = { at: number; steps: StepLine[] };

const STEP_KINDS: ReadonlySet<Item["kind"]> = new Set(["tool", "fileChange", "childAgent", "team", "team_step", "approval", "compaction", "unknown"]);
/** Steps, not thoughts nor words. */
export const isStep = ({ item }: { item: Item }) => STEP_KINDS.has(item.kind);
const within = (n: number | undefined, [first, last]: [number, number]) => n !== undefined && n >= first && n <= last;
const inOrder = (a: StepLine, b: StepLine) => (a.item.n ?? 0) - (b.item.n ?? 0);
const turnOf = (line: Line) => (line.type === "setup" ? undefined : line.type === "work" ? line.turn.id : line.item.turnId);
const foldable = (line: Row): line is StepLine => line.type === "item" && line.item.kind === "message";

const TOGETHER_MS = 2000;
const joined = new WeakMap<Item, { first: Item; both: TeamItem }>();
/** Two workers that finished within 2 seconds of each other share one result line. */
function together(first: Item | undefined, next: Item): TeamItem | null {
  if (first?.kind !== "team" || next.kind !== "team" || first.word !== "finished" || next.word !== "finished") return null;
  const known = joined.get(next);
  if (known?.first === first) return known.both;
  const [a, b] = [first as TeamItem, next as TeamItem];
  const [endA, endB] = [a, b].map(({ runs }) => Math.max(...Object.values(runs ?? {}).map((run) => run.to))) as [number, number];
  if (!(Math.abs(endA - endB) <= TOGETHER_MS) || a.workers.some((id) => b.workers.includes(id))) return null;
  const both: TeamItem = { ...a, workers: [...a.workers, ...b.workers], runs: { ...a.runs, ...b.runs } };
  joined.set(next, { first, both });
  return both;
}

const sameSteps = (a: readonly StepLine[], b: readonly StepLine[]) =>
  a.length === b.length && a.every((step, at) => step.item === b[at]!.item && step.batch?.length === b[at]!.batch?.length && (step.batch ?? []).every((each, k) => each === b[at]!.batch![k]));

/**
 * One turn's rows. Only a reply, a message of the user's or a question to them ends a block; words that no step
 * follows are rows of their own, and anything else that stays in view sits under the block its turn goes on in.
 */
function walk(part: readonly Line[], thoughts: Thought[], out: Row[], blocks: Map<string, BlockLine>): void {
  const turn = part.map((line) => ("turn" in line ? line.turn : undefined)).find(Boolean);
  const live = (turn?.status === "running" || turn?.held === true) && !turn.quiet;
  const folds = part.flatMap((line) => (line.type === "work" && line.fold ? [line.fold] : []));
  const start = out.length;
  const drafts: Draft[] = [];
  let block: Draft | null = null;
  let beside: Row[] = [];
  const push = (row: Row) => void out.push(out.length === 0 && row.gap !== "first" ? { ...row, gap: "first" } : row);
  const thoughtsTo = (n: number): StepLine[] => {
    const end = thoughts.findIndex((each) => (each.n ?? 0) >= n);
    return thoughts.splice(0, end < 0 ? thoughts.length : end).map((item) => ({ type: "item", id: item.id, gap: "step", item, turn, step: true }));
  };
  const close = (n: number) => {
    if (!block) return;
    block.steps.push(...thoughtsTo(n));
    beside.forEach(push);
    [block, beside] = [null, []];
  };
  const row = (line: Row) => (block ? void beside.push(line) : push(line));
  const step = (item: Item, batch?: StepLine["batch"]) => {
    if (!block) {
      block = { at: out.length, steps: [] };
      drafts.push(block);
      push({ type: "block", id: "", gap: "part", turn, steps: [], live: false });
    }
    // The words said since the last step are the block's once its work goes on.
    block.steps.push(...[...beside.filter(foldable), ...thoughtsTo(item.n ?? 0)].sort(inOrder));
    beside = beside.filter((line) => !foldable(line));
    const before = block.steps.at(-1);
    const both = together(before?.item, item);
    if (both) block.steps[block.steps.length - 1] = { ...before!, item: both };
    else block.steps.push({ type: "item", id: item.id, gap: "step", item, turn, step: true, batch });
  };
  for (const line of part) {
    if (line.type === "group") {
      for (const member of line.members) if (member.kind !== "reasoning") step(member);
    } else if (line.type === "marks") {
      const at = out.findIndex((each, index) => index >= start && each.type === "item" && each.item === line.item);
      if (at >= 0) out[at] = { ...(out[at] as StepLine), actions: true };
    } else if (line.type === "work") {
      // A turn that ended before any step says so itself; every other header's words are its block's.
      if (!live && (line.fold ? line.fold.kind === "stopped" || line.fold.kind === "failed" : line.open === null)) row({ ...line, open: null });
    } else if (line.type === "setup") push(line);
    else {
      const { item } = line;
      const { n } = item;
      const result = item.kind === "team" && item.word !== "started";
      if (item.kind === "reasoning") continue;
      if (item.kind === "message" || item.kind === "question") {
        const kept = turn?.kept?.includes(n!) || folds.some((fold) => fold.kept?.includes(n!)) || (folds.length > 0 && !folds.some((fold) => within(n, fold.folded)));
        const words = item.kind === "message" && item.role === "assistant" && !item.final && !kept;
        if (!words) close(n ?? Infinity);
        row(line);
      } else if (!STEP_KINDS.has(item.kind) || (item.kind === "approval" && item.decision === null)) row(line);
      else if (result && !block) {
        const last = out.length > start ? out.at(-1) : undefined;
        const both = last?.type === "item" ? together(last.item, item) : null;
        if (both) out[out.length - 1] = { ...(last as StepLine), item: both };
        else push(line);
      } else step(item, line.batch);
    }
  }
  const going = block as Draft | null;
  close(Infinity);
  for (const draft of drafts) {
    const first = draft.steps.find(isStep)!.item;
    const fold = folds.find((each) => within(first.n, each.folded));
    const mine = drafts.filter((each) => fold && within(each.steps.find(isStep)!.item.n, fold.folded));
    const says = fold && (mine.length === 1 || (fold.kind !== "work" && fold.kind !== "continued" && mine.at(-1) === draft)) ? fold : undefined;
    const id = `block:${first.id}`;
    const now: BlockLine = { type: "block", id, gap: out[draft.at]!.gap, turn, steps: draft.steps, live: live && draft === going, ms: says?.ms, kind: says?.kind, denied: says?.denied };
    const was = blocks.get(id);
    const same = was && was.gap === now.gap && was.turn === turn && was.live === now.live && was.ms === now.ms && was.kind === now.kind && was.denied === now.denied && sameSteps(was.steps, now.steps);
    if (!same) blocks.set(id, now);
    out[draft.at] = same ? was : now;
  }
  // The end of a fold with a block is the block's to say.
  if (drafts.length > 0)
    for (let at = out.length - 1; at >= start; at--) {
      const line = out[at]!;
      if (line.type === "work" && (!line.fold || drafts.some((draft) => within(draft.steps.find(isStep)!.item.n, line.fold!.folded)))) out.splice(at, 1);
    }
}

/** A function giving the rows to draw from the lines, walking again only from the turn where they first differ from last time. */
export function blockMaker() {
  const blocks = new Map<string, BlockLine>();
  let last: { lines: readonly Line[]; out: Row[]; starts: { line: number; row: number }[] } = { lines: [], out: [], starts: [] };
  return (lines: readonly Line[], items: readonly Item[]): Row[] => {
    if (last.lines === lines) return last.out;
    let same = 0;
    while (same < lines.length && lines[same] === last.lines[same]) same++;
    const starts = last.starts.slice(0, Math.max(0, last.starts.filter(({ line }) => line < same).length - 1));
    const from = last.starts[starts.length] ?? { line: 0, row: 0 };
    const out = last.out.slice(0, from.row);
    const thoughts = new Map<string, Thought[]>();
    for (const item of items)
      if (item.kind === "reasoning" && !item.hidden && !item.streaming && (item.heading || item.text.trim())) thoughts.get(item.turnId)?.push(item) ?? thoughts.set(item.turnId, [item]);
    for (let at = from.line; at < lines.length; ) {
      const id = turnOf(lines[at]!);
      let end = at + 1;
      while (end < lines.length && (lines[end]!.type === "setup" || turnOf(lines[end]!) === id)) end++;
      starts.push({ line: at, row: out.length });
      walk(lines.slice(at, end), thoughts.get(id ?? "") ?? [], out, blocks);
      at = end;
    }
    last = { lines, out, starts };
    return out;
  };
}

/** How many of its newest steps a running block shows while no one opened or shut it. */
const TAIL = 3;
/** The steps a block shows: all once opened, none once shut, and its newest while it runs untouched. */
export function shownSteps(block: BlockLine, open: boolean | undefined): StepLine[] {
  if (open !== undefined || !block.live) return open ? block.steps : [];
  return block.steps.filter(({ item }) => item.kind !== "reasoning").slice(-TAIL);
}

/** The one step a block is, drawn as that step alone; none when it has more to say, as a stop does. */
export function loneStep(block: BlockLine): StepLine | undefined {
  const [only, ...more] = block.steps.filter(({ item }) => item.kind !== "reasoning");
  // A start line says "finished" in place once its worker is over, the same words as the result line under the reply: folded, they show once.
  const start = only?.item.kind === "team" && only.item.word === "started";
  return more.length > 0 || start || block.denied || block.kind === "stopped" || block.kind === "failed" ? undefined : only;
}

/** "Read 3 files, searched 2 times, ran a command": what a block did, and its first kind's icon. */
export function blockWords(block: BlockLine): { words: string; kind: StepKind | undefined; mcp: boolean } {
  const items = block.steps.filter(isStep).flatMap((step): Item[] => step.batch ?? [step.item]);
  const { kind, mcp, words: used } = groupRowMeta(items.filter((item) => item.kind === "tool" && (item.step === "skill" || Boolean(item.server))));
  const count: Partial<Record<StepKind, number>> = {};
  const files = new Set<string>();
  const [told, started] = [new Set<string>(), new Set<string>()];
  let searching = false;
  for (const item of items) {
    if (item.kind === "team_step" && item.type === "messaged") item.workers.forEach((id) => told.add(id));
    if (item.kind === "team" && item.word === "started") item.workers.forEach((id) => started.add(id));
    const step = item.kind === "fileChange" ? "edit" : item.kind === "childAgent" ? "agent" : item.kind === "tool" && item.step !== "skill" && !item.server ? (item.step ?? "other") : null;
    if (!step) continue;
    count[step] = (count[step] ?? 0) + 1;
    if (item.kind === "fileChange") for (const change of item.changes) files.add(change.path);
    if (item.kind === "tool" && step === "edit") files.add(item.input);
    searching ||= item.kind === "tool" && step === "search" && item.progress === "running";
  }
  const some = (n: number | undefined, one: string, many: string) => (n ? (n === 1 ? `a ${one}` : `${n} ${many}`) : "");
  const said = (verb: string, what: string) => what && `${verb} ${what}`;
  const parts = [
    used !== "Thought" && used.charAt(0).toLowerCase() + used.slice(1),
    said("edited", some(count.edit && (files.size || count.edit), "file", "files")),
    said("read", some(count.read, "file", "files")),
    count.search && (count.search > 1 ? `searched ${count.search} times` : searching ? "searching" : "searched"),
    count.list && "listed files",
    said("ran", some(count.run, "command", "commands")),
    count.web && "searched the web",
    said("ran", some(count.agent, "subagent", "subagents")),
    said("called", some(count.other, "tool", "tools")),
    said("messaged", some(told.size, "worker", "workers")),
  ].filter(Boolean);
  const words = parts.join(", ") || said("started", some(started.size, "worker", "workers")) || "worked";
  if (items.some((item) => item.kind === "team" || item.kind === "team_step")) count.agent ??= 1;
  const first = ORDER.find((each) => count[each] || each === kind);
  return { words: words.charAt(0).toUpperCase() + words.slice(1), kind: first, mcp: mcp && first === "other" && !count.other };
}

/** The quieter words after those: how many steps a running block has past the `shown` ones, then how it ended and what was denied. */
export function blockMore(block: BlockLine, shown: number): string {
  const count = block.steps.filter(isStep).length;
  if (block.live) return count > shown ? ` · ${count} steps` : "";
  const ended = block.kind === "stopped" || block.kind === "failed" ? `, ${block.kind}${block.ms === undefined ? "" : ` after ${duration(block.ms)}`}` : block.ms === undefined ? "" : `, ${duration(block.ms)}`;
  return `${ended}${block.denied ? ` · ${block.denied} denied` : ""}`;
}

/**
 * What the one line under all of a thread's rows says: the lead's work and its clock (`still` while it waits on the
 * user), or, while the lead is idle, the workers or subagents it `waits` on. None where a row or the session's own
 * status line says it.
 */
export function bottomLine(tail: Row | undefined, last: Turn | undefined, after: Session["after"], row: Parameters<typeof threadActivity>[3], waits: boolean): "starting" | "working" | "still" | "waits" | null {
  if (after != null) return null;
  if (last && !last.quiet && (last.status === "running" || (last.held && !waits))) {
    // A switch or a reconnect under way says so in its own row; no step does, so the clock never leaves.
    const own = tail?.type === "item" && (tail.item.kind === "switch" || tail.item.kind === "notice") ? tail : undefined;
    const now = threadActivity(own, last, after, row);
    if (now) return now === "starting" ? now : "working";
    return row?.state === "waiting_answer" || row?.state === "sign_in" ? "still" : null;
  }
  return waits ? "waits" : null;
}

/** "Waiting on 2 workers". */
export const waitingOn = (count: number, one: "worker" | "subagent") => `Waiting on ${count} ${one}${count === 1 ? "" : "s"}`;

const read = new WeakMap<BlockLine, Map<boolean | undefined, Line>>();
/** A block as find and the rail read the thread's rows: its lone step, or a group open or closed over what it doesn't show. */
export function asLine(row: Row, open: boolean | undefined): Line {
  if (row.type !== "block") return row;
  const known = read.get(row) ?? new Map<boolean | undefined, Line>();
  read.set(row, known);
  let line = known.get(open);
  if (line) return line;
  const { id, gap, turn, steps } = row;
  const only = loneStep(row);
  const shown = new Set(shownSteps(row, open));
  const each = steps.flatMap((step) => step.batch?.map((item): StepLine => ({ ...step, id: item.id, item, batch: undefined })) ?? [step]);
  line = only
    ? { ...only, id, gap }
    : {
        type: "group",
        id,
        gap,
        turn,
        open: open === true,
        steps: open ? each : [],
        members: steps.flatMap((step) => (shown.has(step) ? [] : (step.batch ?? [step.item]))),
        item: { id, turnId: turn?.id ?? "", kind: "group", steps: [], span: [steps[0]!.item.n ?? 0, steps.at(-1)!.item.n ?? 0] },
      };
  known.set(open, line);
  return line;
}
