import { pastedRef } from "./prs";
import type { PrRow, PullRequest } from "./pull-requests";
import type { Pr, Row } from "./rows";
import type { Schedule, ScheduleRun } from "./schedules";
import type { Runner } from "./session/run";
import type { DismissedPr, PullFilter, PullFolderPrefs } from "./spaces";
import { store } from "./store";
import { hhmm } from "./words";

/*
 * What the Pull requests and Scheduled live folders list and in what order, for both apps. Rust reads the pull requests,
 * keeps each folder's filter and dismissed ones, and runs the schedules; this only merges and ranks what it says.
 */

export const PULL_PREFS: PullFolderPrefs = { filter: "involved", includeDrafts: true, dismissed: {} };
export const PULL_FILTERS: { value: PullFilter; label: string }[] = [
  { value: "review", label: "Waiting on me" },
  { value: "authored", label: "Authored by me" },
  { value: "involved", label: "Involved" },
  { value: "all", label: "All open" },
];
const ASKS: Record<PullFilter, string> = { review: "is:open review-requested:@me", authored: "is:open author:@me", involved: "is:open involves:@me", all: "is:open" };

/** The folder's search, word for word as Rust's (spaces/pulls.rs): its kept read is found by these words. Null with no repository to look in. */
export const pullsQuery = (prefs: PullFolderPrefs, repos: string[]): string | null =>
  repos.length ? ASKS[prefs.filter] + (prefs.includeDrafts ? "" : " draft:false") + repos.map((repo) => ` repo:${repo}`).join("") : null;

/** Why the host's reads stopped, as Rust sends it with a search. */
export type AuthIssue = { kind: "sso" | "rate_limited" | "signed_out"; host: string; url?: string | null; message: string; resetAtMs?: number | null };

/** One search's rows as Rust gives them, and why its last read failed. */
export type PullsFound = { query: string; okAt: number | null; error: string | null; prs: PrRow[]; next?: string | null; authIssue?: AuthIssue | null };

// A kept read older than this is asked of the host again; Rust reads kept folders again more often.
const STALE_MS = 5 * 60_000;
/** How often a folder showing looks for a newer kept read. */
export const LOOK_MS = 60_000;

/**
 * One computer's folder searches, by their words. `look` takes the read Rust keeps, which it makes again with no word of
 * it, and asks the host only when that's missing or stale; `again` asks the host now.
 */
export function pullReads(run: Runner) {
  const all = store<Record<string, PullsFound>>({});
  const asking = new Set<string>();
  // When each was last asked of the host, so one that fails isn't asked over and over.
  const tried = new Map<string, number>();
  const read = (query: string, kept: boolean) => {
    const key = `${kept} ${query}`;
    if (asking.has(key)) return;
    asking.add(key);
    if (!kept) tried.set(query, Date.now());
    void run(["host", "@", "search", query, ...(kept ? ["--kept"] : [])]).then((reply) => {
      asking.delete(key);
      if (reply.error === "disconnected" || reply.error === "closed") return void tried.delete(query);
      const was = all.get()[query];
      const found = reply.ok ? (reply.found as (PullsFound | null)[])[0] : null;
      if (found && (!kept || !was || (found.okAt ?? 0) > (was.okAt ?? 0))) all.set({ ...all.get(), [query]: found });
      else if (!kept) all.set({ ...all.get(), [query]: { ...(was ?? { query, okAt: null, prs: [] }), error: String(reply.error ?? "It failed") } });
      if (kept && Date.now() - Math.max(found?.okAt ?? 0, tried.get(query) ?? 0) > STALE_MS) read(query, false);
    });
  };
  return { all, look: (query: string) => read(query, true), again: (query: string) => read(query, false) };
}

/** One calm line for a search that failed, over the rows still held. */
export function staleWords(issue: AuthIssue | null | undefined, error: string | null | undefined): string | null {
  if (issue?.kind === "rate_limited") return `${issue.host} is busy${issue.resetAtMs ? `, back at ${hhmm(issue.resetAtMs)}` : ""}`;
  // With no account signed in, there is no host to name.
  if (issue) return issue.host ? `Sign in to ${issue.host} to refresh` : "Sign in to refresh";
  return error ? "Couldn't refresh" : null;
}

