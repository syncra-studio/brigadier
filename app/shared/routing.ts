// Settings › Routing's table as Rust's `routing` gives it, and the words both apps say of it [D383, D103].
import { effortLabel } from "./session/composer";

/** One place in a job's order (C5); `effort` null is Auto (the orchestrator chooses effort per worker). */
export type Entry = { agent: string; model: string; effort: string | null };

/**
 * A job: its stable id, display name, the line agents read to pick it, optional instructions, and the models it tries now, in order [D383, D387]; none where it can use none.
 * `mode`: Brigadier's pick or the user's own order; `own`: the user's order, kept whole while Brigadier picks (it may hold
 * models `entries` leaves out); `on`: what its benchmarks judge ("coding"), null where it has none of its own;
 * `kept`: the user switched back to its first model over a clearly better one.
 */
export type Job = { id: string; name: string; for: string; instructions?: string; entries: Entry[]; mode: "auto" | "yours"; own: Entry[] | null; on: string | null; kept?: boolean };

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
  /** The score this job ranks the model by; null where it has none. */
  points: number | null;
};

/** What a job would run right now, with structured active/skipped details and per-entry states. Review's `active` is of another company than the code's. */
export type NowJob = {
  runs: string;
  active?: { agent: string; model: string; name: string; effort: string | null; auto: boolean } | null;
  skipped?: { name: string; reason: string } | null;
  entries: Readonly<Record<string, NowEntry>>;
};

/** What each job would run now, keyed by job name. */
export type Now = Readonly<Record<string, NowJob>>;

/** What changed and is told once, by job id: a job Brigadier moved to another model, and a clearly better one, or one about as good for less (`cheaper`), offered to an order of the user's. `back`: it can switch back. */
export type News = {
  moved: { job: string; from: Entry; to: Entry; on: string | null; back: boolean }[];
  offers: { job: string; entry: Entry; on: string; cheaper: boolean }[];
};

/** Rust's routing table (C5): who picks the models, jobs in user order, rules, the review switch, news and dynamic notes. */
export type Routing = { picks: "brigadier" | "me"; jobs: Job[]; rules: Rule[]; review: boolean; news: News; notes: { review: string }; now?: Now };

/** Built-in stable job IDs. */
export const CODE_ID = "code";
export const REVIEW_ID = "review";
export const IMAGES_ID = "images";
const BUILT_IN: readonly string[] = ["orchestrate", CODE_ID, "debug", "quick", REVIEW_ID, IMAGES_ID];
/** Whether a job comes with Brigadier: it keeps its name and can't be deleted. */
export const isBuiltIn = (job: Pick<Job, "id">) => BUILT_IN.includes(job.id);
/** Whether a job is a system job (Review or Images), kept after the others. */
export const isSystemJob = (job: Pick<Job, "id">) => job.id === REVIEW_ID || job.id === IMAGES_ID;

/** The page's rows, for Settings search; the page draws them under these labels. */
export const ROUTING_ROWS = {
  picks: { label: "Who picks the models", description: "Brigadier picks, or I pick", formerly: ["LMArena votes", "Automatic"] },
  jobs: { label: "Jobs", description: "Which model does each kind of work", formerly: ["Work jobs", "Who does what now", "Model order"] },
  review: { label: "Review", description: "Another company's model checks finished code before you get it", formerly: ["Adversarial review", "System jobs"] },
  images: { label: "Images", description: "Only models that make images", formerly: ["System jobs"] },
  rules: { label: "Rules", description: "They hold for every job, whoever picks." },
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
export const MAX_JOB_INSTRUCTIONS = 2000;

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

/** What the table's change sends: who picks, jobs (with ids), rules and review. */
export const routingArgs = (table: Routing, change: Partial<Routing>) => {
  const { picks, jobs, rules, review } = { ...table, ...change };
  return ["routing", "set", JSON.stringify({ picks, jobs, rules, review })];
};
