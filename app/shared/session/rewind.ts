// Rust's rewind preview as both apps read it, and the rewind's words [D384, D481].
import { files, named, REWIND_CANT } from "../words";
import type { Draft } from "../draft";
import type { ComposerRow } from "./queued";
import { startOutcome } from "./uncertain";

/**
 * Rust's answer: what a restore would put back and leave alone. No paths, no file choice [D481]. `sharer`: the files
 * stay because another session in this folder worked during these turns, or works now [D1078]. `nested`: the
 * nested repositories among `leftOut`. `why`: Rust's reason only keep is offered, when it has one [D384]. `stale`: a
 * folder chat's repos missing a snapshot of one of these turns, which stay as they are [D3105]. `workers`: the
 * workers these turns started that the rewind stops, by title, and `merges` those of them whose merged changes a restore
 * takes back [D384].
 */
export type RewindPreview = { paths: string[]; hand: string[]; leftOut: string[]; nested: string[]; stale?: string[]; commits: boolean; error?: string; sharer?: { id: string; now: boolean }; why?: string; workers?: string[]; merges?: string[] };

/** The computer, or its chat's host, couldn't be reached: the phone says so by the computer's name [phone D144]. */
export const unreachable = (reply: Record<string, any>) =>
  ["closed", "disconnected", "no_host"].includes(reply.error) || /\(os error \d+\)/.test(String(reply.message ?? reply.error ?? ""));

/**
 * What came of a rewind's command. `lost`: no answer came, so it may have run; `unsure`: Rust can't tell yet. Either is
 * asked again only under its own id, which Rust answers as already done. One that reached no computer (`offline`) is
 * refused, unless a try before it was lost (`before`).
 */
export type RewindOutcome = "done" | "lost" | "unsure" | "refused";
export function rewindOutcome(reply: Record<string, any>, before = false): RewindOutcome {
  if (reply.ok) return "done";
  if (startOutcome(reply) === "unknown") return reply.offline && !before ? "refused" : "lost";
  return reply.error === "uncertain" || reply.error === "unfinished" ? "unsure" : "refused";
}

/** A rewound message as the composer takes it back: a `!` command as it was typed, else its parts and its files. */
export const messageBack = (text: string, draft?: Draft | null): Draft =>
  draft?.shell ? { parts: [`!${draft.shell}`], attachmentIds: [] } : { parts: draft?.parts ?? [text], attachmentIds: draft?.attachmentIds ?? [] };

/** Why a rewind's command was refused, or its answer lost. */
export const why = (reply: Record<string, any>) => {
  if (reply.error === "disconnected") return "Brigadier isn't running, so the outcome isn't known yet.";
  if (reply.error === "uncertain" || reply.error === "unfinished") return REWIND_WORDS.unsure;
  if (reply.error === "no_host") return "This chat isn't reachable right now. Try again.";
  const message = String(reply.message ?? reply.error ?? "Refused");
  return unreachable(reply) ? "Rewind isn't available right now. Try again." : message;
};

export function previewOf(reply: Record<string, any>): RewindPreview {
  const none = { paths: [], hand: [], leftOut: [], nested: [], commits: false };
  if (!reply.ok) return { ...none, error: why(reply) };
  const workers: string[] = reply.workers ?? [];
  const merges: string[] = reply.merges ?? [];
  if (reply.restore === true) return { paths: reply.paths ?? [], hand: reply.hand ?? [], leftOut: reply.leftOut ?? [], nested: reply.nested ?? [], stale: reply.stale ?? [], commits: reply.commits === true, workers, merges };
  // Another session in the folder keeps the files [D1078]; else Rust's reason [D384].
  return typeof reply.with === "string" ? { ...none, workers, merges, sharer: { id: reply.with, now: reply.why === "busy" } } : { ...none, workers, merges, why: String(reply.why) };
}