/** A pull request as a live folder lists it: from a chat that has it, the folder's search, or both. */
export type LivePull = PrRow & {
  /** The chat it's linked to. */
  session?: string;
  /** Its head commit, whole; a search doesn't say. */
  sha?: string;
  failed: number;
  failedCheckItems?: { name: string; url?: string | null }[] | null;
  conflicts: boolean;
  changes: boolean;
  asked: boolean;
  behind: boolean;
  running: boolean;
  approved: boolean;
};

const SHA = /^[0-9a-f]{40,}$/i;
export const wholeSha = (sha: string | null | undefined) => (sha && SHA.test(sha) ? sha : undefined);

function ofChat(pr: Pr, session: string): LivePull[] {
  const ref = pr.url && pastedRef(pr.url);
  if (!ref) return [];
  const { number, title, state, draft, author, base, createdAtMs, updatedAtMs, mergeState, review, unresolved, failedCheckItems, health } = pr;
  return [{
    ref, number, title, url: pr.url!, state, draft, author, base, createdAtMs, updatedAtMs, mergeState, review, unresolved, failedCheckItems, session,
    sha: wholeSha(pr.head),
    failed: pr.failed ?? (health === "failed" ? 1 : 0),
    conflicts: health === "conflicts" || mergeState === "dirty",
    changes: health === "changes" || review === "changes_requested",
    asked: Boolean(pr.reviewRequested),
    behind: health === "behind" || mergeState === "behind",
    running: health === "running" || (pr.running ?? 0) > 0,
    approved: pr.approved === true,
  }];
}

const ofSearch = (pr: PrRow, asked: boolean): LivePull => ({
  ...pr,
  failed: pr.checks === "failure" || pr.checks === "error" ? 1 : 0,
  conflicts: pr.mergeable === false || pr.mergeState === "dirty",
  changes: pr.review === "changes_requested",
  asked: asked || pr.review === "review_required",
  behind: pr.mergeState === "behind",
  running: pr.checks === "pending" || pr.checks === "expected",
  approved: pr.review === "approved",
});

/** `now`'s word over `old`'s, what it doesn't say from `old`. */
function over(old: LivePull, now: LivePull): LivePull {
  const said = Object.fromEntries(Object.entries(now).filter(([, value]) => value != null)) as LivePull;
  // A search only says that checks fail; a chat's read says how many.
  return { ...old, ...said, failed: now.failed && Math.max(now.failed, old.failed) };
}

/** Two reads of one pull request: the newer one's word, what it doesn't say from the other. */
const merged = (a: LivePull, b: LivePull) => ((b.updatedAtMs ?? 0) > (a.updatedAtMs ?? 0) ? over(a, b) : over(b, a));

const MARKS: Record<string, string> = { pass: "success", fail: "failure", pending: "pending" };

/**
 * A search's rows read at `foundAt`, each with the newer word on it a chat's read (`chats`) has, as a live folder merges
 * them, then its page's last read (`seen`) if nothing read it since; none added or dropped.
 */
export function freshRows(found: PrRow[], foundAt: number | null, chats: Pick<Row, "id" | "prs">[], seen: { row: PrRow; at: number }[]): LivePull[] {
  const newer = new Map<string, LivePull>();
  // When a chat's watch last read each.
  const chatAt = new Map<string, number>();
  for (const row of chats)
    for (const pr of row.prs?.prs ?? [])
      ofChat(pr, row.id).forEach((read) => {
        // No checks at all isn't checks passed.
        const pull = { ...read, checks: pr.checks?.all ? MARKS[pr.checks.mark] : null };
        const key = pull.ref.toLowerCase();
        const was = newer.get(key);
        newer.set(key, was ? merged(was, pull) : pull);
        chatAt.set(key, Math.max(chatAt.get(key) ?? 0, row.prs?.okAt ?? 0));
      });
  const pages = new Map(seen.map((each) => [each.row.ref.toLowerCase(), each]));
  // A tie goes to the chat's read, which is never older than the search's.
  return found.map((pr) => {
    const key = pr.ref.toLowerCase();
    const chat = newer.get(key);
    const row = chat ? merged(chat, ofSearch(pr, false)) : ofSearch(pr, false);
    const page = pages.get(key);
    return page && page.at > Math.max(foundAt ?? 0, chatAt.get(key) ?? 0) ? over(row, ofSearch(page.row, false)) : row;
  });
}

