// What the thread's rows say and do in both apps, each drawing them its own way [D58]: the desktop's
// components/thread/* and the phone's thread/rows/*.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Draft } from "./draft";
import type { Raise } from "./offer-state";
import { accountId, maskEmails, type SwitchAgent } from "./accounts";
import { headOf, isLive } from "./blocks";
import { type Group, isStep, type Line, running, type StepLine } from "./lines";
import { stepTitle, type Surface } from "./live-work";
import { retryWords } from "./rows";
import { type RewindOutcome, rewindOutcome } from "./session/rewind";
import { failure, type Runner } from "./session/run";
import { type liveLine, STATUS_LINES, workingWord } from "./session/turn";
import { store } from "./store";
import type { FileChange, Item, Progress, Session, StepKind, Turn } from "./thread";
import { actionWords, countedWords, FILE_VERBS, groupWords, ORDER, toolFix, toolObject, type ToolFix, VERBS } from "./words";

/**
 * The time, to the second; it ticks only while `live`, on one timer shared by every live time. Each app pauses it while
 * nobody sees it (`pauseClock`), so nothing is drawn again each second behind their back; back, it's right at once.
 */
let second = Date.now();
let hidden = false;
const ticking = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const beat = () => {
  second = Date.now();
  for (const each of ticking) each();
};
function wind() {
  const runs = !hidden && ticking.size > 0;
  if (runs === (timer !== undefined)) return;
  if (!runs) return (clearInterval(timer), (timer = undefined));
  beat();
  timer = setInterval(beat, 1000);
}
export const pauseClock = (off: boolean) => ((hidden = off), wind());
function subscribe(listener: () => void) {
  ticking.add(listener);
  wind();
  return () => (ticking.delete(listener), wind());
}
const still = () => () => {};
const read = () => second;
export function useSecond(live: boolean): number {
  return useSyncExternalStore(live ? subscribe : still, read);
}

/** A command by what its agent said it does, after the kind's verb: "Read: the last lines", or "Read the last lines" when what it said opens with that verb. */
export function saidStep(kind: StepKind, description: string): { verbs: [string, string, string]; said: string } {
  const verbs = VERBS[kind] ?? VERBS.other;
  const words = verbs.map((verb) => verb.split(" ", 1)[0]!) as [string, string, string];
  const [first = "", ...rest] = description.split(" ");
  const again = rest.length > 0 && words.some((word) => word.toLowerCase() === first.toLowerCase());
  return again ? { verbs: words, said: rest.join(" ") } : { verbs: verbs.map((verb) => `${verb}:`) as [string, string, string], said: description };
}

/**
 * One tool call's words: "Ran pnpm test", "Reading blocks.ts", by its kind. A failed tool reads "— failed"; a stopped
 * one "Stopped …"; a queued one "Waiting to run …"; one of an opened group's commands its line alone [D95].
 */
export function toolRowWords({ kind = "other", name, input, progress, line, bare = false, server, description, uses }: { kind?: StepKind; name: string; input: string; progress: Progress; line?: string | null; bare?: boolean; server?: string | null; description?: string; uses?: Extract<Item, { kind: "tool" }>["uses"] }) {
  const command = kind === "run" || Boolean(line);
  const object = toolObject(kind, name, input, server);
  const live = progress === "running" || progress === "pending";
  // Work on screen reads by what it did there, never by its command.
  if (uses) return { command, skill: false, object, live, verb: stepTitle({ uses, description, progress }, live), what: null, shimmer: progress === "running" };
  // A newer Mac's kind reads as any other tool.
  const { verbs: [doing, done, waiting], said: shown } = command && description ? saidStep(kind, description) : { verbs: VERBS[kind] ?? VERBS.other, said: object };
  const [verb, what]: [string, string | null] =
    progress === "running" && server
      ? [`${object}:`, actionWords(name)]
      : progress === "pending"
        ? [`Waiting to ${waiting}`, shown]
        : progress === "cancelled"
          ? [command && description ? "Stopped:" : "Stopped", command ? description || object : `${doing.toLowerCase()} ${object}`]
          : bare && command
            ? [line || object, null]
            : [live ? doing : done, progress === "failed" && !command ? `${object} — failed` : shown];
  return { command, skill: kind === "skill", object, live, verb, what, shimmer: progress === "running" };
}

