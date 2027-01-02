// The cards that wait on the user, as Rust sends them [D58].
import type { Draft } from "./draft";
import type { ApprovalAction } from "./thread";

/** An approval as Rust sends it (msgs/w18-fields-4.md, boss D177). Agent text (`reason`, `body`) passes as is. */
export type PendingApproval = {
  id: string;
  action: ApprovalAction;
  /** The asker's one-line reason; null: the plain question. */
  reason: string | null;
  command?: string;
  /** Only when the command runs outside the session's own folders. */
  cwd?: string | null;
  /** Files to edit; for a command, what it asks beyond its sandbox. */
  paths?: string[];
  /** A landing's diff stat. */
  files?: { path: string; insertions: number; deletions: number; binary: boolean }[];
  branch?: string;
  /** A network request's host, when that's all it asks. */
  host?: string;
  /** A tool's raw input, when there's no command or paths. */
  input?: string;
  /** Prose: a plan, a message to another session, a browser step's details, an action's details. */
  body?: string;
  /** The browser tab, or a window of it, a browser step is on. */
  tab?: string;
  /** A message's target session. */
  to?: string;
  /** What "Allow for this session" covers: a command prefix, a folder, a host. */
  grant?: { scope: "command" | "edits" | "network" | "tool" | "site"; pattern: string } | null;
  /** What "Allow in this project" covers: a whole command, a folder, a host, a tool; none: it can't be allowed there. */
  lasting?: Covers | null;
  /** The subagent that asks, by its title. */
  agent?: string;
  /** A plan its adversarial review holds: the reviewer, a worker, and its model's name (§6). */
  review?: { by: string; name: string; /** Its reviewer waits on the user (proposed, C71). */ waits?: boolean };
  /** A plan's review line: "Plan reviewed by ‹model›: 5 findings, 4 fixed, 1 rejected", or "Review didn't run: ‹why›". */
  reviewed?: string;
  /** Brigadier allowed it itself: a delete inside the chat's own folders. */
  by?: "brigadier";
  /** A plan sent back, kept while its agent revises it: its next plan takes this card (D401). */
  revising?: boolean;
  /** Brigadier's own browser or computer card: it waits past its turn till answered or withdrawn (D518). */
  outlives?: boolean;
};

/** What a project's yes covers, as Rust says it. */
export type Covers = { scope: "command" | "edits" | "network" | "tool"; pattern: string };

export type ApprovalDecision = "allow" | "allowSession" | "allowProject" | "deny";

/** A secure-form pause: the user types a secret straight into Brigadier's Keychain-sealed store, never the chat. */
export type SecureMeta = { secureForm: true; kind?: "login" | "secret" | "card"; origin?: string; label?: string };

/** Parses `approval.input` when the request is a `browser-secret-*` secure-form pause. */
export function parseSecureForm(approval: PendingApproval): SecureMeta | null {
  if (!approval.id.startsWith("browser-secret-") || !approval.input) return null;
  try {
    const parsed = JSON.parse(approval.input) as Partial<SecureMeta>;
    return parsed?.secureForm === true ? (parsed as SecureMeta) : null;
  } catch {
    return null;
  }
}

/** One question of a round, as Rust sends it (msgs/w18-fields-4.md, boss D177). Its text passes as is. */
export type QuestionItem = {
  text: string;
  /** None: the field alone. */
  /** `field`: picked, it opens a field with this hint instead of answering, and the words typed are the answer (Other…). */
  options: { label: string; description?: string | null; letter?: string; name?: string; shot?: string | null; field?: string }[];
  recommended: number | null;
  /** Several marked and sent together, their labels joined with ", ". */
  multiSelect: boolean;
  /** A held card's field, open from the start with this hint; the words typed are the answer. */
  field?: string;
};

export type PendingQuestion = {
  id: string;
  /** A few words over the question (a round's title). */
  title?: string | null;
  items: QuestionItem[];
  /** A worker's routing hold: only its own answers, no words of the user's and no Skip [D2028, D342]. */
  held?: boolean;
};

/** What a waiting chat asks, as its row carries it: its first question with its options' labels, or its approval, long words cut. */
export type RowAsk = { question?: { text: string; options: string[] }; approval?: PendingApproval };

