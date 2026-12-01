// Update [D6, D10] and Create PR's Force push [D13], as the desktop's card and the phone both word them.

/** Why Update left the session's branch as it was: its agent works, its folder has changes, it's on another branch, or the rebase conflicted (and was undone). */
export type Unrebased = "busy" | "changes" | "branch" | "conflict";

/** The base against its own upstream, as Rust's truth gives it [D1193]. */
export type Freshness = { name: string; upstream: string | null; behind: number | null; fetchedAtMs: number | null };

/** "main is 3 behind origin/main", or "Updating main…" while Update runs. */
export const behindLine = (fresh: Freshness, updating: boolean) => (updating ? `Updating ${fresh.name}…` : `${fresh.name} is ${fresh.behind} behind ${fresh.upstream}`);

/** Why Update didn't rebase, in words; all but another branch offer the agent the rebase. */
export const UNREBASED: Record<Unrebased, (base: string) => string> = {
  conflict: (base) => `Rebasing onto ${base} conflicts`,
  busy: () => "Not rebased: the agent is working",
  changes: () => "Not rebased: uncommitted changes",
  branch: () => "Not rebased: on another branch",
};

/** The offer under a rebase Update left, and what it sends the agent. */
export const askAgentWords = (why: Unrebased) => (why === "conflict" ? "Ask the agent to fix" : "Ask the agent to rebase");
export const askAgentText = (base: string) => `Rebase this branch onto ${base} and resolve any conflicts.`;

/** Create PR's confirm before a force push with lease. */
export const forcePushWords = (branch: string, remote: string) => ({
  title: `Force push ${branch}?`,
  body: `It replaces ${branch} on ${remote} with this branch, so the commits only ${remote} has go from it. If anyone pushed to it meanwhile, nothing is pushed.`,
});
