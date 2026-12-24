// What a Rust from before work folds, or a sample, leaves out, worked out here and nowhere else: a computer not updated
// yet still sends these to a newer app. Today's Rust says it all itself (crates/core/src/thread/project.rs).
import type { Item, Turn, Work, WorkFold } from "./thread";
import { foldKind } from "./words";

/** A settled turn's folds: Rust's own, else its work as the one fold `id`. */
export function foldsOf(turn: Turn, work: Work, id: string): WorkFold[] {
  if (work.folds?.length) return work.folds;
  const kind = foldKind(turn, work);
  return [{ id, kind, ms: work.ms, waitedMs: turn.waitedMs, folded: work.folded, kept: work.kept, denied: turn.denied ?? work.denied, openWhenLatest: kind === "stopped" || kind === "failed" }];
}

/** A running turn's rows from `at` did real work: a step, a worker row, or a reply another followed; never thinking, an empty group, or a lone or `kept` reply. */
export const worked = (items: readonly Item[], at: number, turnId: string, kept: readonly number[] = []) => {
  let said = 0;
  for (const item of items.slice(at)) {
    if (item.turnId !== turnId || item.hidden) continue;
    if (["tool", "fileChange", "childAgent", "approval", "compaction", "peer", "team", "team_step", "team_still"].includes(item.kind)) return true;
    if (item.kind === "message" && item.role === "assistant" && !kept.includes(item.n!) && ++said > 1) return true;
  }
  return false;
};
