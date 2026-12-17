// Settings › Routing's table as Rust's `routing` gives it, and the words both apps say of it [D383, D103].
import { effortLabel } from "./session/composer";

/** One place in a job's order (C5); `effort` null is Auto (the orchestrator chooses effort per worker). */
export type Entry = { agent: string; model: string; effort: string | null };

/** A job: its stable id, display name, the line agents read to pick it, and the models it tries in order [D383, D387]. */
export type Job = { id: string; name: string; for: string; entries: Entry[] };

/** A rule: a model never used, an effort never gone above (`agent` null: every agent's), or the user's own words, which leads read. */
export type Rule =
  | { never: "model"; agent: string; model: string }
  | { never: "above"; effort: string; agent: string | null }
  | { never?: undefined; custom: string };

/** Structured live quota/availability state for one entry in a job. */
export type NowEntry = {
  text: string | null;
  off: boolean;
  full?: boolean;
  used?: number | null;
  window?: string | null;
  resets?: number | null;
  account?: string | null;
};

/** What a job would run right now, with structured active/skipped details and per-entry states. */
export type NowJob = {
  runs: string;
  active?: { agent: string; model: string; name: string; effort: string | null; auto: boolean } | null;
  skipped?: { name: string; reason: string } | null;
  entries: Readonly<Record<string, NowEntry>>;
};

/** What each job would run now, keyed by job name. */
export type Now = Readonly<Record<string, NowJob>>;

/** Rust's routing table (C5): jobs in user order, rules, adversarial review switch, and dynamic notes. */
export type Routing = { jobs: Job[]; rules: Rule[]; review: boolean; notes: { review: string }; now?: Now };

/** Built-in stable job IDs. */
export const WORK_JOB_IDS = ["code", "debug", "web", "drive", "quick"] as const;
export const REVIEW_ID = "review";
export const IMAGES_ID = "images";
export const REVIEW_JOB = "Review";
export const IMAGES_JOB = "Images";

/** Whether a job is a system job (Review or Images), shown in its own section and not named with `--job`. */
export const isSystemJob = (job: Pick<Job, "id" | "name">): boolean =>
  job.id === REVIEW_ID || job.id === IMAGES_ID || job.name === REVIEW_JOB || job.name === IMAGES_JOB;

/** The page's subtitle. */
export const ROUTING_LINE =
  "Which models handle each kind of work for workers, reviews and failover. Effort defaults to Auto so the lead picks per task—pin any model anytime.";

/** The page's rows, for Settings search; the page draws these words. */
export const ROUTING_ROWS = {
  jobs: {
    label: "Work jobs",
    description:
      "Leads start each worker on the job that fits and pick effort when a model is on Auto. Each job tries its models in order; the next runs only when one is full or unavailable.",
  },
  review: {
    label: "Adversarial review",
    description:
      "Another company's agent tries to break risky, large or flagged changes, and plans, before you get them. Small changes and docs skip it; each result says why.",
  },
  images: {
    label: "Images",
    description: "Image work when your agent has no image tool of its own: only models that make images, tried in your order.",
  },
  rules: {
    label: "Rules",
    description:
      "Model and effort rules hold for everything Brigadier runs. Rules in your own words go to every lead. Both reach running work too.",
  },
} as const;

/** Starter templates offered when creating a new custom job. */
export const JOB_TEMPLATES: readonly { name: string; for: string }[] = [
  { name: "Frontend & UI", for: "Building layouts, styling, components, animations, and visual polish." },
  { name: "Security audit", for: "Checking auth, permissions, secrets, and sandbox boundaries without editing." },
  { name: "Docs & writing", for: "Release notes, README updates, technical docs, and plain-language copy." },
  { name: "Local / private", for: "Sensitive tasks that stay on local Ollama, LM Studio, or private models." },
];

/** Maximum limits enforced by Rust `routing/jobs.rs`. */
export const MAX_JOBS = 12;
export const MAX_JOB_NAME = 40;
export const MAX_JOB_FOR = 160;

/** The longest rule in the user's own words, as Rust `routing/rules.rs` holds it. */
export const MAX_RULE = 300;

/** "Never use <model> on <agent>", "Never go above High effort on <agent>", or the user's own words. `named` gives a model's name. */
export function ruleTitle(
  rule: Rule,
  groups: readonly { provider: string; label: string; short?: string | null }[],
  named: (agent: string, model: string) => string,
): string {
  if (!rule.never) return rule.custom;
  // An agent turned off isn't in `groups`: its id, never as if the rule were every agent's.
  const group = groups.find((each) => each.provider === rule.agent);
  const on = rule.agent ? ` on ${group?.short ?? group?.label ?? rule.agent}` : "";
  return rule.never === "model" ? `Never use ${named(rule.agent, rule.model)}${on}` : `Never go above ${effortLabel(rule.effort)} effort${on}`;
}

/** What the table's change sends: jobs (with ids), rules and review. */
export const routingArgs = (table: Routing, change: Partial<Pick<Routing, "jobs" | "rules" | "review">>) =>
  ["routing", "set", JSON.stringify({ jobs: table.jobs, rules: table.rules, review: table.review, ...change })];

/** Why a built-in job keeps its name, keyed by id or legacy name. */
export const FIXED_JOBS: Readonly<Record<string, string>> = {
  code: "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  debug: "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  web: "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  drive: "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  quick: "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  [REVIEW_ID]: "Adversarial review runs on this job, so it can't be renamed or deleted.",
  [IMAGES_ID]: "Image work runs on this job, so it can't be renamed or deleted. Only models that make images can be added.",
  "Write code": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Debug & codebase research": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Look into the codebase": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Web research": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Research the web": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Drive apps & devices": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Drive apps & quick actions": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  "Quick actions": "This is a built-in job, so it keeps its name. You can reorder it and edit its description and models.",
  [REVIEW_JOB]: "Adversarial review runs on this job, so it can't be renamed or deleted.",
  [IMAGES_JOB]: "Image work runs on this job, so it can't be renamed or deleted. Only models that make images can be added.",
};

/** Whether `job` is a built-in job whose name cannot be changed or deleted. */
export const fixedReason = (job: Pick<Job, "id" | "name">): string | undefined =>
  (Object.hasOwn(FIXED_JOBS, job.id) ? FIXED_JOBS[job.id] : undefined) ??
  (Object.hasOwn(FIXED_JOBS, job.name) ? FIXED_JOBS[job.name] : undefined);