/** The rewind dialog's words. */
export const REWIND_WORDS = {
  title: "Rewind to this message?",
  back: "The chat goes back to just before this message.",
  returns: "Your message returns to the composer.",
  confirm: "Rewind",
  keep: "Keep files as they are",
  keepNote: "Only the chat goes back.",
  restore: "Undo the agent's file changes",
  undoes: (paths: string[]) => `Undoes ${files(paths.length)} changed during these turns: ${named(paths)}.`,
  // Snapshots can't tell who wrote a file mid-turn, so your edits then are in it [C98].
  yours: "Edits you made while the agent worked are included, and Redo brings them back.",
  // Snapshots keep no ignored files, so which ones changed can't be said [D1192].
  ignored: "Ignored files (like .env) aren't in snapshots and stay as they are.",
  commits: "Commits made since then stay.",
  // Proposed words: the workers these turns started stop with the rewind [D384].
  stops: (names: string[]) => `Stops ${names.length === 1 ? "the worker" : "the workers"} started since: ${named(names)}.`,
  // Proposed words: what those workers merged goes back with the agent's files, or stays with them [D384].
  merges: (names: string[], back: boolean, can: boolean) =>
    back ? `Takes back what ${named(names)} merged.` : `Keeps what ${named(names)} merged${can ? ", unless you undo the agent's file changes" : ""}.`,
  nothingBack: "Files stay: nothing the agent changed can go back.",
  // Proposed words, shown to the owner on screen [D1078].
  sharer: (name: string | undefined, now: boolean) => `Files stay: ${name ?? "another chat"} ${now ? "is working in this folder now" : "was working in this folder during this turn"}.`,
  redo: "Redo file changes",
  puttingBack: "Putting the agent's changes back…",
  unsure: "Rewind couldn't be confirmed yet. Try again to check.",
  unconfirmed: "Rewind not confirmed yet. It’s checked once Brigadier reconnects.",
};

/** What stays as it is, a line each: edited since, too big to keep, nested repositories, repos with no snapshot. */
export const staysWords = ({ hand, big, nested, stale = [] }: { hand: string[]; big: string[]; nested: string[]; stale?: string[] }) =>
  [
    hand.length > 0 && `Left as you edited them: ${named(hand)}.`,
    big.length > 0 && `Too big to go back: ${named(big)}.`,
    nested.length > 0 && `Nested repositories stay as they are: ${named(nested)}.`,
    stale.length > 0 && `No snapshot was taken of these repos for every turn, so they stay as they are: ${named(stale)}.`,
  ].filter((line): line is string => Boolean(line));

/**
 * What a preview offers on files: what goes back, what stays and its lines, and `none`, whether one line says why nothing
 * can go back (D1247, over D481's none): Rust's reason, or what stays.
 */
export function rewindStays(preview: RewindPreview | null | undefined) {
  const { paths = [], hand = [], leftOut = [], nested = [], stale = [] } = preview ?? {};
  const big = leftOut.filter((path) => !nested.includes(path));
  const can = paths.length > 0;
  const cant = preview?.why === undefined ? undefined : REWIND_CANT[preview.why];
  const none = !!preview && !can && !preview.sharer && preview.error === undefined && !!(cant || (preview.why === undefined && hand.length + leftOut.length + stale.length > 0));
  return { paths, can, cant, none, stays: staysWords({ hand, big, nested, stale }) };
}

/**
 * Why a rewind can't start now, by the session's row: a `!` command running, or queued messages about to send. A paused
 * queue's stay queued through it; one being edited still waits. A running turn is stopped first, not refused.
 */
export function rewindBlocked(row: ComposerRow | undefined): string | undefined {
  if ((row?.queue?.running?.length ?? 0) > 0) return "Wait for the shell command to finish";
  if (row?.queue?.editing || (!row?.running && !row?.queue?.paused && (row?.queue?.items.length ?? 0) > 0)) return "Send or remove the queued messages first";
}

/** What came of a rewind, in its toast. */
export function rewoundWords(reply: Record<string, any>, restore: boolean): string {
  if (reply.already) return "Rewound · check your files";
  if (!restore) return "Rewound · your files are as they were";
  const count = `${reply.restored} ${reply.restored === 1 ? "file" : "files"} undone`;
  return reply.complete === false ? `Rewound · ${count}, some stayed as they are` : `Rewound · ${count}`;
}

/** What came of Redo file changes: what came back, and what stayed as edited since; or why not. */
export const redoneWords = (reply: Record<string, any>) => {
  if (!reply.ok) return `Couldn't put the agent's changes back: ${why(reply)}`;
  const kept: string[] = reply.kept ?? [];
  const back = `The agent's changes are back · ${files(reply.undone)}`;
  // Proposed words: what changed since the restore keeps its edit [D1192].
  return kept.length > 0 ? `${back}, kept as edited since: ${named(kept)}` : back;
};
