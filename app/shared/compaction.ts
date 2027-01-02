import type { Progress } from "./thread";

type CompactionSet = Record<Exclude<Progress, "pending">, string>;

/** The hover/tap tip shared by every context-optimization wording. */
export const COMPACTION_TIP =
  "Nothing is lost. The whole chat is saved, and your rules, decisions and recent messages carry over. Older tool output is set aside, and the agent can look it up again.";

/** The finished refreshes of a turn, one row under its header: how often (nothing while its work is only partly loaded), and what stands under the list of them. */
export const REFRESHED = "Memory refreshed";
export const refreshCount = (count: number, partial = false) => (partial ? "" : count === 1 ? "once" : `${count} times`);
export const REFRESHED_NOTE = "Nothing is lost. Your rules, decisions and recent messages carry over.";

const COMPACTION_SETS: readonly CompactionSet[] = [
  {
    running: "Refreshing memory…",
    done: "Memory refreshed",
    failed: "Couldn’t refresh memory · Nothing changed",
    cancelled: "Couldn’t refresh memory · Nothing changed",
  },
  {
    running: "Optimizing context…",
    done: "Context optimized",
    failed: "Couldn’t optimize context · Nothing changed",
    cancelled: "Couldn’t optimize context · Nothing changed",
  },
  {
    running: "Sharpening focus…",
    done: "Focus sharpened",
    failed: "Couldn’t sharpen focus · Nothing changed",
    cancelled: "Couldn’t sharpen focus · Nothing changed",
  },
];

/** The agent shortening its context, default wording, by how far it got. */
export const COMPACTION: CompactionSet = COMPACTION_SETS[1]!;

/** One of the three context-optimization wordings, stable for a given row key across states, reloads and apps. */
export function compactionWords(progress: Progress, key?: string): string {
  const step = progress === "pending" ? "running" : progress;
  if (!key) return COMPACTION[step];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return COMPACTION_SETS[hash % COMPACTION_SETS.length]![step];
}
