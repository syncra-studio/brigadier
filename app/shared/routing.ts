// Settings › Routing's table as Rust's `routing` gives it, and the words both apps say of it: the desktop's
// (settings/routing*.tsx) and the phone's (mobile/src/settings/Routing.tsx) [D383, D103].
import { effortLabel } from "./session/composer";

/** One place in a job's order (C5); `effort` null is the model's own default. */
export type Entry = { agent: string; model: string; effort: string | null };
/** A rule, added from menus and exact [D338, D341]: never a model, or never above an effort (on one agent, or every one). */
export type Rule = { never: "model"; agent: string; model: string } | { never: "above"; effort: string; agent: string | null };
/** A job: its name, the line agents read to pick it, and the models it tries in order [D383, D387]. */
export type Job = { name: string; for: string; entries: Entry[] };
/** Brigadier's offer, from facts it can see [D383, D386]; `job` null is the quiet line under Jobs. */
export type Offer = { id: string; job: string | null; kind: "newer" | "results" | "mark" | "alias"; title: string; facts: string; done: string };
/** What each job would run now, by its name: its row's line, and each model's quota or why it can't run, by `agent/model`. */
export type Now = Readonly<Record<string, { runs: string; entries: Readonly<Record<string, { text: string | null; off: boolean }>> }>>;
/** Rust's routing table (C5): the jobs in your order, the rules, the review switch, the model images go to first (null: automatic), the open offers and the page's grey lines. */
export type Routing = { jobs: Job[]; rules: Rule[]; review: boolean; images?: { agent: string; model: string } | null; offers: Offer[]; notes: { review: string; rules: string }; now?: Now };

/** The page's line. */
export const ROUTING_LINE = "Which models do which job, the rules every model follows, and how their work went. Changes apply to new work only.";

/** The page's rows, for Settings search; the page draws these words. */
export const ROUTING_ROWS = {
  jobs: { label: "Jobs", description: "Your agents start each worker on the job that fits. Each job tries its models in your order: the next runs only when one is out of quota or can't run." },
  review: {
    label: "Adversarial review",
    description: "Another company's agent tries to break risky, large or flagged changes, and plans, before you get them. Small changes and docs skip it; each result says why.",
  },
  images: { label: "Images", description: "Images your agents are asked to make or edit go to this model first, else to another that makes images." },
  rules: { label: "Rules", description: "Every model Brigadier starts follows these" },
  results: { label: "Your results", description: "Per job, how much of each model's work was merged and kept. Credited to the model that really ran." },
} as const;

/** "Never use Opus 5.5", "Never go above High effort", "… on Claude"; `named` gives a model's name. */
export function ruleTitle(rule: Rule, groups: readonly { provider: string; label: string; short?: string | null }[], named: (agent: string, model: string) => string): string {
  if (rule.never === "model") return `Never use ${named(rule.agent, rule.model)}`;
  const group = groups.find((each) => each.provider === rule.agent);
  return `Never go above ${effortLabel(rule.effort)} effort${group ? ` on ${group.short ?? group.label}` : ""}`;
}

/** What the table's change sends: all four of its keys, as Rust takes them. */
export const routingArgs = (table: Routing, change: Partial<Pick<Routing, "jobs" | "rules" | "review" | "images">>) =>
  ["routing", "set", JSON.stringify({ jobs: table.jobs, rules: table.rules, review: table.review, images: table.images ?? null, ...change })];