/** One answer: an option's label or the user's words, those with images or files as their draft; null for a skipped one. */
export type Given = string | Draft | null;

const joined = (one: Given, two: Given): Given => {
  if (one === null || two === null) return one ?? two;
  if (typeof one === "string" && typeof two === "string") return `${one}\n\n${two}`;
  const [a, b] = [one, two].map((each) => (typeof each === "string" ? { parts: [each], attachmentIds: [] } : each)) as [Draft, Draft];
  return { parts: [...a.parts, "\n\n", ...b.parts], attachmentIds: [...a.attachmentIds, ...b.attachmentIds] };
};
/** A round as it stands (`all`, null for what's still open) with `message` in its open question: the one shown (`at`)
 * if `answers` has none for it, else the first open one, else after the shown one's answer. */
export function withMessage(all: readonly Given[], answers: readonly (Given | undefined)[], at: number, message: Given): Given[] {
  const open = all.findIndex((_, index) => answers[index] === undefined);
  const slot = answers[at] === undefined || open < 0 ? at : open;
  return all.map((each, index) => (index === slot ? joined(each, message) : each));
}

/** What an approval asks, in words: its kind, the reason (or the plain question) as its title, a line under it, its buttons' words. */
export type AskWords = { kind: string; title: string; detail?: string; allow?: string; deny?: string; noDeny?: boolean };
export function askWords(approval: PendingApproval): AskWords {
  const { action, reason, host } = approval;
  const paths = approval.paths ?? [];
  switch (action) {
    case "command":
      return { kind: "Terminal", title: reason || "Allow this command?" };
    case "edit":
      return { kind: "Edit files", title: reason || (paths.length === 1 ? "Allow editing this file?" : "Allow editing these files?") };
    case "network":
      return { kind: "Internet access", title: reason || (host ? `Allow connecting to https://${host}?` : "Allow connecting to the internet?") };
    // Where it lands always shows; the agent's reason goes under it.
    case "land":
      return { kind: "Land a change", title: `Land this change on ${approval.branch ?? "the branch"}?`, detail: reason ?? undefined, allow: "Land" };
    // The plan the agent proposed in its plan mode: build it, or reply to change it.
    // While its review holds it, or its agent revises it, nothing to answer yet (§6, D401).
    case "plan":
      return {
        kind: "Plan",
        title: approval.revising ? "Revising this plan" : approval.review ? `Reviewing this plan · ${approval.review.name}` : reason || "Build this plan?",
        detail: approval.reviewed,
        allow: "Build it",
        noDeny: true,
      };
    // Who it goes to always shows; the agent's reason goes under it.
    case "message":
      return { kind: "Message", title: `Send a message to ${approval.to ?? "another chat"}?`, detail: reason ?? undefined, allow: "Send", deny: "Don't send" };
    case "browser":
      return { kind: "Browser", title: reason || "Go ahead in the browser?", allow: "Go ahead", deny: "Don't" };
    case "computer":
      return { kind: "Computer use", title: reason || "Use this app?", allow: "Allow in this chat" };
    case "simulator":
      return { kind: "Simulator", title: reason || "Use this simulator?", allow: "Allow in this turn" };
    default:
      return { kind: "Ask permission", title: reason || APPROVAL_WORDS.allowThis };
  }
}

const json = (text: string) => ["{", "["].some((open) => text.trimStart().startsWith(open));

/** An approval's one-line subject: its command, host, files or plain input, else what it asks in words; never raw JSON. */
export function approvalSubject(approval: PendingApproval): string | undefined {
  const { action, command, host, paths, input, grant } = approval;
  const exact = (action === "app" && grant?.pattern) || command || host || paths?.join(", ") || (input && !json(input) && input);
  if (exact) return exact;
  const { title } = askWords(approval);
  return title === APPROVAL_WORDS.allowThis ? undefined : title.replace(/\?$/, "");
}

/** The approval card's buttons and field; words typed turn Allow to Send. */
export const APPROVAL_WORDS = {
  allowOnce: "Allow once",
  deny: "Deny",
  allowSession: "Allow for this chat",
  allowProject: "Allow in this project",
  allowThis: "Allow this?",
  send: "Send",
  sendInstead: "Send instead",
  instead: "Tell the agent what to do instead",
  insteadLabel: "What to do instead",
} as const;

