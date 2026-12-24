// Workflow runs and job logs as Rust sends them to the desktop and phone, and what both say of them [D264].
import { lasted as short } from "./prs";

export type RunState = "success" | "failure" | "cancelled" | "skipped" | "action_required" | "neutral" | "running" | "queued";
export type Run = {
  id: number;
  title: string;
  workflow: string;
  number: number;
  attempt: number;
  event: string;
  actor: string | null;
  branch: string | null;
  sha: string;
  commit: string | null;
  pr: number | null;
  state: RunState;
  createdAtMs: number | null;
  startedAtMs: number | null;
  durationMs: number | null;
  url: string;
};
export type Workflow = { id: number; name: string; path: string };
export type Found = {
  query: string;
  okAt: number | null;
  error: string | null;
  total: number | null;
  runs: Run[];
};
export type Step = {
  number: number;
  name: string;
  state: RunState;
  startedAtMs: number | null;
  completedAtMs: number | null;
};
export type Job = {
  id: number;
  name: string;
  state: RunState;
  startedAtMs: number | null;
  completedAtMs: number | null;
  steps: Step[];
};
export type Annotation = {
  job: string;
  level: "failure" | "warning" | "notice" | null;
  title: string | null;
  message: string;
  path: string | null;
  line: number | null;
};
export type RunRead = {
  run: Run;
  jobs: Job[];
  annotations: Annotation[];
  okAt: number | null;
  error: string | null;
};
export type LogLine = {
  text: string;
  kind?: "error" | "warning" | "notice" | "command" | "debug";
  group?: LogLine[];
};


/** A read younger than the watch's quickest pace isn't asked again on open or focus [D207]. */
export const FRESH_MS = 30_000;
/** Proposed: a run still going is read again this often while its page is open. */
export const LIVE_MS = 10_000;

export const RUN_WORDS: Record<RunState, string> = {
  success: "Success",
  failure: "Failure",
  cancelled: "Cancelled",
  skipped: "Skipped",
  action_required: "Action required",
  neutral: "Neutral",
  running: "In progress",
  queued: "Queued",
};
export const STATUSES = [
  ["queued", "Queued"],
  ["in_progress", "In progress"],
  ["waiting", "Waiting"],
  ["success", "Success"],
  ["failure", "Failure"],
  ["cancelled", "Cancelled"],
  ["skipped", "Skipped"],
  ["action_required", "Action required"],
  ["timed_out", "Timed out"],
].map(([value, label]) => ({ value: `is:${value}`, label }));

/** The query's words, a quoted one ("Bump Go") whole, as Rust reads them. */
const tokens = (query: string) => query.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
const keyOf = (word: string) => word.split(":")[0].replace(/^status$/, "is");
export const wordOf = (query: string, key: string) => tokens(query).find((w) => keyOf(w) === key);
/** The query with `word` in place of the one of its kind; picking the one already there takes it away. */
export const withWord = (query: string, word: string) => {
  const rest = tokens(query).filter((w) => keyOf(w) !== keyOf(word));
  return (wordOf(query, keyOf(word)) === word ? rest : [...rest, word]).join(" ");
};
const quoted = (key: string, value: string) => `${key}:${/\s/.test(value) ? `"${value}"` : value}`;
export const named = (name: string) => quoted("workflow", name);
/** What a filter offers: every event, branch or actor the reads held. */
export const choices = (reads: Partial<Record<string, Found>>, key: "event" | "branch" | "actor") =>
  [...new Set(Object.values(reads).flatMap((f) => f?.runs.map((run) => run[key]) ?? []))]
    .filter((v): v is string => !!v)
    .sort()
    .map((v) => ({ value: quoted(key, v), label: v }));

/** "Commit 3d5a9e3 pushed by ana", "Pull request #12 by ana", "Scheduled", as GitHub's runs list says how each began; `pr` goes between. */
export function began(run: Run): { how: string; pr: number | null; by: string } {
  const by = run.actor ? ` by ${run.actor}` : "";
  if (run.event === "push") return { how: `Commit ${run.sha.slice(0, 7)} pushed`, pr: null, by };
  if (run.event === "schedule") return { how: "Scheduled", pr: null, by: "" };
  if (run.event === "workflow_dispatch") return { how: "Manually run", pr: null, by };
  if (run.event.startsWith("pull_request")) return { how: "Pull request", pr: run.pr, by };
  return { how: run.event.replaceAll("_", " "), pr: null, by };
}

export const going = (state: RunState) => state === "running" || state === "queued";
/** "12s", "4m 05s", then "3h 20m" and "2d 4h": a run can wait days for an approval. */
export const duration = (ms: number) =>
  ms < 3_600_000 ? short(ms) : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)}h ${Math.floor(ms / 60_000) % 60}m` : `${Math.floor(ms / 86_400_000)}d ${Math.floor(ms / 3_600_000) % 24}h`;
export const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
/** A run's wait or length: done, as GitHub kept it; going, from its start until now. */
export const lasted = (run: Run, now: number) => run.durationMs ?? (run.startedAtMs !== null && going(run.state) ? now - run.startedAtMs : null);
/** A job's or step's length so far. */
export const span = ({ startedAtMs, completedAtMs }: Job | Step, now: number) => (startedAtMs === null ? null : (completedAtMs ?? now) - startedAtMs);

/** Re-run's confirm: all its jobs or only the failed ones, on GitHub, once asked [D264]. */
export const rerunWords = (run: Run, failed: boolean) => ({
  title: failed ? "Re-run failed jobs?" : "Re-run all jobs?",
  body: `${run.workflow} #${run.number} runs ${failed ? "its failed jobs, and the jobs they need," : "every job"} again on GitHub.`,
  confirm: failed ? "Re-run failed jobs" : "Re-run all jobs",
});