/** A diff past this many lines isn't drawn. */
export const MAX_DIFF_LINES = 5000;

export const fileName = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** One changed file's words: "Edited blocks.ts", "Waiting to edit …", "Rejected …", "— failed". */
export function fileChangeRowWords(change: FileChange, progress: Progress) {
  const live = progress === "running" || progress === "pending";
  const name = fileName(change.path);
  // A newer Mac's change reads as an edit.
  const [doing, done, waiting] = FILE_VERBS[change.change] ?? FILE_VERBS.modified;
  const object = change.change === "renamed" && change.from ? `${fileName(change.from)} to ${name}` : name;
  const [verb, what] = progress === "pending" ? [`Waiting to ${waiting}`, object] : progress === "cancelled" ? ["Rejected", name] : [live ? doing : done, progress === "failed" ? `${object} — failed` : object];
  return { live, name, verb, what, shimmer: progress === "running" };
}

/** A diff's lines to draw, or why there are none: "No changes", "Contents deleted", "Diff too large to preview". */
export function diffShown(change: FileChange, text: string) {
  const diff = text.replace(/\n$/, "");
  const count = diff ? diff.split("\n", MAX_DIFF_LINES + 1).length : 0;
  const empty = count === 0 ? (change.change === "deleted" ? "Contents deleted" : "No changes") : count > MAX_DIFF_LINES ? "Diff too large to preview" : null;
  return { diff, count, empty };
}

/** A run of steps' row: its words, `live` while they shimmer; its icon by `kind` (none: a thought's), `mcp` or what on screen it `uses`, or Brigadier's `mark` while the agent thinks; `counts`: its object counts up in place; `wait`: it has no step yet, so it doesn't open. */
export type GroupMeta = { verb: string; what?: string | null; kind?: StepKind; mcp?: boolean; uses?: Surface; mark?: boolean; counts?: boolean; wait?: boolean; live: boolean };

/** What steps did, the first kind's icon; only MCP tools the MCP glyph [D666, D697]. */
function summary(members: readonly Item[], live: boolean): GroupMeta {
  const steps = members.filter(isStep);
  const first = steps[0]?.kind === "tool" ? steps[0] : undefined;
  const uses = steps.every((m) => m.kind === "tool" && m.uses?.surface === first?.uses?.surface) ? first?.uses?.surface : undefined;
  const kinds = members.map((m): StepKind | null => (m.kind === "fileChange" ? "edit" : m.kind === "childAgent" ? "agent" : m.kind === "tool" ? (m.step ?? "other") : null));
  const kind = ORDER.find((k) => kinds.includes(k));
  const mcp = kind === "other" && members.every((m) => m.kind !== "tool" || Boolean(m.server));
  return { verb: steps.length === 1 && first?.uses ? stepTitle(first) : groupWords(members), kind, mcp, uses, live };
}

/** Words stay at least this long, and a step that runs this long says its own. */
const MOMENT = 1000;

/** What a step acts on, to count: a file or a query once, a command or tool call each time. */
const actedOn = (item: Item, kind: StepKind, server?: string | null): string[] => {
  if (item.kind === "fileChange") return kind === "edit" ? item.changes.map((change) => change.path) : [];
  if (item.kind !== "tool" || (item.step ?? "other") !== kind || (item.server ?? null) !== (server ?? null)) return [];
  return [kind === "run" || kind === "other" ? item.id : item.input];
};

