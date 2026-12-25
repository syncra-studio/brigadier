// A session's pull requests, as the desktop's panel and the phone both name them [D143, D160, D168, D202].
import { macWord } from "./files";
import type { PrItem, PrReviewer, PrThread, PullRequest } from "./pull-requests";
import { failure } from "./session/run";

/** A PR's state as the host says it, wherever a PR shows [D202]: never Ready for one waiting on review. */
export const STATE_WORDS: Record<"open" | "draft" | "merged" | "closed", string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/** Each file's review threads, the sent reviews' then the viewer's unsent review's (which the Conversation leaves out), at
 * their first comment's line: none for one outdated. */
export function threadsByFile(pr: PullRequest): Map<string, { thread: PrThread; line: number | null }[]> {
  const first = new Map(pr.comments.map((comment) => [comment.id, comment]));
  const grouped = new Map<string, { thread: PrThread; line: number | null }[]>();
  for (const thread of [...(pr.timeline ?? []).flatMap((item) => (item.kind === "review" ? item.threads : [])), ...(pr.drafts ?? [])]) {
    const said = first.get(thread.comments[0] ?? "");
    if (!thread.path || !said) continue;
    grouped.set(thread.path, [...(grouped.get(thread.path) ?? []), { thread, line: said.line }]);
  }
  return grouped;
}

