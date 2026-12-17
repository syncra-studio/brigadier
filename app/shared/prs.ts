// A session's pull requests, as the desktop's panel and the phone both name them [D143, D160, D168, D202].
import { macWord } from "./files";
import type { PrItem, PullRequest } from "./pull-requests";

/** A PR's state as the host says it, wherever a PR shows [D202]: never Ready for one waiting on review. */
export const STATE_WORDS: Record<"open" | "draft" | "merged" | "closed", string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/** "20 s ago", "14 min ago", "3 h ago", "2 d ago", as the PR page says them. */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Merge pull request's methods, each its confirm's words [D164]. */
export const MERGE_METHODS = [
  { value: "squash", label: "Squash", confirm: "Squash and merge" },
  { value: "merge", label: "Merge commit", confirm: "Create merge commit" },
  { value: "rebase", label: "Do not squash", confirm: "Merge without squashing" },
] as const;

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