/**
 * A step as it runs, its words held after it ends till the next one's. A quick one counts with the run's others of its
 * kind, "Reading 4 files"; a lone one, or one that takes a moment (`slow`), says its own; a skill, its own steps'.
 */
function doing(item: Item, members: readonly Item[], slow: string | undefined): GroupMeta {
  const inner = item.kind === "tool" ? (item.log?.findLast((step) => running(step) && !blank(step)) ?? item.log?.findLast((step) => !blank(step))) : undefined;
  if (item.kind === "tool" && inner) return doing(inner, item.log!, slow);
  const tool = item.kind === "tool" ? item : undefined;
  const change = item.kind === "fileChange" ? item.changes.at(-1) : undefined;
  if (!tool && !change) return summary([item], true);
  const kind = tool ? (tool.step ?? "other") : "edit";
  const icon = { kind, mcp: Boolean(tool?.server) };
  const long = slow === item.id || (tool?.startedAt && tool.endedAt ? tool.endedAt - tool.startedAt >= MOMENT : false);
  const count = new Set(members.flatMap((member) => actedOn(member, kind, tool?.server))).size;
  const pending = "progress" in item && item.progress === "pending";
  const counted = count > 1 && !long && !pending && countedWords(kind, count, tool?.server);
  if (counted) return { ...counted, ...icon, live: true };
  const progress = pending ? "pending" : "running";
  const { verb, what, shimmer } = tool ? toolRowWords({ ...tool, kind, line: tool.command, progress }) : fileChangeRowWords(change!, progress);
  return { verb, what, ...icon, live: shimmer };
}

/** A step whose input hasn't come yet: it has nothing to say. A skill or other tool says its name. */
const blank = (item: Item) => running(item) && (item.kind === "tool" ? !item.input && !item.server && item.step !== "skill" && (item.step ?? "other") !== "other" : item.kind === "fileChange" && !item.changes.some((change) => change.path));

type GroupState = { item: Group; turn: Turn | undefined; live?: Item; members: readonly Item[]; open: boolean; line: ReturnType<typeof liveLine> };

/**
 * A run of steps' one row, changing in place. Live: the running step, and between two a thought's heading, else the last
 * step's words. Opened live, its steps say themselves under it, so it sums up the ended ones, as it does once the run
 * ends. With no step yet it says the agent thinks. `line`: the session's live line, none while it waits on the user.
 */
function groupRowMeta({ item, turn, live, members, open, line }: GroupState, slow: string | undefined): GroupMeta | null {
  const said = (member: Item) => isStep(member) && (member.id === slow || !blank(member));
  const step = live && running(live) && said(live) ? live : undefined;
  const now = Boolean(step || (line && (live || (item.run && turn?.status === "running" && !turn.quiet))));
  const last = members.findLast(said);
  const heading = live?.kind === "reasoning" ? live.heading : undefined;
  const ended = members.filter((member) => !running(member) && (member.kind === "reasoning" ? !member.streaming : isStep(member)));
  const newest = step ?? last;
  // The turn's card says what goes on on screen: this line, what's done, changing only as a step ends.
  if (now && newest?.kind === "tool" && newest.uses) return ended.some(isStep) ? summary(ended, !open) : null;
  if (now && !step && !last) return { verb: heading || workingWord(turn && headOf(turn)), mark: true, wait: true, live: true };
  if (now && !open) return heading ? { verb: heading, mark: true, live: true } : doing(newest!, members, slow);
  if (ended.length > 0) return summary(ended, now);
  return now ? { verb: workingWord(turn && headOf(turn)), mark: true, live: true } : null;
}

/** The step that runs under a live one: a skill's own, once it has some. */
const innermost = (item: Item | undefined): string | undefined => (item?.kind === "tool" && item.log?.length ? innermost(item.log.findLast(running)) : item && running(item) ? item.id : undefined);

