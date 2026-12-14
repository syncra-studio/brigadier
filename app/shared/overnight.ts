/** Shared wire types and plain words for tool-sealed Overnight receipts and the Morning Summary / Comparison view. */

export type ReceiptVerdict = "ready" | "fine" | "needs_work";

export type ReceiptShot = {
  viewport: string;
  width: number;
  height: number;
  attachment: string;
  broken?: number;
  weak?: number;
};

export type ReceiptAudit = {
  at: number;
  url: string;
  fresh: boolean;
  stale_reason?: string | null;
  broken: number;
  weak: number;
  timings?: { total_ms?: number; load_ms?: number };
  viewports: {
    name: string;
    width: number;
    height: number;
    broken: number;
    weak: number;
    blank: boolean;
    ms?: number;
  }[];
};

export type ReceiptReview = {
  rounds: number;
  incomplete: number;
  flagged: number;
  fixed: number;
  deferred: number;
  rejected: number;
  stale: boolean;
  reviewers: {
    id: string;
    agent: string;
    model: string;
    verdict: string;
    flagged: number;
    fixed: number;
    deferred: number;
    rejected: number;
  }[];
};

export type ReceiptInvariant = {
  status: "passed" | "failed" | "stale" | "missing" | "unverified";
  statement?: string;
  positive_exit?: number | null;
  negative_exit?: number | null;
  repo_clean?: boolean;
  duration_ms?: number;
  reason?: string;
  at?: number;
  head?: string | null;
};

export type ReceiptChecks = {
  status: "passed" | "failed" | "stale" | "unverified" | "none";
  command?: string;
  exit?: number | null;
  at?: number;
  fresh: boolean;
};

export type OvernightReceipt = {
  sealed: boolean;
  at: number;
  compute_ms: number;
  verdict: ReceiptVerdict;
  blockers: string[];
  warnings: string[];
  head?: string | null;
  dirty: boolean;
  try_first: string[];
  hero?: ReceiptShot | null;
  viewport_shots?: ReceiptShot[];
  audit?: ReceiptAudit | null;
  screenshots: { valid: number; blank: number; stale: number };
  urls: { started: string[]; tested: string[]; report?: string | null; matched: boolean };
  checks: ReceiptChecks;
  review: ReceiptReview;
  invariant: ReceiptInvariant;
};

export type MorningRun = {
  id: string;
  title: string;
  state: "night" | "done";
  since: number;
  at: number;
  ms: number;
  summary: string;
  project?: { id: string; name: string; tint?: number | null } | null;
  branch?: string | null;
  done_count: number;
  total_count: number;
  decided_count: number;
  receipt: OvernightReceipt;
};

export const VERDICT_LABEL: Record<ReceiptVerdict, string> = {
  ready: "Ready",
  fine: "Fine",
  needs_work: "Needs work",
};

export const VERDICT_BADGE: Record<ReceiptVerdict, "success" | "warning" | "destructive"> = {
  ready: "success",
  fine: "warning",
  needs_work: "destructive",
};

export const INVARIANT_LABEL: Record<ReceiptInvariant["status"], string> = {
  passed: "Passed",
  failed: "Failed",
  stale: "Stale",
  missing: "Not run",
  unverified: "Unverified",
};

export const RECEIPT_WORDS = {
  title: "Morning summary",
  compare: "Compare runs",
  summaryTab: "Summary",
  compareTab: "Compare",
  blockers: "Why it's not ready",
  warnings: "Notes",
  tryFirst: "Try first",
  mustNotBreak: "Must not break",
  review: "Cross-model review",
  browserAudit: "Browser audit",
  openChat: "Open chat",
  reviewChanges: "Review changes",
  addToCompare: "Compare",
  inCompare: "Comparing",
  noRuns: "No overnight runs yet",
  noRunsDetail: "Turn on Overnight in any chat before you step away to see sealed morning receipts here.",
  pickToCompare: "Pick 2 or 3 runs to compare side by side",
  flagged: (n: number) => `${n} flagged`,
  fixed: (n: number) => `${n} fixed`,
  deferred: (n: number) => `${n} deferred`,
  rejected: (n: number) => `${n} rejected`,
  auditCounts: (broken: number, weak: number, vps: number) =>
    `${vps} ${vps === 1 ? "viewport" : "viewports"} · ${broken} broken · ${weak} weak`,
} as const;

export function reviewTallyText(r: ReceiptReview): string {
  if (r.rounds === 0 && r.incomplete === 0 && r.flagged === 0) return "No review recorded";
  const parts = [RECEIPT_WORDS.flagged(r.flagged), RECEIPT_WORDS.fixed(r.fixed), RECEIPT_WORDS.deferred(r.deferred)];
  if (r.rejected > 0) parts.push(RECEIPT_WORDS.rejected(r.rejected));
  return parts.join(" · ");
}
