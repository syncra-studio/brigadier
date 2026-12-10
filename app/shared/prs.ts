// A session's pull requests, as the desktop's panel and the phone both name them [D143, D160, D168, D202].
import { macWord } from "./files";

/** A PR's state as the host says it, wherever a PR shows [D202]: never Ready for one waiting on review. */
export const STATE_WORDS: Record<"open" | "draft" | "merged" | "closed", string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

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
  detach: "Detach from this chat",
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