/** `groupRowMeta` over time: a step's own words come once it has run a moment, and live words stay long enough to read. */
export function useGroupRow(state: GroupState): GroupMeta | null {
  const id = innermost(state.live);
  const [slow, setSlow] = useState<string>();
  useEffect(() => {
    const timer = id ? setTimeout(() => setSlow(id), MOMENT) : undefined;
    return () => clearTimeout(timer);
  }, [id]);
  const { live, open } = state;
  // A step or thought with nothing to say yet leaves the heading before it.
  const waits = (was: GroupMeta | null, next: GroupMeta | null) => Boolean(was?.mark && !was.wait && next && live && live.id !== slow && (live.kind === "reasoning" ? !live.heading : blank(live)));
  return useHeld(groupRowMeta(state, slow), sweepOf, open, waits);
}

/** Live words, each kept long enough to read before the next take their place. `keyOf` tells one from another, none for what's still: those come `atOnce`. */
export function useHeld<T>(given: T, keyOf: (value: T) => string | undefined, atOnce = false, keeps?: (was: T, next: T) => boolean): T {
  const shown = useRef({ next: given, atOnce, since: Date.now() });
  const [, look] = useState({});
  const was = shown.current;
  const next = !atOnce && !was.atOnce && keeps?.(was.next, given) ? was.next : given;
  const same = keyOf(was.next) === keyOf(next);
  const left = same || atOnce || was.atOnce || !keyOf(next) || !keyOf(was.next) ? 0 : was.since + MOMENT - Date.now();
  useEffect(() => {
    if (left <= 0) {
      shown.current = { next, atOnce, since: same ? was.since : Date.now() };
      return;
    }
    const timer = setTimeout(() => look({}), left);
    return () => clearTimeout(timer);
  });
  return left > 0 ? was.next : next;
}

/** The pictures the agent looked at one after another: "Viewing 2 images" as it reads one, "Viewed 3 images" then, and which can show. */
export function useSeenWords(members: readonly Item[]) {
  const steps = members.filter((step): step is Extract<Item, { kind: "tool" }> => step.kind === "tool");
  const seen = steps.filter((step) => step.progress === "done");
  const live = steps.some(running);
  const count = live ? steps.length : seen.length;
  const words = count === 0 ? "Couldn't view the image" : `${live ? "Viewing" : "Viewed"} ${count === 1 ? "an image" : `${count} images`}`;
  return { ...useHeld({ words, live }, (value) => value.words), seen };
}

/** The thread's live line, held back a moment after the agent's words: its next step comes in their place, or the turn ends.
 *  `waits`: its block's waiting line shows in its place, which the next turn's goes on from at once. */
export function useWorkWord(line: ReturnType<typeof liveLine>, tail: Line | undefined, waits = false) {
  const after = (line || waits) && tail && (tail.type === "marks" || (tail.type === "item" && tail.item.kind === "message" && tail.item.role === "assistant")) ? tail.item.id : undefined;
  const [waited, setWaited] = useState<string>();
  useEffect(() => {
    if (!after) return;
    const timer = setTimeout(() => setWaited(after), waits ? 0 : MOMENT);
    return () => clearTimeout(timer);
  }, [after, waits]);
  return after && waited !== after ? null : line;
}

/** What starts a live row's sweep again: new words, never a count going up; none while it's still. */
const sweepOf = (meta: GroupMeta | null) => (meta?.live && !meta.wait ? (meta.counts ? meta.verb : `${meta.verb} ${meta.what ?? ""}`) : undefined);

