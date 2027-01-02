// A session's row and a project as Rust keeps them, and the facts a row carries, for both apps [D58].
import type { Covers, RowAsk } from "./cards";
import type { StepKind } from "./thread";
import { STILL_STARTING } from "./session/turn";
import { hhmm, plural, resetWords } from "./words";

export type Daemon = { pid: number; version: string; build: number };
export type Followed = { value: string; space: boolean } | null;
/** A yes the user gave a whole project from a card (Rust's allowed.rs); `folder`: the one a command runs in. */
export type Allowed = Covers & { id: string; folder: string };
/** A project as Rust keeps it [D165, D171]: `trusted`: adding a project trusts it, false marks it untrusted [D85]; `include` (paths to copy into worktrees) and `setup` are Project settings' [D178, D202]; `removing` while Remove project runs [D172]. */
export type Project = { id: string; name: string; folder: string; trusted: boolean | null; setup: string; background?: string; setup_minutes?: number | null; include: string[]; /** None: nothing allowed. */ allowed?: Allowed[]; added: number; removing?: boolean; branch_prefix?: string | null; /** Its own picks, here and `browser_profile`; null: it follows its space, then the app's default. */ github_account?: string | null; /** What it gets with no pick of its own, and whether that is its space's (else the default); a null account: none found yet. */ follows?: { github: Followed; browser: Followed }; default_agent?: string | null; default_account?: string | null; /** That agent's model and effort a new chat here starts on; null: its last. */ default_model?: string | null; default_effort?: string | null; /** Where a new chat here works, and the existing worktree picked; null: a new worktree. */ work_in?: "local" | "existing" | null; work_in_worktree?: string | null; /** Its repositories on GitHub (`of`) as last read: each account gh keeps for their server, whether it can see them all (null: not known), and that server when a folder has others; null before any read [D631]. */ github?: { github: boolean; of?: string[]; ssh?: boolean; host?: string | null; logins: { login: string; sees: boolean | null }[] } | null; browser_profile?: string | null; kind?: "folder"; pinned?: number | null; /** Taken out of the sidebar: not one of its spaces, its sessions still in All sessions. */ out_of_sidebar?: boolean; /** Its spot in the order dragged, from Rust's list. */ place?: number; /** The space it's in, and its group there closed (spaces.ts). */ space?: string; folded?: boolean; icon?: string | null; /** Its colour, picked beside its icon (Rust's projects/icon.rs), a place in the tiles; null: its name's (`hueOf`). */ colour?: number | null; /** Its folder's icon as Rust found it, its path from the folder; null while looked for, or none [D505]. */ logo?: string | null };
/** An id made here for a project being added, so its row shows at once and settles by it [D30]. */
export const newProjectId = () => `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
/** A session's row; `mark` and the facts behind it (reason, resets, sent, finished) are Rust's [D173]. */
export type Row = {
  id: string;
  title: string;
  state: string;
  reason: unknown;
  /** What it waits on the user for, null for nothing. */
  ask?: RowAsk | null;
  mark: Mark;
  resets: number | null;
  reset?: Reset | null; // its carry-on at the limit's reset, or why it won't go by itself [C34, C54]
  sent: number;
  finished: number;
  /** A turn ended since the user last saw it, however it ended. */
  unseen?: boolean;
  /** The daemon's own switch of its limit is due or under way: it stays working meanwhile [C6, D51] (proposed). */
  switching?: boolean;
  project: string | null;
  /** The space it shows in, and the folder it's in there or null (spaces.ts). */
  space?: string;
  within?: string | null;
  /** When it was pinned (ms), or null [D185]. */
  pinned?: number | null;
  /** Till when it's snoozed (ms), out of the Inbox's sections; null when it isn't (snooze.ts). */
  snoozed?: number | null;
  /** Where a drag put it among the unpinned (a key as `sent`), till its next send; null when none. */
  placed?: number | null;
  /** When it was archived (ms), or null; and an archive, restore or delete under way, or a delete that left something [D180]. */
  archived?: number | null;
  lifecycle?: { op: "archive" | "restore" | "delete"; left?: string[] } | null;
  /** Why its archive's second half failed (`error`) or left workers (`warning`), shown once per `at` [D32]. */
  archiveFailed?: { at: number; error?: string; warning?: string } | null;
  /** When its folder last changed (ms): how far Rust's row has caught up with an action. */
  touched?: number;
  backend: string;
  account?: string | null;
  updated: number;
  items: number;
  error: string | null;
  /** It uses the computer now, its call holding it [D907, D957]. */ computer?: boolean;
  /** Its call at the computer or in line for it, with the app, window and step in words: the menu bar item and Live work say so [D907]. */
  computerUse?: { state: "running" | "queued" | "paused" | "idle"; app: string; window: string; step: string; path: string; since: number; ahead?: number } | null;
  /** An agent is working in it now: what keeps the computer awake "while agents work". */
  works?: boolean;
  /** Rust has an open turn running. */
  running?: boolean;
  /** Its last turn was stopped by the app's quit, and Resume carries it on. */
  quit?: boolean;
  /** Answered, its block open on its live subagents. */
  holding?: boolean;
  /** A rebirth/compaction or slow (> 500 ms) hand-off refresh is under way. */
  optimizing?: boolean;
  /** One or more workers in its family are currently working. */
  workersBusy?: boolean;
  /** One or more workers in its family wait on the user. */
  workerNeeds?: boolean;
  /** One or more workers in its family have background processes or watches running. */
  workerBg?: boolean;
  /** Its family's workers by how they stand, Rust's rollup. */
  workerCounts?: { active: number; needs: number; failed: number; paused: number; unmerged: number; overlaps: number } | null;
  /** What its ended turns left running (a dev server, a watcher), each with the TCP ports it listens on and the open app in it, by which the card's Background lists it [D105, D145]. */
  background?: Job[];
  /** Something has run in its background: the card keeps its Background history button [D200]. */ background_ran?: boolean;
  /** What its live CLI runs in the background with no process of its own (a timer, a watch), by its id, with what the agent said it does and when (ms). */
  watches?: { task: string; label: string; started: number | null }[];
  /** Its agent's to-do list as its CLI's todo or plan tool last wrote it, after the finished steps it left out [D144]. */ plan?: { text: string; status: string }[] | null;
  /** Other sessions' messages its agent hasn't got yet, oldest first; one in its queue isn't here. */ arriving?: { id: string; from: string; text: string; at: number }[];
  /** Overnight, on or in its night; `overnight_op`: the last act on it Rust took, by the app's op id [D30]. */ overnight?: Overnight | null; overnight_op?: string | null;
  /** It holds its project's own folder, unarchived: Local checkout can't start there again [D306]. */
  local?: boolean;
  /** A note's side chat: shown in its note's tab, never as a row, a notice or in the Dock's count [D281]. */
  noteChat?: boolean;
  /** The schedule whose run it is, by id; null for any other chat, a deleted schedule's runs too. */
  schedule?: string | null;
  /** It sets a schedule up, till that's saved: listed on the Scheduled page, under Setting up. */
  scheduling?: boolean;
  /** The session it was forked from, which its row sits under [D48]. */
  forkOf?: string | null;
  /** Where it works: its worktree, else its project's folder; null for a chat with no folder [D348, D2022]. */
  folder?: string | null;
  /** Its PRs as Rust's watch keeps them, null before any read [D1009]. */
  prs?: KeptPrs | null;
  /** Which of its PRs wake it (`host <id> watch`), and on what; `prs` empty, all of them. Off until asked for. */
  prWatch?: { enabled: boolean; on: string[]; prs: string[] } | null;
  /** A turn the network cut that Brigadier resumes by itself once it's back: which try of how many [D339]. */ reconnect?: { turn: string; attempt: number; max: number } | null;
  /** A worker's facts, Rust's, for 4.2's parts; absent for a session that isn't one [D3012]. */
  worker?: WorkerRow | null;
  /** The current provider login, where the account has one. */
  account_label?: string | null;
};

/** A row's one mark, worked out in Rust [D173]: spinner, what waits on you, blue dot, a calm grey dot for what it left running [D68], or nothing. */
export type Mark = "working" | "needs" | "amber" | "unread" | "background" | null;

/** A chat's carry-on at its usage limit's reset: due then, or held (no reset time given, the limit didn't lift at its reset time, or its receipt wasn't confirmed); `error`, a try refused, tried again each minute [C34, C54]. */
export type Reset = { due?: number; held?: "unknown" | "stuck" | "unconfirmed" | "unbegun"; error?: string };

/** A pull request of the session's branch, as the host module reads it [D1017, D1030]: what its row and dot say. */
export type Pr = {
  number: number;
  title: string;
  state: "open" | "merged" | "closed";
  /**
   * An open PR's worst news: checks failed, conflicts, changes asked, checks still running, behind its base,
   * ready to merge, checks cancelled, or what the checks say couldn't be read (none reported included) [D74].
   */
  health: "failed" | "conflicts" | "changes" | "running" | "behind" | "ready" | "cancelled" | "unknown";
  /** How many checks failed; null when the host's read couldn't say. */
  failed: number | null;
  url?: string;
  /** The failed checks' names, as the thread's row says them; null when the host's read couldn't say. */
  failedChecks?: string[] | null;
  /** Its repository, `owner/name`, on one from a repository other than the session's own [D213]. */
  repo?: string | null;
  branch?: string;
  base?: string;
  draft?: boolean;
  /** Checks running and passed; null when the host's read couldn't say. */
  running?: number | null;
  passed?: number | null;
  /** Approved; false while a review is required or changes are asked; null when none is needed. */
  approved?: boolean | null;
  /** When the host last saw it change. */
  updatedAtMs?: number | null;
  /** When its tab's read last kept it (`pr/<n>.json`): the tab brings that read in again [D207]. */
  viewedAtMs?: number;
  /** The list's row as GitHub's [D258]: who opened it and when, its review, checks done well of all, comments. */
  author?: string | null;
  createdAtMs?: number | null;
  review?: "review_required" | "approved" | "changes_requested" | null;
  checks?: { ok: number; all: number; mark: "pass" | "fail" | "pending" } | null;
  comments?: number | null;
  /** Its head commit. */
  head?: string | null;
  /** The host's merge state, lower case: clean, blocked, behind, dirty… */
  mergeState?: string | null;
  /** Review threads still open; null when the host's read couldn't say. */
  unresolved?: number | null;
  /** The failed checks with their pages on the host. */
  failedCheckItems?: { name: string; url?: string | null }[] | null;
  /** Someone's review is asked and not given. */
  reviewRequested?: boolean;
};

/**
 * A session's PRs as Rust's watch keeps them (`prs.json`, proposed) [D1009]: when the last whole read answered (ms),
 * why the last read didn't (null when it did), and each PR's last known facts.
 */
export type KeptPrs = { okAt: number | null; error: string | null; branch?: string; prs: Pr[] };

/** A plan's step as its CLI marks it ([D144]): ended, done, given up or failed; else under way or still to do. */
export const PLAN_ENDED: ReadonlySet<string> = new Set(["completed", "cancelled", "failed"]);
/** The finished steps the line counts and the opened list shows at a time; past it, "N left" and Show more. */
export const PLAN_FINISHED = 10;
const SAID: Record<string, string> = { completed: "Done: ", in_progress: "Under way: ", cancelled: "Cancelled: ", failed: "Failed: " };
/** A step's status, before its words, for a screen reader. */
export const planSaid = (status: string) => SAID[status] ?? "To do: ";
/** The step a live plan of several is at, as the phone's Tabs says it: the one under way, else the next; null once over. */
export function planStep(plan: readonly { text: string; status: string }[]) {
  const steps = plan.filter((step) => step.status !== "cancelled");
  const now = steps.find((step) => step.status === "in_progress") ?? steps.find((step) => !PLAN_ENDED.has(step.status));
  if (!now || steps.length < 2) return null;
  return { text: now.text, words: `Step ${steps.indexOf(now) + 1} of ${steps.length}`, done: steps.filter((step) => step.status === "completed").length, of: steps.length };
}
export const PLAN_DONE = "Plan done";
export const PLAN_TITLE = "Plan";
/** A chat's background, as both apps name it [D145, D200]: the sheet or tab, what's left running quietly, and what ever ran. */
export const BACKGROUND_WORDS = { title: "Background", services: "Servers and apps", history: "Background history" } as const;
/** The plan's count: done of all, or past PLAN_FINISHED how many are left; the ended steps' row, "3 done, 1 failed, 1 cancelled". */
export const planCount = (done: number, total: number, left: number, over: boolean) => (done > PLAN_FINISHED && !over ? `${left} left` : `${done}/${total}`);
export const planEnded = (done: number, ended: number, failed = 0) =>
  [done && `${done} done`, failed && `${failed} failed`, ended > done + failed && `${ended - done - failed} cancelled`].filter(Boolean).join(", ");

/**
 * A process tree: its topmost process, checked by its start time (μs, Rust's identity), when it began by the wall clock (ms),
 * its command or app's name, and the TCP ports it listens on.
 */
type Tree = { pid: number; start_us: number; started?: number; label: string; ports: number[] };
/** When a tree began (ms): a daemon from before `started` sent only its start, then by the wall clock. */
export const startedAt = (tree: Tree) => tree.started ?? tree.start_us / 1000;
/**
 * One process tree a turn left running, and the open apps in it; `command`, a `!` command the user sent to the background, by its id;
 * `copy`, a Brigadier test copy's data folder: its app, daemon and hosts are this one job; `task`, the id the agent's CLI gave a
 * command or watch it sent to the background; `under`, its agent still holds it, where the rest is what a command left behind.
 */
export type Job = Tree & { apps: Tree[]; command?: string; copy?: string; task?: string; under?: boolean };
/** A job's name: a test copy's, its one app's, else its command's. */
export const jobName = (job: Job) => (job.copy ? "Brigadier test copy" : job.apps.length === 1 ? job.apps[0]!.label : job.label);
/** The CLI's words that stop session `session`'s job: a `!` command by its id, else its process, a test copy with its data. */
export const stopArgs = (session: string, job: Job): string[] =>
  job.command ? ["shell", session, "stop", job.command] : ["jobs", session, "stop", String(job.pid), String(job.start_us), ...(job.copy ? ["--copy", job.copy] : [])];
export const jobPorts = (job: Job) => job.ports.map((port) => `:${port}`);
/** A long-lived service or open app (listening on a port, an open app, or a test copy), shown in the summary card. */
export const isQuietService = (job: Pick<Job, "pid" | "ports" | "apps" | "copy">): boolean =>
  job.pid > 0 && (Boolean(job.copy) || job.apps.length > 0 || job.ports.length > 0);
/** What the agent or the user put in the background, shown in the live work strip; a process a command merely left behind is only in the history. */
export const isActiveBackground = (job: Job): boolean => !isQuietService(job) && Boolean(job.under || job.task || job.command);

/**
 * A session's overnight, Rust's, on its row: `asking`, on and its agent asking its last questions, the night starting
 * by itself once they're answered; `night`, working until it ends or the user is back.
 */
export type Overnight = {
  state: "asking" | "night";
  /** When the night began (ms). */
  since?: number | null;
  /** Its agent works, another agent uses the result, or what that found broken is fixed. */
  step?: "work" | "try" | "fix";
};

/** A worker's state, first match wins in Rust, as the old `workerStateOf`; the ones wave 4 has a cause for [D3029]. */
export type WorkerStateKind = "needsYou" | "limit" | "paused" | "working" | "failed" | "stopped" | "merged" | "doneNotMerged" | "done";

export type DrawingStep = { kind: "reading" | "drawing" | "changing" | "improving" | "checking"; name: string | null };

/** A worker's row facts, as Rust's `workers::row` writes them. */
export type WorkerRow = {
  parent: string;
  root: string;
  depth: number;
  brief: string;
  started: number;
  kind: WorkerStateKind;
  word: string;
  ended?: number | null;
  model: string;
  receipt: string;
  /** On its lead's Mockups board, what it's there to do. */
  board?: string | null;
  /** What its review does now, while `reviewing`; once over, what it did or why it didn't run. */
  review?: string | null;
  /** Its review runs: its line takes the row's one line [D60]. */
  reviewing?: boolean;
  /** A reviewer: the worker it reviews. No row or count of its own [D48]. */
  reviews?: string | null;
  asked?: string | null;
  why?: string | null;
  added?: number | null;
  removed?: number | null;
  repos?: string[];
  /** A line its row shows under its name: "Cut off by a rewind" [D384]. */
  note?: string | null;
  /** Its newest call at work, while it works [D143]. */
  now?: { step: StepKind; name: string; input: string; description?: string | null } | null;
  /** What it does now on the set of designs it draws, by its calls and files: `name` is the design, once one is known. */
  drawing?: DrawingStep | null;
  /** Its branch, the branch it merges into, its commits on top, and how many files its worktree has uncommitted. */
  branch?: string | null;
  base?: string | null;
  commits?: number | null;
  dirty?: number | null;
  /** Where its merge stands in the merge queue, and why, in a line. */
  merge?: "queued" | "merging" | "merged" | "conflict" | "waiting_lead" | null;
  mergeNote?: string | null;
  /** The files it changed, and those another worker changed too. */
  files?: string[];
  overlaps?: { file: string; workers: string[] }[];
};

/** What Rust read of a project's repository: `projects branches`. */
/** The pill's read of a project's repository; `status` by branch, `default` the remote's default branch where it's here too, `upstreams` those a branch went apart from, `dirty` its checkout's uncommitted work. */
export type RepoInfo = { current: string | null; default?: string | null; branches: string[]; worktrees: { path: string; branch: string | null }[]; sessionBranches?: string[]; status?: Record<string, { upstream?: string; ahead: number; behind: number }>; dirty?: boolean; upstreams?: string[] };
/** A new worktree's bases as both apps list them: the checked-out branch first, then by name. Sessions' own branches only on a search; each upstream a branch went apart from too. */
export const baseBranches = (info: RepoInfo, query = "") => {
  const own = new Set(query.trim() ? [] : info.sessionBranches);
  const ups = (info.upstreams ?? []).filter((up) => !info.branches.includes(up));
  return [...info.branches.filter((each) => each === info.current || !own.has(each)), ...ups].sort((a, b) => Number(b === info.current) - Number(a === info.current) || a.localeCompare(b));
};
/** How far a branch is from its upstream: "2 ahead · 5 behind"; nothing when even. */
export const aheadBehind = (info: RepoInfo, branch: string) => {
  const s = info.status?.[branch];
  return [s?.ahead && `${s.ahead} ahead`, s?.behind && `${s.behind} behind`].filter(Boolean).join(" · ") || undefined;
};
/** Whether a new worktree from `base` (null: the checked-out branch) may bring the checkout's uncommitted work. */
export const carries = (info: RepoInfo | null | undefined, base: string | null) => Boolean(info?.dirty && info.current && (base ?? info.current) === info.current);
/** A session whose messages hold every word (`search`): the best message's snippet, and where the words are in it (UTF-16). */
export type Hit = { id: string; snippet: string; at: [number, number][] };

/** A list push put into the rows and projects held, by id. */
/** A connector's helper: its caller's tool row, never a worker or a chat of its own [D215]; shown while a card in it
 *  waits on the user. */
export const isHelper = (row: Row): boolean => Boolean((row as { worker?: { connector?: boolean } }).worker?.connector) && row.mark !== "needs";

export function applyListFrame(frame: Record<string, any>, rows: Map<string, Row>, projects: Map<string, Project>): void {
  for (const row of frame.rows as Row[]) {
    if (isHelper(row)) rows.delete(row.id);
    else rows.set(row.id, row);
  }
  for (const id of frame.gone as string[]) rows.delete(id);
  for (const project of (frame.projects ?? []) as Project[]) projects.set(project.id, project);
  for (const id of (frame.projects_gone ?? []) as string[]) projects.delete(id);
}

// Each state's words in the hover card, so no code name ever shows (O12). Null says nothing.
const STATE_WORDS: Record<string, string | null> = {
  waiting_answer: "Needs you · question",
  asking: "Working",
  sign_in: "Needs you · sign-in",
  logged: "Starting",
  starting: "Starting",
  working: "Working",
  silent: "Working",
  retrying: "Reconnecting",
  reconnecting: "Reconnecting",
  checking: "Running safety checks",
  idle_jobs: "Background job",
  failed: "Failed",
  out_of_credits: "Out of credits",
  interrupted: "Interrupted",
  undelivered: "Couldn't send your message",
  uncertain: "Couldn't confirm your message arrived",
  unresumable: "Can't resume on this account",
  stalled: "Stalled · no output for a while",
  unresponsive: "Not responding",
  no_turn_started: STILL_STARTING,
  error: "Couldn't read this chat",
  stopped: "Stopped",
  idle: null,
  new: null,
};

/** A chat whose turn the app's quit stopped, till Resume carries it on. */
export const QUIT_WORDS = "Interrupted when Brigadier quit";

// A state this build has no words for yet still says what its mark means.
const MARK_WORDS: Record<NonNullable<Mark>, string> = { working: "Working", needs: "Needs you", amber: "Failed", unread: "New reply", background: "Background job" };

/** Whether a limit's reset time is still to come; once it has passed the words stop naming it [D379]. */
export const resetAhead = (resets: number | null): resets is number => resets !== null && resets > Date.now();

/**
 * The agent's own retry: "Rate-limited · retrying · try 2 of 5 · next at 09:41" when its CLI says its provider is
 * rate-limiting it, else "Reconnecting · try 2 of 5"; each part only where the CLI said it, `brief` the first alone
 * [D74, D209].
 */
export function retryWords(reason: unknown, brief = false): string {
  const { attempt, max, at, limited } = (reason ?? {}) as { attempt?: number | null; max?: number | null; at?: number | null; limited?: boolean };
  const head = limited ? "Rate-limited · retrying" : "Reconnecting";
  if (brief) return head;
  const tries = attempt ? ` · try ${attempt}${max ? ` of ${max}` : ""}` : "";
  return `${head}${tries}${at && at > Date.now() ? ` · next at ${hhmm(at)}` : ""}`;
}

/** A pending approval waits as a question does; only its reason says which [D173]. */
export const isApproval = (row: Pick<Row, "state"> & { reason?: unknown }) => row.state === "waiting_answer" && typeof row.reason === "object" && row.reason !== null && "approval" in row.reason;

/** What a row's mark means, in plain words ("Needs you · sign-in", "Usage limit · resets 14:10"); null for nothing. */
export function statusWords(row: Pick<Row, "mark" | "state" | "resets" | "reset" | "switching" | "quit"> & { reason?: unknown }): string | null {
  if (row.mark === "unread") return MARK_WORDS.unread;
  if (row.quit) return QUIT_WORDS;
  // A worker may move to another model, not only another account [D2037].
  if (row.switching) return "Switching automatically";
  if (row.state === "limited") {
    // Spinning, an automatic switch waits it out [D51]; otherwise it's stuck until you act.
    const words = row.mark === "working" ? "Waiting for usage limit" : "Usage limit";
    const carry = resetWords(row.reset);
    if (carry) return `${words} · ${carry}`;
    return resetAhead(row.resets) ? `${words} · resets ${hhmm(row.resets)}` : words;
  }
  if (isApproval(row)) return "Needs you · approval";
  // Answered, with subagents, workers, cards or background jobs active.
  if ((row.mark === "working" || row.mark === "needs" || row.mark === "background") && (row.state === "idle" || row.state === "idle_jobs" || row.state === "stopped")) return MARK_WORDS[row.mark];
  if (row.mark === "working" && (row.state === "failed" || row.state === "undelivered")) return MARK_WORDS.working;
  if (row.state === "retrying") return retryWords(row.reason, true);
  if (Object.hasOwn(STATE_WORDS, row.state)) return STATE_WORDS[row.state];
  return row.mark && MARK_WORDS[row.mark];
}

/** Rust's row has taken in a new session's first message, or the line a fork opens with: until then it has no mark of its own, and the start's shows. */
export const begun = (row: Pick<Row, "running" | "finished" | "mark" | "state" | "items">, fork = false): boolean =>
  fork ? row.items > 0 : Boolean(row.running) || row.finished > 0 || Boolean(row.mark) || row.state === "stopped";

/** Its row sits in the sidebar's "Needs you" group: waiting on you, or failed [D79]. */
export const needsYou = (row: Pick<Row, "mark">) => row.mark === "needs" || row.mark === "amber";

/**
 * Whether a chat is listed in the Inbox, or in its space. A schedule's run is its schedule's, not one of the chats: only
 * a pinned one is in both, one that needs you in the Inbox, and one in a folder or, of a project, waiting in its space.
 * One that sets a schedule up is on the Scheduled page alone, unless pinned.
 */
export const listedIn = (at: "inbox" | "space", row: Pick<Row, "schedule" | "scheduling" | "pinned" | "mark" | "project" | "within">, within = row.within): boolean =>
  Boolean(row.pinned) || (!row.scheduling && (!row.schedule || (at === "inbox" ? needsYou(row) : Boolean(within) || (row.project !== null && row.mark === "needs"))));

/** Whether a session (or its workers) has live background processes or monitorings. */
export const hasBackground = (row: Pick<Row, "state" | "background" | "watches" | "workerBg">): boolean =>
  row.state === "idle_jobs" || (row.background?.length ?? 0) > 0 || (row.watches?.length ?? 0) > 0 || Boolean(row.workerBg);

/**
 * Whether a project row or strip square shows its one blue mark: a session under it needs you, failed, warned or
 * finished unseen, every kind the same mark [D844]; the open session left out.
 */
export const attentionOf = (rows: readonly Pick<Row, "id" | "mark">[], active: string | null) => rows.some((row) => row.id !== active && (row.mark === "needs" || row.mark === "amber" || row.mark === "unread"));

/** Which of `count` hues a project's tile takes: FNV-1a of its name, mixed (murmur3's finaliser) so names alike spread
 *  over the hues; the same name always gets the same hue. Their constants in decimal, as FNV publishes its own [D283]. */
export function hueOf(name: string, count: number): number {
  let hash = 2166136261;
  for (const char of name) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return ((hash ^ (hash >>> 16)) >>> 0) % count;
}

/** A project's initials for its badge: the first letters of its first two words, else its first two. */
export function projectInitials(name: string): string {
  const [first = "", second] = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = second === undefined ? [...first].slice(0, 2) : [[...first][0], [...second][0]];
  return letters.join("").toUpperCase();
}

/** "5 minutes ago", "2 hours ago", "3 days ago" (the old BranchPicker's). */
export function ago(atMs: number, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - atMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${plural(days, "day")} ago` : days < 365 ? `${plural(Math.floor(days / 30), "month")} ago` : `${plural(Math.floor(days / 365), "year")} ago`;
}
