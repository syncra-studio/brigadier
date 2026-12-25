/**
 * What the Review tab draws, as Rust sends it: the file list with counts first, then
 * each file's contents (D1036). Rust parses git's patches; the UI only draws them (D71).
 */

import { baseName, type FileStatus } from "./files";
import { plural, sentAt } from "./words";

/** What a review compares (D1035); Last turn is the session's last turn, from rewind's captures (D1000), and a night,
 * by when it began and ended (ms), from its own two; a turn, by its first message's id and its last's. */
export type ReviewScope = "last" | `turn:${string}` | `night:${number}-${number}` | "uncommitted" | "staged" | "unstaged" | "branch";

/** Why a file is worth a look first, as Rust classed it (D1188, D1213): a test file deleted or with lines removed, a
 * lock file, a dependency manifest, CI or build config, a migration. */
export type FileFlag = { kind: "test" | "lock" | "manifest" | "build" | "migration"; removed: number; deleted: boolean };

/** The session's last test or build run (D1188): its exit code only as its CLI reported it, else null (D74); `changed`:
 * an edit to this checkout began after it ended, the run's own fact, the same in every scope (D1243), else unknown, never "no" (D1192). */
export type LastRun = { command: string; exit: number | null; at: number; changed: boolean };

/** A scope read between two captures of the folder. */
export const captured = (scope: ReviewScope) => scope === "last" || askedScope(scope) !== null;
/** A scope no menu lists but where something opened Review on it: its name. */
export const askedScope = (scope: ReviewScope) => (scope.startsWith("night:") ? "Overnight" : scope.startsWith("turn:") ? "This turn" : null);

/** Why Last turn or a night has nothing to compare (D30). */
export type NoTurn = "noNight" | "noProject" | "notGit" | "noTurn" | "midTurn" | "noSnapshot";

export type ReviewFile = {
  path: string;
  /** A renamed file's old path. */
  from: string | null;
  status: FileStatus;
  insertions: number;
  deletions: number;
  binary: boolean;
  /** All its changes are in the index; known before its contents arrive. */
  staged: boolean;
  /** Over Rust's size threshold: it arrives folded, and its contents are asked for when it's opened (D1036). */
  large: boolean;
  /** Rust's flag, when the review carries its brief. */
  flag?: FileFlag | null;
};

/** One change as git cuts it, as Rust sends it (D1043). */
export type ReviewHunk = {
  /** Stable while the hunk is unchanged (D30). */
  id: string;
  /** Its `@@ -27,6 +28,8 @@` line. */
  header: string;
  insertions: number;
  deletions: number;
  /** Already in the index (an Uncommitted review shows both kinds). */
  staged: boolean;
  /** Its first line in the new file and the unchanged lines before its first change. */
  newStart: number;
  leading: number;
  /** The lines it changes: numbered in the new file, or in the old one when it only deletes. */
  side: "additions" | "deletions";
  start: number;
  end: number;
};

/** A file's two sides whole, so every unchanged stretch opens in place (D48), and git's hunks over them. */
export type FileContents = { before: string; after: string; hunks: readonly ReviewHunk[] };

/** A host's patch of a file, as a PR's Files changed reads it [D231]; null where the host sent none (too large). */
export type PatchContents = { patch: string | null };

export type Review = {
  scope: ReviewScope;
  /** The branch Branch since base compares against. */
  base: string | null;
  /** Where the branch left it: Branch since base starts there. */
  since?: string;
  files: readonly ReviewFile[];
  insertions: number;
  deletions: number;
  /** Last turn's or a night's two captures, which its files' contents are read between, and what they leave out (D1192). */
  turn?: { before: string; after: string; live: boolean; missed: boolean; excluded: readonly string[] };
  /** Nothing to compare, and why. */
  none?: NoTurn;
  /** Its folder is in no git repository: no branch, base or pull request either. */
  plain?: boolean;
  /** Another session works in this folder: its changes may be in the diff (D1078). */
  shared?: boolean;
  /** The brief's last run; null with none this session. Absent where Rust sent no brief. */
  run?: LastRun | null;
};

/** One line of Review's brief (D1188), as facts, never verdicts: "finished without errors", never "tests pass"; a `name` in backticks is code. */
export type BriefLine = { text: string; tone: "quiet" | "warn" };

/** A few names, "`a.ts`, `b.ts` and 2 more". */
const someNames = (paths: readonly string[]) => paths.slice(0, 3).map((path) => `\`${baseName(path)}\``).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");

/** "last run `cargo test` finished without errors · 9:02 AM", and that files changed after it, said only when known (D1188, D1192). */
export function runWords(run: LastRun | null, now = Date.now()): BriefLine {
  if (!run) return { text: "No test or build run in this chat", tone: "quiet" };
  const result = run.exit === null ? "ended, result unknown" : run.exit === 0 ? "finished without errors" : `ended with an error (code ${run.exit})`;
  return { text: `last run \`${run.command}\` ${result} · ${sentAt(run.at, now)}${run.changed ? " · files changed since" : ""}`, tone: run.exit || run.changed ? "warn" : "quiet" };
}

/**
 * The brief's warnings under its size, both apps' (D1188, D1192, D1199): the files worth a look first, the session's
 * last test or build run, and what Last turn's or a night's diff doesn't cover.
 */
export function briefFacts(review: Review, now = Date.now()): BriefLine[] {
  const lines: BriefLine[] = [];
  const flagged = (review.files ?? []).filter((file) => file.flag);
  const gone = flagged.filter((file) => file.flag?.kind === "test" && file.flag.deleted);
  const lost = flagged.filter((file) => file.flag?.kind === "test" && !file.flag.deleted);
  const touched = flagged.filter((file) => file.flag?.kind !== "test");
  if (gone.length > 0) lines.push({ text: gone.length === 1 ? "a test file was deleted" : `${gone.length} test files were deleted`, tone: "warn" });
  if (lost.length > 0) {
    const removed = plural(lost.reduce((sum, file) => sum + (file.flag?.removed ?? 0), 0), "line");
    lines.push({ text: lost.length === 1 ? `a test file lost ${removed}` : `${lost.length} test files lost ${removed}`, tone: "warn" });
  }
  if (touched.length > 0) lines.push({ text: `touches ${someNames(touched.map((file) => file.path))}`, tone: "warn" });
  const run = review.run;
  if (run !== undefined) lines.push(runWords(run, now));
  if (!captured(review.scope)) return lines;
  const turn = review.turn;
  if (turn?.live) lines.push({ text: "The turn is still running: its start against now", tone: "quiet" });
  if (turn?.missed) lines.push({ text: "The turn's end wasn't captured: its start against now", tone: "warn" });
  if (review.shared) lines.push({ text: "Another chat works in this folder: its changes may be in this diff", tone: "warn" });
  if (turn) {
    const excluded = turn.excluded ?? [];
    const out = excluded.length > 0 ? `${someNames(excluded)} (large files or nested repos), and ` : "";
    lines.push({ text: `Not covered: ${out}files the project ignores`, tone: "quiet" });
  }
  return lines;
}

export type { DiffComment } from "./chips";