/** Markdown's marks dropped; an underscore inside a word (`tool_sleep`) is the word's own. */
export const unmarked = (text: string) => text.replace(/[*`#>]+|(?<!\w)_+|_+(?!\w)/g, "");

/** A thought's line: its heading or first words [D752]. */
export const thoughtTitle = (item: { heading?: string | null; text: string }) => item.heading || unmarked(item.text).replace(/\s+/g, " ").trim() || "Thought";

type Handoff = Extract<Item, { kind: "browser_handoff" }>;
const HANDOFF: Record<Handoff["status"], { words: string; tone: "needs" | "ready" | "off" }> = {
  waiting: { words: "waiting", tone: "needs" },
  handed_back: { words: "handed back", tone: "ready" },
  closed: { words: "tab closed", tone: "off" },
  ended: { words: "no longer waiting", tone: "off" },
};
/** A browser handoff's state in words, with its dot's tone; a newer state reads as ended. */
export const handoffStatusWords = (status: Handoff["status"]) => HANDOFF[status] ?? HANDOFF.ended;

/** The agent's own retry, stall or safety hold, in its working words' place (D487). */
export const statusLineOf = (row: { state?: string; reason?: unknown } | undefined) => (row?.state === "retrying" ? { words: retryWords(row.reason), live: true } : STATUS_LINES[row?.state ?? ""]);

/** A user's message: a `!` command drawn as its shell block, and copied as it was typed, `!` and all [D316]. */
export function userMessageText(item: { text: string; draft?: Draft | null }) {
  const shell = item.draft?.shell;
  return shell ? { shown: "```sh\n" + shell + "\n```", copy: `!${shell}` } : { shown: item.text, copy: item.text };
}

/** What a failed `brigadier` command's one button does [D60]: an extension's setup card, Settings › Providers (an agent's own page there), or Retry. */
export const toolFixTarget = (fix: ToolFix): { page: "providers"; agent?: string } | Raise | "retry" =>
  fix.fix === "Retry" ? "retry" : fix.fix === "Accounts" ? { page: "providers" } : fix.extension ? { feature: fix.extension, ...(fix.extension === "sim" && { target: fix.device }) } : { page: "providers", ...(fix.agent ? { agent: fix.agent } : {}) };

/**
 * The sides of the switch past `change`'s limit: `name`, a login by its email, half hidden; `named`, it as Rust names a
 * side once switched, with its agent, or the agent alone with one login; `others`, each login it can move to, never
 * the one it's on [D129, D133].
 */
export function switchTargets(agent: SwitchAgent | undefined, change: { backend?: string | null; account?: string | null }) {
  const list = agent?.accounts?.list ?? [];
  const label = agent?.label ?? change.backend ?? "";
  const name = (id: string) => {
    const account = list.find((each) => each.id === id);
    const known = account?.name || account?.check.email;
    return known ? maskEmails(known) : id === "" ? "this computer's login" : "another account";
  };
  const on = accountId(agent, change.account ?? "");
  return {
    name,
    named: (id: string) => (agent?.accounts ? `${name(id)} (${label})` : label),
    others: list.filter((each) => each.id !== on && each.check.signed_in === true && each.check.kept_apart !== false),
  };
}

type Tool = Extract<Item, { kind: "tool" }>;
/** What a step's row offers once it failed. A step on screen leaves what only the user can put right to its turn's live card (`cardFix`), and the rest to the agent. */
export function toolFixShown(item: Tool, turn: Turn | undefined): ToolFix | null {
  const fix = item.progress === "running" ? null : toolFix(item.command ?? item.input, item.output);
  return fix && item.uses && (isLive(turn) || toolFixTarget(fix) === "retry") ? null : fix;
}
/** What a turn's live card offers for its `newest` step: only what the user alone can put right. */
export function cardFix(newest: Tool): ToolFix | null {
  const fix = newest.progress === "failed" ? toolFix(newest.command ?? newest.input, newest.output) : null;
  return fix && toolFixTarget(fix) !== "retry" ? fix : null;
}

/** A failed turn's Try again under way: back to its message, then it again in that attempt's place (D492). */
export type Retrying = { turn: string; text: string; draft?: Draft | null; origin?: string; op: string; asking: boolean; unknown?: boolean; error?: string };
type Send = (run: Runner, id: string, text: string, retryOf?: string, draft?: Draft | null, origin?: string) => Promise<unknown>;
type FailedTurn = Pick<Extract<Item, { reason: "failed" }>, "turnId" | "why" | "cause">;

/**
 * What a failed turn's Try again does, null with nothing to try again: `reconnect`, the last turn, cut by a passing
 * failure, carries on with its work kept, never rewound [D339]; `send`, an agent that never started left nothing to
 * rewind, so its message just goes again [D476]; `rewind`, while it's the last turn and Rust offers a rewind to it: back to
 * its message, files kept, and it again in that attempt's place (D492). `state`: the session's row's.
 */
export function retryOf(session: Pick<Session, "items" | "rewind">, { turnId: turn, why, cause }: FailedTurn, state: string | undefined, retrying: Retrying | undefined) {
  if (why === "ended-for-safety") return null;
  const last = session.items.findLast((item) => item.kind === "notice" && "why" in item);
  if (cause && state === "failed" && last?.turnId === turn) return { by: "reconnect" as const };
  const message = session.items.findLast((item) => item.kind === "message" && item.role === "user");
  if (message?.kind !== "message" || message.turnId !== turn) return null;
  if (why === "start-failed") return { by: "send" as const, message };
  if (!session.rewind?.includes(turn) || (retrying && retrying.turn !== turn)) return null;
  const entry: Retrying = retrying ?? { turn, text: message.text, draft: message.draft, origin: message.origin, op: crypto.randomUUID(), asking: false };
  return { by: "rewind" as const, entry };
}

// shortcut: pending retries live while the app runs; use durable commands if a relaunch must keep them.
export function retryState() {
  const retries = store<ReadonlyMap<string, Retrying>>(new Map());
  function keep(id: string, entry: Retrying | null) {
    const next = new Map(retries.get());
    if (entry) next.set(id, entry);
    else next.delete(id);
    retries.set(next);
  }
  /** Back to the failed turn's message, files kept, then it again, only once Rust says the rewind is done; its op kept for a Try again. What came of the rewind; undefined when another try has it. */
  async function rewindRetry(run: Runner, send: Send, id: string, entry: Retrying): Promise<RewindOutcome | undefined> {
    if (retries.get().get(id)?.asking) return;
    keep(id, { ...entry, asking: true, unknown: false, error: undefined });
    const back = await run(["rewind", id, entry.turn, "--op", entry.op]).catch(() => ({ ok: false, error: "disconnected" }) as Record<string, any>);
    if (retries.get().get(id)?.op !== entry.op) return;
    const came = rewindOutcome(back, entry.unknown);
    if (came !== "done") return keep(id, { ...entry, asking: false, unknown: came === "lost", error: failure(back) }), came;
    await send(run, id, entry.text, entry.turn, entry.draft, entry.origin);
    keep(id, null);
    return came;
  }
  const useRetrying = (id: string | undefined) => useSyncExternalStore(retries.subscribe, () => (id ? retries.get().get(id) : undefined));
  return { retries, keep, rewindRetry, useRetrying };
}

type Steps = Pick<StepLine, "id" | "item" | "turn" | "step" | "results">[];
/** An opened group's rows: the running steps last, whole: a skill's own steps, a command's output. */
export const openedSteps = (steps: Steps, members: readonly Item[], turn: Turn | undefined): Steps => [...steps, ...members.filter(running).map((step) => ({ id: step.id, item: step, turn, step: false }))];
/** A skill's own steps as one group `id`, as the thread groups steps: its ended ones, and its running one in its line [D227]. */
export function skillGroup(id: string, run: boolean, log: readonly Item[], counts: Group["steps"], turn: Turn | undefined) {
  const item: Group = { id, turnId: turn?.id ?? "", kind: "group", steps: counts, span: [0, 0], run };
  const steps: Steps = log.filter((step) => !running(step)).map((step) => ({ id: step.id, item: step, turn, step: true }));
  return { item, turn, steps, live: log.findLast(running), members: log };
}
