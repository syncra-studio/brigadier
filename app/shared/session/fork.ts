// A fork as both apps make it [D1063, D1068, D1081]: Rust's check, then the fork, its fingerprint along so Rust refuses if
// the answer changed meanwhile.
import type { ModelChoice, ModelGroup } from "./model";

/**
 * What Rust's one check offers on an answer [D1068]; the UI writes the words. `worktree`: the new worktree row's files,
 * as they were (`snapshot`), today's (`none`), as they were from today's base (`gone`), or today's from the fork's own
 * copy where its source is gone (`sourceGone`, D1079); null in a chat with no project, which forks its conversation
 * only. A folder chat's fork copies each repo it claimed, said per repo in `repos`, and reads `repos` where they aren't
 * all as they were [D3105].
 */
export type ForkOffer = {
  worktree: "snapshot" | "none" | "gone" | "sourceGone" | "repos" | null;
  repos?: { name: string; files: "snapshot" | "none" | "gone" | "later" }[];
  /** The one destination rule's place, where a fork with another agent goes (proposed). */
  default: "worktree" | "chat";
  /** The agent the answer's conversation is on, which forks natively; null from an inherited copy [D1081]. */
  agent: string | null;
  fingerprint: string;
};

/** Why Rust's check refused. */
export const forkRefused = (reply: Record<string, any>, fallback = "Couldn't check this answer") => String(reply.message ?? reply.error ?? fallback);

/** Fork `source` at answer `at` into new session `id`; `to`, another agent or model, goes on from there [D1081]. */
export const forkArgs = (source: string, id: string, at: string, where: string, fingerprint: string, to?: ModelChoice) => [
  "fork", source, id, "--at", at, "--where", where, "--fingerprint", fingerprint,
  ...(to ? ["--to", to.provider, "--model", to.model, ...(to.effort ? ["--effort", to.effort] : []), ...(to.fast ? ["--fast"] : [])] : []),
];

/** Whether "Fork with another agent" has somewhere to go: the list not read yet, or an agent set up with models. */
export const forkAnother = (agents: readonly ModelGroup[] | undefined) => !agents || agents.some((group) => !group.unavailable && group.models.length > 0);