/** "20 s ago", "14 min ago", "3 h ago", "2 d ago", as the PR page says them. */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** How long a check ran: "31s", "2m 13s"; rounded to the second first, so 119.5 s is "2m 00s". */
export function lasted(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Merge pull request's methods, each its confirm's words [D164]. */
export const MERGE_METHODS = [
  { value: "squash", label: "Squash", confirm: "Squash and merge" },
  { value: "merge", label: "Merge commit", confirm: "Create merge commit" },
  { value: "rebase", label: "Keep each commit", confirm: "Merge each commit" },
] as const;

/** Under them: the host merges only the commit shown [D1077]. */
export const MERGE_NOTE = "It won't merge if someone pushed changes you haven't seen here.";

/** Submit review's decisions [D166]. */
export const REVIEW_DECISIONS = [
  { value: "approve", label: "Approve" },
  { value: "comment", label: "Comment" },
  { value: "changes", label: "Request changes" },
] as const;

/** A reviewer's and a check's state, in words. */
export const REVIEW_WORDS = { approved: "Approved", changes: "Changes requested", commented: "Commented", requested: "Waiting for review" };
export const CHECK_WORDS = { failed: "Failed test", running: "Check running", passed: "Passed test", skipped: "Skipped test" };
/** What a review said, on the timeline. */
export const reviewDid = (state: string) => (state === "approved" ? "approved these changes" : state === "changes" ? "requested changes" : "reviewed");
/** The timeline's plain events, in words [D165]. */
export const DID: Partial<Record<PrItem["kind"], string>> = {
  closed: "closed this pull request",
  reopened: "reopened this pull request",
  ready: "marked this pull request as ready for review",
  draft: "converted this pull request to draft",
  force_pushed: "force-pushed the branch",
  merged: "merged this pull request",
};

/** A timeline entry's words after who did it; a comment's and a review's are their cards, and a commits' its fold. */
export function itemWords(item: PrItem): string {
  switch (item.kind) {
    case "review":
      return reviewDid(item.state);
    case "requested":
      return `requested a review from ${item.who.filter(Boolean).join(", ")}`;
    case "dismissed":
      return `dismissed ${item.who ?? "a"} review`;
    case "deployed":
      return `deployed to ${item.env ?? "an environment"}`;
    case "mentioned":
      return `mentioned this in #${item.number ?? ""}${item.title ? ` ${item.title}` : ""}`;
    case "deleted":
      return `deleted the ${item.branch ?? "head"} branch`;
    default:
      return DID[item.kind] ?? "";
  }
}

/** Why Merge can't be pressed now; null when it can [D164]. */
export function mergeBlocked(pr: PullRequest): string | null {
  if (pr.state === "closed") return "Reopen this pull request before merging";
  if (pr.state === "draft") return "Mark this pull request ready for review before merging";
  if (pr.blockers?.conflicts || pr.mergeState === "dirty") return "Resolve merge conflicts before merging";
  if (pr.checks.some((check) => check.state === "failed")) return "Fix failing checks before merging";
  if (pr.checks.some((check) => check.state === "running")) return "Wait for checks to finish before merging";
  if (pr.mergeState === "blocked") return "This pull request can’t be merged yet";
  if (!pr.mergeState || pr.mergeState === "unknown") return `${pr.host || "The host"} is still checking whether this can be merged`;
  return null;
}

/** `host <whose> <verb> <ref> …`, a PR's read or write as Rust takes it [D164–D166]: whose, the chat it is in, or `@`. */
export const prArgs = (whose: string, verb: string, ref: string, ...rest: string[]) => ["host", whose, verb, ref, ...rest];

/** A PR's page's one main action, as the desktop's toolbar ranks them [D164–D166]. */
export type PrPrimary = "ready" | "merge" | "approve" | "update" | "merge-blocked" | "reopen" | null;

/**
 * What a PR's page can do now, from the host's read: the main action, and the facts its other actions turn on. Your
 * own PR only comments, or discards its pending review; a reviewer's own review shows once given.
 */
export function prActions(pr: PullRequest) {
  const live = pr.state === "open" || pr.state === "draft";
  const blocked = mergeBlocked(pr);
  const pending = pr.pending?.count ?? 0;
  const mine = pr.reviewers.find((r) => r.login === pr.viewer && r.state !== "requested") ?? null;
  const behind = pr.state === "open" && (pr.mergeState === "behind" || pr.status === "behind");
  const conflicts = pr.state === "open" && (Boolean(pr.blockers?.conflicts) || pr.mergeState === "dirty");
  const canReview = live && !(pr.authored && !pending);
  const primary: PrPrimary =
    pr.state === "draft" ? "ready"
    : pr.state === "open" && !blocked ? "merge"
    : pr.state === "open" && !pr.authored && !mine ? "approve"
    : behind ? "update"
    : pr.state === "open" ? "merge-blocked"
    : pr.state === "closed" && pr.canEdit ? "reopen"
    : null;
  return { live, blocked, pending, mine, behind, conflicts, canReview, primary };
}

/** What a reviewer's row offers: you take yourself off a request; on your own open PR, ask a given review again. */
export function reviewerActions(pr: PullRequest, reviewer: PrReviewer): { title: string; verb: "remove" | "rerequest" }[] {
  return [
    ...(reviewer.login === pr.viewer && reviewer.state === "requested" ? [{ title: "Remove me", verb: "remove" as const }] : []),
    ...(reviewer.state !== "requested" && pr.state === "open" && pr.authored ? [{ title: "Re-request review", verb: "rerequest" as const }] : []),
  ];
}

/** A PR write the computer didn't take, in words: the phone's own refusals said plainly, else the host's words. */
export function prRefused(reply: Record<string, any>): string {
  if (reply.error === "Not from the phone") return "This change can't be made from the phone. Make it on your computer.";
  // Not freshly signed: its signature was refused or ran out.
  if (reply.error === "Needs Face ID") return "This change wasn't signed in time. Try again.";
  if (reply.error === "closed") return "The connection to your computer dropped. Check the pull request before trying again.";
  return failure(reply);
}

/** A PR or MR named by a pasted link or shorthand (`host/path#n` or `owner/name#n`), as its ref; null for anything else [D160]. */
export function pastedRef(text: string): string | null {
  const t = text.trim();
  const gl = /^(?:https?:\/\/)?([^/\s]+)\/([^\s#?]+?)(?:\/-\/merge_requests|\/merge_requests)\/(\d+)(?:[/?#].*)?$/.exec(t);
  if (gl && gl[2]!.includes("/") && !gl[2]!.includes("//")) return `${gl[1]}/${gl[2]}#${gl[3]}`;
  const bb = /^(?:https?:\/\/)?([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull-requests\/(\d+)(?:[/?#].*)?$/.exec(t);
  if (bb) return `${bb[1]}/${bb[2]}/${bb[3]}#${bb[4]}`;
  const gh = /^(?:https?:\/\/)?([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(t);
  if (gh) return `${gh[1]}/${gh[2]}/${gh[3]}#${gh[4]}`;
  if (!/^https?:\/\//i.test(t)) {
    const full = /^([^\s/#@]+[:.][^\s/#@]+)\/([^\s#]+)#(\d+)$/.exec(t);
    if (full && full[2]!.includes("/") && !full[2]!.startsWith("/") && !full[2]!.endsWith("/") && !full[2]!.includes("//")) {
      return `${full[1]}/${full[2]}#${full[3]}`;
    }
  }
  const short = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t);
  return short ? `github.com/${short[1]}/${short[2]}#${short[3]}` : null;
}

const BITBUCKET_SERVER_PR = /^https?:\/\/[^/\s]+\/projects\/[^/\s]+\/repos\/[^/\s]+\/pull-requests\/\d+(?:[/?#].*)?$/i;

/** Whether `url` is a pull or merge request page on GitHub, GitLab or Bitbucket (including self-hosted). */
export function isPrUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  return BITBUCKET_SERVER_PR.test(trimmed) || pastedRef(trimmed.replace(/^https?:\/\//i, (s) => s.toLowerCase())) !== null;
}

/** A pasted pull request link or shorthand (`owner/name#n`, `host/path#n`) as its host web URL; null for anything else. */
export function pastedPrUrl(text: string): string | null {
  const ref = pastedRef(text);
  if (!ref) return null;
  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/\/(?:-\/merge_requests|merge_requests|pull-requests|pull)\/\d+/.test(trimmed)) return `https://${trimmed}`;
  const [repoPath, num] = ref.split("#");
  const slash = repoPath!.indexOf("/");
  const host = repoPath!.slice(0, slash);
  const path = repoPath!.slice(slash + 1);
  const lc = host.toLowerCase();
  const seg = lc === "gitlab.com" || lc.includes("gitlab") ? "-/merge_requests" : lc === "bitbucket.org" || lc.includes("bitbucket") ? "pull-requests" : "pull";
  return `https://${host}/${path}/${seg}/${num}`;
}

/** The words of Create PR and Attach pull request [D168, D169]. */
export const PR_WORDS = {
  title: "Pull requests",
  none: "No pull requests for this chat yet.",
  create: "Create PR",
  createDraft: "Create draft PR",
  attach: "Attach pull request",
  attachHint: "Paste a pull request link, owner/name#n or #n.",
  newBranch: "New branch",
  commit: "Commit and push local changes",
  titleField: "Title",
  message: "Message",
  // The phone sends its text as written: the Mac's message writer would change it after the signature.
  messageHint: "Description",
  noBase: (mac = true) => `Brigadier couldn't name the branch this lands into. Create it on your ${macWord(mac)}.`,
  onBase: (mac = true) => `This chat is on the branch it would land into. Create it on your ${macWord(mac)}, with a new branch.`,
  merged: "Merged PRs",
  hideMerged: "Hide merged PRs",
  ask: "Create this pull request?",
  askBody: "It publishes the branch and opens the pull request as shown.",
};
