// Brigadier's own memory refreshes, gathered under the header of the work they came in: routine, so never rows of their
// own. One that runs or failed, and a CLI's own compaction, stay in their place.
import { headOf } from "./blocks";
import { unmarked } from "./find";
import type { Line } from "./lines";
import type { Item, Turn } from "./thread";
import { groupWords } from "./words";

type WorkLine = Extract<Line, { type: "work" }>;

/** One refresh: when it was done (none from an older log), what the agent was at, and the row that shows it. */
export type Refresh = { id: string; at?: number; during?: string; row?: Item };

export const refreshed = (item: Item): item is Extract<Item, { kind: "compaction" }> => item.kind === "compaction" && item.fresh === true && item.progress === "done" && !item.hidden;

/** A thought's heading, or a reply's first sentence with no full stop. */
function saidIn(item: Item): string | null | undefined {
  if (item.kind === "reasoning") return item.heading;
  if (item.kind !== "message" || item.role !== "assistant") return null;
  const line = unmarked(item.text).split("\n").find((each) => each.trim())?.trim();
  return (line?.match(/^.*?[.!?:](?=\s|$)/)?.[0] ?? line)?.replace(/[.:]$/, "");
}

/** A function adding each open header's refreshes to it, the same line while they stay the same. */
export function gatherer() {
  let last: { rows: Line[]; out: Line[] } | undefined;
  const made = new WeakMap<WorkLine, WorkLine>();
  return (rows: Line[], items: readonly Item[], turns: ReadonlyMap<string, Turn>, open: ReadonlySet<string>): Line[] => {
    if (last?.rows === rows) return last.out;
    last = { rows, out: rows };
    const found = items.flatMap((item, at) => (refreshed(item) ? [at] : []));
    if (!found.length) return rows;
    const askOf = (item: Item) => {
      const turn = turns.get(item.turnId);
      return turn && !turn.quiet ? headOf(turn) : undefined;
    };
    const headers = new Map<string, number>();
    rows.forEach((row, at) => row.type === "work" && !headers.has(headOf(row.turn)) && headers.set(headOf(row.turn), at));
    const gathered = new Map<string, number[]>();
    for (const at of found) {
      // One between two asks, in a turn that isn't drawn, belongs to the next.
      for (let next = at; next < items.length; next++) {
        const ask = askOf(items[next]!);
        if (ask === undefined || !headers.has(ask)) continue;
        gathered.set(ask, [...(gathered.get(ask) ?? []), at]);
        break;
      }
    }
    // The nearest words of the agent's in its ask, from `at` up or down, else the nearest step.
    const near = (ask: string, at: number, by: 1 | -1): Pick<Refresh, "during" | "row"> | undefined => {
      let step: Item | undefined;
      for (let next = at + by; items[next]; next += by) {
        const item = items[next]!;
        const its = askOf(item);
        if (its !== undefined && its !== ask) break;
        if (its === undefined || item.hidden) continue;
        const during = saidIn(item);
        // A thought may not be drawn: the step it led to is.
        if (during) return { during, row: item.kind === "reasoning" ? (step ?? item) : item };
        if (item.kind === "tool" || item.kind === "fileChange" || item.kind === "childAgent") step ??= item;
      }
      return step && { during: groupWords([step]), row: step };
    };
    const out = [...rows];
    for (const [ask, ats] of gathered) {
      const at = headers.get(ask)!;
      const row = rows[at] as WorkLine;
      if (row.open === false) continue;
      // Over work that folds nothing else, the header opens and shuts these alone.
      const shown = row.open ?? (row.fold && row.toggleKey ? row.toggleKey.startsWith("shut:") !== open.has(row.toggleKey) : null);
      const refreshes = shown === false ? undefined : ats.map((each): Refresh => {
        const item = items[each] as Extract<Item, { kind: "compaction" }>;
        return { id: item.id, at: item.endedAt, ...(near(ask, each, -1) ?? near(ask, each, 1)) };
      });
      const was = made.get(row);
      const same = was && was.open === shown && was.refreshes?.length === refreshes?.length && (refreshes ?? []).every((each, i) => {
        const old = was.refreshes![i]!;
        return old.id === each.id && old.at === each.at && old.during === each.during && old.row?.id === each.row?.id;
      });
      const line = same ? was : { ...row, open: shown, refreshes };
      made.set(row, line);
      out[at] = line;
    }
    return (last.out = out);
  };
}