/** The question card's field; `differently` beside the options. */
export const QUESTION_WORDS = { answer: "Your answer", typeHere: "Type here", differently: "No, and tell the agent what to do differently", skip: "Skip", submit: "Submit", next: "Next" } as const;

/** The rail's cards waiting on the user. */
export const WAITING_FOR_YOU = "Waiting for you";

/** The lines under what an approval asks: where a command runs, what it asks beyond its sandbox, a site not on the list. */
export const ASKED = {
  cwd: (cwd: string) => `in ${cwd}`,
  paths: (paths: readonly string[]) => `with ${paths.join(", ")}`,
  host: (host: string) => `${host} isn’t on this chat’s list of allowed sites.`,
};

/** What a project's yes covers, in words: its settings list each so. */
export const coversWords = ({ scope, pattern }: Covers) => (scope === "edits" ? `File changes inside ${pattern}` : scope === "network" ? `Connections to ${pattern}` : pattern);

/** The card's middle button: a yes for the whole project, else (no project, or not allowed there) for this chat; null for neither. */
export function lastingYes({ lasting, grant }: PendingApproval, project: boolean): { decision: ApprovalDecision; label: string; tip: string } | null {
  if (!project || !lasting) return grant ? { decision: "allowSession", label: APPROVAL_WORDS.allowSession, tip: grantTip(grant) } : null;
  const what = lasting.scope === "command" ? "This exact command, in this folder," : coversWords(lasting);
  const edge = lasting.scope === "command" ? " Anything added to it still asks." : lasting.scope === "edits" ? " Hidden files and changes outside it still ask." : "";
  return { decision: "allowProject", label: APPROVAL_WORDS.allowProject, tip: `${what} won't ask again in this project, on any agent.${edge} Take it back in the project's settings.` };
}

/** The "Allow for this session" button's tip, from what the grant covers (D177); its words never change [D167]. */
function grantTip({ scope, pattern }: NonNullable<PendingApproval["grant"]>): string {
  const kept = "Not saved across chats.";
  if (scope === "edits") return `Allow file changes inside ${pattern} in this chat. Edits outside it still ask. ${kept}`;
  if (scope === "tool") return `Allow ${pattern} in this chat. ${kept}`;
  if (scope === "site") return `Allow scripts, clicks, typing, deletes and sends on ${pattern} in this chat. Paying, cards, passwords, codes and sign-in still ask. ${kept}`;
  if (scope === "network") return `Allow connections to ${pattern} in this chat. ${kept}`;
  return `Allow commands that start with ${pattern} in this chat. ${kept}`;
}

const WITHDRAWN = "withdrawn";
/** Withdrawn because its agent stopped (its process gone), not by the agent: it may ask again. */
const CUT = "withdrawn: its agent stopped";

/** Inside the step it allowed: who said yes. */
export const allowedBy = ({ by }: PendingApproval) => (by === "brigadier" ? "Allowed by Brigadier" : "Allowed by you");

/** The session that started a worker, which a request it answers names [D131], until its title is known. */
export const PARENT = "Its parent";

/**
 * An approval's row: "Asking for approval · waiting", then "Asked for approval · allowed" or "· denied"; a plan denied was
 * sent back, by the review or with a reply [D394]; undecided once the turn moved on, withdrawn. `parent`: a worker's,
 * which only its parent answers: "Asking ‹parent›", "‹parent› allowed:" [D121, D131].
 */
export function approvalWords(decision: "approved" | "denied" | "withdrawn" | null, action: ApprovalAction, waiting: boolean, parent?: string, byReview?: boolean, cut?: boolean, relayed?: boolean): string {
  if (decision === null || decision === "withdrawn") {
    const live = waiting && decision === null;
    const asking = parent !== undefined ? `Asking ${parent}` : "Asking for approval";
    const asked = parent !== undefined ? `Asked ${parent}` : "Asked for approval";
    return live ? `${asking} · waiting` : `${asked} · ${cut ? CUT : WITHDRAWN}`;
  }
  // The user's own answer, which their lead passed on [D69].
  if (relayed && parent !== undefined) return `${parent} passed on your ${decision === "approved" ? "yes" : "no"}:`;
  const said = decision === "approved" ? "allowed" : action !== "plan" ? "denied" : byReview ? "sent back by review" : "sent back";
  return parent !== undefined ? `${parent} ${said}:` : `Asked for approval · ${said}`;
}