/** A PR's page read as a search row; when it changed isn't known, so it keeps the other reads'. */
export function prRowOf(pr: PullRequest): PrRow | null {
  if (!pr.ref) return null;
  const of = (state: PullRequest["checks"][number]["state"]) => pr.checks.some((each) => each.state === state);
  const changes = Boolean(pr.blockers?.changesBy.length);
  return {
    ref: pr.ref,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state === "draft" ? "open" : pr.state,
    draft: pr.state === "draft",
    author: pr.openedBy,
    createdAtMs: pr.openedAtMs,
    head: pr.branch,
    base: pr.base,
    additions: pr.additions,
    deletions: pr.deletions,
    checks: of("failed") ? "failure" : of("running") ? "pending" : pr.checks.length ? "success" : null,
    mergeable: pr.mergeState && pr.mergeState !== "unknown" ? pr.mergeState !== "dirty" : null,
    mergeState: pr.mergeState,
    review: changes ? "changes_requested" : pr.reviewers.some((each) => each.state === "approved") ? "approved" : null,
    unresolved: new Set(pr.comments.flatMap((each) => (each.thread && each.resolved === false ? [each.thread] : []))).size,
  };
}

/** How urgent each is, worst first, with the word its row shows; one with none shows its number. */
const RANKS: { when: (pull: LivePull) => boolean; label?: string; tone?: PullTone }[] = [
  { when: (pull) => pull.conflicts, label: "Conflicts", tone: "bad" },
  { when: (pull) => pull.failed > 0, label: "Failing", tone: "bad" },
  { when: (pull) => pull.changes, label: "Changes", tone: "warn" },
  { when: (pull) => pull.asked && !pull.draft },
  { when: (pull) => pull.behind, label: "Behind", tone: "quiet" },
  { when: (pull) => pull.running, label: "Running", tone: "quiet" },
  { when: (pull) => (pull.unresolved ?? 0) > 0 },
  { when: (pull) => pull.approved, label: "Approved", tone: "good" },
  { when: (pull) => !pull.draft },
  { when: () => true },
];
/** The most urgent first, then the last changed. */
export const byUrgency = (a: LivePull, b: LivePull) => pullRank(a) - pullRank(b) || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
export type PullTone = "bad" | "warn" | "good" | "quiet";
const pullRank = (pull: LivePull) => RANKS.findIndex((each) => each.when(pull));
export const pullBadge = (pull: LivePull): { label: string; tone: PullTone } => {
  const { label, tone = "quiet" } = RANKS[pullRank(pull)]!;
  return { label: label ?? `#${pull.number}`, tone };
};
/** What a PR list's row says at its end: merged or closed, else what's most urgent as the live folders rank it, else
 * passing checks (`passed`, drawn as a check); none when nothing does. */
export function pullCue(row: LivePull): { label: string; tone: PullTone; passed?: boolean } | null {
  if (row.state !== "open") return { label: row.state === "merged" ? "Merged" : "Closed", tone: "quiet" };
  const badge = pullBadge(row);
  if (badge.label !== `#${row.number}`) return badge;
  return row.checks === "success" ? { label: "Checks passed", tone: "good", passed: true } : null;
}
/** What a closed folder still says of it: conflicts or failing checks. */
export const inTrouble = (pull: LivePull) => pull.conflicts || pull.failed > 0;

/** Whether a dismissed one is worse, or new, since: it shows again. */
export const isBack = (was: DismissedPr, pull: LivePull) =>
  Boolean(was.head && pull.sha && was.head !== pull.sha) || pull.failed > was.failed || (pull.conflicts && !was.conflicts) || (pull.unresolved ?? 0) > was.unresolved;

/** How it stands, kept as it's dismissed; and the same as `folder pulls <id>` takes it. */
export const dismissal = (pull: LivePull): DismissedPr => ({ atMs: Date.now(), head: pull.sha ?? null, failed: pull.failed, conflicts: pull.conflicts, unresolved: pull.unresolved ?? 0 });
export const dismissArgs = (pull: LivePull): string[] => [
  "dismiss",
  pull.ref,
  ...(pull.sha ? ["--head", pull.sha] : []),
  ...(pull.failed ? ["--failed", String(pull.failed)] : []),
  ...(pull.conflicts ? ["--conflicts"] : []),
  ...(pull.unresolved ? ["--unresolved", String(pull.unresolved)] : []),
];

