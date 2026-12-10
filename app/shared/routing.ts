// Settings › Routing's table as Rust's `routing` gives it, and the words both apps say of it [D383, D103].

/** One place in a job's order (C5); `effort` null is the model's own default. */
export type Entry = { agent: string; model: string; effort: string | null };
/** A job: its name, the line agents read to pick it, and the models it tries in order [D383, D387]. */
export type Job = { name: string; for: string; entries: Entry[] };
/** What each job would run now, by its name: its row's line, and each model's quota or why it can't run, by `agent/model`. */
export type Now = Readonly<Record<string, { runs: string; entries: Readonly<Record<string, { text: string | null; off: boolean }>> }>>;
/** Rust's routing table (C5): the jobs in your order (Images among them), the review switch and the page's grey line. */
export type Routing = { jobs: Job[]; rules?: unknown[]; review: boolean; notes: { review: string }; now?: Now };

/** The page's line. */
export const ROUTING_LINE = "Which models do which job for workers, reviews and quota failover. Your chat picker stays manual; changes apply to new work only.";

/** The page's rows, for Settings search; the page draws these words. */
export const ROUTING_ROWS = {
  jobs: { label: "Jobs", description: "Your agents start each worker on the job that fits. Each job tries its models in your order: the next runs only when one is out of quota or can't run." },
  review: {
    label: "Adversarial review",
    description: "Another company's agent tries to break risky, large or flagged changes, and plans, before you get them. Small changes and docs skip it; each result says why.",
  },
  images: { label: "Images", description: "The job images your agents are asked to make or edit go to: only models that make images, tried in your order." },
} as const;

/** What the table's change sends: jobs, empty rules for wire compatibility, and review, as Rust takes them. */
export const routingArgs = (table: Routing, change: Partial<Pick<Routing, "jobs" | "review">>) =>
  ["routing", "set", JSON.stringify({ jobs: table.jobs, rules: [], review: table.review, ...change })];

/** The job reviews run on, and the one image work runs on: by their names, so neither is renamed or deleted (spec §2, D298). */
export const REVIEW_JOB = "Review";
export const IMAGES_JOB = "Images";
/** Why a seeded job keeps its name, by its name: the desktop's routing-jobs.tsx words. */
export const FIXED_JOBS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(["Write code", "Look into the codebase", "Research the web", "Plan and orchestrate", "Quick actions"].map((name) => [name, "This is one of the default jobs, so it can't be renamed or deleted."])),
  [REVIEW_JOB]: "Adversarial review runs on this job by its name, so it can't be renamed or deleted.",
  [IMAGES_JOB]: "Image work runs on this job by its name, so it can't be renamed or deleted. Only models that make images can be added.",
};