/**
 * A question's row: "Asking a question · waiting" or "Asking questions · waiting"; answered, "Asked a question ·" or "Asked 3
 * questions ·", its answers after it; unanswered once the turn moved on, withdrawn. `parent`: a worker's, "‹parent› answered".
 */
export function questionWords(answered: boolean, waiting: boolean, count: number, title?: string | null, parent?: string, cut?: boolean): string {
  const named = title ? ` · ${title}` : "";
  const asked = parent !== undefined ? `${parent} answered${named}` : `Asked ${count === 1 ? "a question" : `${count} questions`}${named}`;
  // Answered, the answers follow it (`answersLine`), not the round's title.
  if (answered) return parent !== undefined ? `${parent} answered ·` : `Asked ${count === 1 ? "a question" : `${count} questions`} ·`;
  const asking = parent !== undefined ? `Asking ${parent}` : count === 1 ? "Asking a question" : "Asking questions";
  return waiting ? `${asking} · waiting` : `${parent !== undefined ? `Asked ${parent}${named}` : asked} · ${cut ? CUT : WITHDRAWN}`;
}

/** An option as its card shows it: a label the CLI marked "(Recommended)" drops the mark for the card's one badge. */
export function optionLook(item: QuestionItem, index: number): { label: string; recommended: boolean } {
  const label = item.options[index]?.label ?? "";
  const bare = label.replace(/^\s*\(recommended\)\s*|\s*\(recommended\)\s*$/gi, "");
  return { label: bare || label, recommended: item.recommended === index || (bare !== label && bare !== "") };
}

/** An answer as the row shows it: a recommended pick says so, each one of a multi-select too; a skipped one says that. */
export function answerWords(item: QuestionItem | undefined, answer: string | null): string {
  if (!answer?.trim()) return "No answer provided";
  const mark = (label: string) => {
    const at = item?.options.findIndex((option) => option.label === label) ?? -1;
    const look = item && at >= 0 ? optionLook(item, at) : undefined;
    return look?.recommended ? `${look.label} (Recommended)` : label;
  };
  const labels = new Set(item?.options.map((option) => option.label));
  const picks = item?.multiSelect && !labels.has(answer) ? answer.split(", ") : [answer];
  return picks.every((pick) => labels.has(pick)) ? picks.map(mark).join(", ") : answer;
}

/** An answered row's answers on one line, the row ellipsing it: each given one in turn, or "Skipped" when none was. */
export function answersLine(items: QuestionItem[], answers: (string | null)[] | null | undefined, answer: string | null): string {
  const given = items.length > 0 ? items.map((item, at) => (answers ? (answers[at] ?? null) : at === 0 ? answer : null)) : [answer];
  const said = given.flatMap((each, at) => (each?.trim() ? [answerWords(items[at], each)] : []));
  return said.length > 0 ? said.join(" · ") : "Skipped";
}

const WHY: Record<string, string> = {
  answered: "Already answered",
  uncertain: "Your earlier answer may not have reached the agent",
  not_running: "The chat that asked has ended",
  disconnected: "Brigadier isn't running",
};

/** Rust's refusal of an answer (`brigadier answer`), in words. */
export function refusalWords(reply: Record<string, any>): string {
  if (reply.error === "not_pending") return WHY[reply.why] ?? (reply.why === "unknown" ? "Nothing is waiting for this answer" : "The agent stopped waiting for this");
  // The agent's own words.
  if (reply.error === "agent" && reply.why) return String(reply.why);
  return WHY[reply.error] ?? String(reply.message ?? reply.error ?? "Refused");
}

/** Under a decision: how many more wait behind it. */
export const moreWaiting = (more: number) => `${more} more ${more === 1 ? "decision waits" : "decisions wait"} after this one`;
