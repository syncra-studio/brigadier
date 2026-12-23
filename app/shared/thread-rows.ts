// What the thread's rows say and do in both apps, each drawing them its own way [D58]: the desktop's
// components/thread/* and the phone's thread/rows/*.
import { useSyncExternalStore } from "react";
import type { Draft } from "./draft";
import { retryWords } from "./rows";
import { failure, type Runner } from "./session/run";
import { STATUS_LINES } from "./session/turn";
import { store } from "./store";
import type { FileChange, Item, Progress, StepKind } from "./thread";
import { actionWords, FILE_VERBS, groupWords, ORDER, toolObject, type ToolFix, VERBS } from "./words";

/** The time, to the second; it ticks only while `live`, on one timer shared by every live time. */
let second = Date.now();
const ticking = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
  ticking.add(listener);
  if (ticking.size === 1) {
    second = Date.now();
    timer = setInterval(() => {
      second = Date.now();
      for (const each of ticking) each();
    }, 1000);
  }
  return () => {
    ticking.delete(listener);
    if (ticking.size === 0) clearInterval(timer);
  };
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
export function toolRowWords({ kind = "other", name, input, progress, line, bare = false, server, description }: { kind?: StepKind; name: string; input: string; progress: Progress; line?: string | null; bare?: boolean; server?: string | null; description?: string }) {
  const command = kind === "run" || Boolean(line);
  const object = toolObject(kind, name, input, server);
  const live = progress === "running" || progress === "pending";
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

/** A run of steps' line: what they did, the first kind's icon; only MCP tools the MCP glyph [D666, D697]. */
export function groupRowMeta(members: readonly Item[]) {
  const kinds = members.map((m): StepKind | null => (m.kind === "fileChange" ? "edit" : m.kind === "childAgent" ? "agent" : m.kind === "tool" ? (m.step ?? "other") : null));
  const kind = ORDER.find((k) => kinds.includes(k));
  const mcp = kind === "other" && members.every((m) => m.kind !== "tool" || Boolean(m.server));
  return { words: groupWords(members), kind, mcp };
}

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

/** Where a failed `brigadier` command's one button goes [D60]: Settings › Providers (an agent's own page there), an extension's page, or Retry. */
export const toolFixTarget = (fix: ToolFix): { page: "providers"; agent?: string } | { page: "simulators" | "computerUse" } | "retry" =>
  fix.fix === "Retry" ? "retry" : fix.fix === "Accounts" ? { page: "providers" } : fix.extension ? { page: fix.extension === "sim" ? "simulators" : "computerUse" } : { page: "providers", ...(fix.agent ? { agent: fix.agent } : {}) };

/** A failed turn's Try again under way: back to its message, then it again in that attempt's place (D492). */
export type Retrying = { turn: string; text: string; draft?: Draft | null; origin?: string; op: string; asking: boolean; unknown?: boolean; error?: string };
type Send = (run: Runner, id: string, text: string, retryOf?: string, draft?: Draft | null, origin?: string) => Promise<unknown>;

// shortcut: pending retries live while the app runs; use durable commands if a relaunch must keep them.
export function retryState() {
  const retries = store<ReadonlyMap<string, Retrying>>(new Map());
  function keep(id: string, entry: Retrying | null) {
    const next = new Map(retries.get());
    if (entry) next.set(id, entry);
    else next.delete(id);
    retries.set(next);
  }
  /** Back to the failed turn's message, files kept, then it again; its op kept for a Try again. */
  function rewindRetry(run: Runner, send: Send, id: string, entry: Retrying) {
    if (retries.get().get(id)?.asking) return;
    keep(id, { ...entry, asking: true, unknown: false, error: undefined });
    void run(["rewind", id, entry.turn, "--op", entry.op]).then(
      async (back) => {
        if (retries.get().get(id)?.op !== entry.op) return;
        if (!back.ok) return keep(id, { ...entry, asking: false, unknown: back.error === "disconnected", error: failure(back) });
        await send(run, id, entry.text, entry.turn, entry.draft, entry.origin);
        keep(id, null);
      },
      () => keep(id, { ...entry, asking: false, unknown: true }),
    );
  }
  const useRetrying = (id: string | undefined) => useSyncExternalStore(retries.subscribe, () => (id ? retries.get().get(id) : undefined));
  return { retries, keep, rewindRetry, useRetrying };
}