/** A folder's pull requests: its chats' open ones and its search's, each once, less the dismissed, the most urgent first. */
export function livePulls(chats: Pick<Row, "id" | "prs">[], found: PrRow[], prefs: PullFolderPrefs): LivePull[] {
  const by = new Map<string, LivePull>();
  const all = [...chats.flatMap((row) => (row.prs?.prs ?? []).flatMap((pr) => ofChat(pr, row.id))), ...found.map((pr) => ofSearch(pr, prefs.filter === "review"))];
  for (const pull of all) {
    const was = by.get(pull.ref.toLowerCase());
    by.set(pull.ref.toLowerCase(), was ? merged(was, pull) : pull);
  }
  const dismissed = new Map(Object.entries(prefs.dismissed).map(([ref, was]) => [ref.toLowerCase(), was]));
  return [...by.entries()]
    .filter(([key, pull]) => {
      const was = dismissed.get(key);
      return pull.state === "open" && (prefs.includeDrafts || !pull.draft) && (!was || isBack(was, pull));
    })
    .map(([, pull]) => pull)
    .sort(byUrgency);
}

/** Whether the chat is woken for this pull request; one that names none is woken for all it lists. */
export const isWatching = (watch: Row["prWatch"], ref: string) => Boolean(watch?.enabled) && (!watch!.prs.length || watch!.prs.some((each) => each.toLowerCase() === ref.toLowerCase()));
/** `host <chat> …` that turns it; off while all are watched is off for all, as Rust can't leave out one. */
export const watchArgs = (watch: Row["prWatch"], ref: string): string[] =>
  isWatching(watch, ref) ? ["watch", "off", ...(watch!.prs.length ? ["--pr", watch!.prs.find((each) => each.toLowerCase() === ref.toLowerCase())!] : [])] : ["watch", "on", "--pr", ref];

/** What a schedule says first: a run needs you or is under way, its last one failed or was stopped, its next, or that it's paused. */
const STANDS = ["needs", "running", "failed", "stopped", "next", "paused"] as const;
export type ScheduleStand = (typeof STANDS)[number];
type RunRow = Pick<Row, "id" | "mark" | "schedule" | "archived" | "sent">;

const runFailed = (run: ScheduleRun | undefined) => Boolean(run && (run.error || (run.how && run.how !== "done" && run.how !== "stopped")));

/** How a chat a schedule started stands: the part its row alone says. */
export const runStand = (row: Pick<Row, "mark"> | undefined): ScheduleStand => (row?.mark === "needs" ? "needs" : row?.mark === "working" ? "running" : row?.mark === "amber" ? "failed" : "next");

/** Each schedule with how it stands and the chat that says so, the one to look at first on top. */
export function rankSchedules<T extends RunRow>(schedules: Schedule[], rows: T[]): { schedule: Schedule; stand: ScheduleStand; run?: T }[] {
  return schedules
    .map((schedule) => {
      const runs = rows.filter((row) => row.schedule === schedule.id && !row.archived);
      const run = runs.find((row) => row.mark === "needs") ?? runs.find((row) => row.mark === "working");
      const stand: ScheduleStand = run ? runStand(run) : runFailed(schedule.runs[0]) ? "failed" : schedule.runs[0]?.how === "stopped" ? "stopped" : schedule.on && schedule.next ? "next" : "paused";
      return { schedule, stand, run };
    })
    .sort((a, b) => STANDS.indexOf(a.stand) - STANDS.indexOf(b.stand) || (a.schedule.next ?? Infinity) - (b.schedule.next ?? Infinity) || 0);
}

/** The same off the runs' chats alone, where the schedules can't be read: each schedule's chats, its most pressing first. */
export function rankRuns<T extends RunRow>(rows: T[]): { id: string; stand: ScheduleStand; run: T }[] {
  const by = new Map<string, T>();
  const order = (row: T) => STANDS.indexOf(runStand(row));
  for (const row of rows) {
    if (!row.schedule || row.archived) continue;
    const was = by.get(row.schedule);
    if (!was || order(row) < order(was) || (order(row) === order(was) && row.sent > was.sent)) by.set(row.schedule, row);
  }
  return [...by].map(([id, run]) => ({ id, stand: runStand(run), run })).sort((a, b) => order(a.run) - order(b.run) || b.run.sent - a.run.sent);
}
