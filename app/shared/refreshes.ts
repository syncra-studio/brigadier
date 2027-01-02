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

/**
 * The nearest words of the agent's from `at` up or down, else the nearest step, with the row to go to. `within`: false past
 * the work's end, undefined for a row that isn't drawn.
 */
function near(items: readonly Item[], at: number, by: 1 | -1, within: (item: Item) => boolean | undefined): Pick<Refresh, "during" | "row"> | undefined {
  let step: Item | undefined;
  let thought: string | undefined;
  for (let next = at + by; items[next]; next += by) {
    const item = items[next]!;
    const its = within(item);
    if (its === false) break;
    if (its === undefined || item.hidden) continue;
    const during = saidIn(item);
    // A thought may not be drawn: it gives the words, the nearest step or reply the row.
    if (during && item.kind !== "reasoning") return { during: thought ?? during, row: item };
    if (during) thought ??= during;
    if (item.kind === "tool" || item.kind === "fileChange" || item.kind === "childAgent") step ??= item;
    if (thought && step) return { during: thought, row: step };
  }
  return thought ? { during: thought } : step && { during: groupWords([step]), row: step };
}

const refreshAt = (items: readonly Item[], at: number, within: (item: Item) => boolean | undefined): Refresh => {
  const item = items[at] as Extract<Item, { kind: "compaction" }>;
  return { id: item.id, at: item.endedAt, ...(near(items, at, -1, within) ?? near(items, at, 1, within)) };
};

/** Every refresh of a thread, for a view with one header over all its work (a worker's). */
export const refreshesOf = (items: readonly Item[], turns: ReadonlyMap<string, Turn>): Refresh[] =>
  items.flatMap((item, at) => (refreshed(item) ? [refreshAt(items, at, (each) => (turns.get(each.turnId)?.quiet ? undefined : true))] : []));

/** A function adding each open header's refreshes to it, the same line while they stay the same. */
export function gatherer() {
  let last: { rows: Line[]; out: Line[]; older: boolean } | undefined;
  const made = new WeakMap<WorkLine, WorkLine>();
  return (rows: Line[], items: readonly Item[], turns: ReadonlyMap<string, Turn>, open: ReadonlySet<string>, older: boolean, newer: boolean): Line[] => {
    if (last?.rows === rows && last.older === older) return last.out;
    last = { rows, out: rows, older };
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
    const asks = [...headers.keys()];
    const out = [...rows];
    for (const [ask, ats] of gathered) {
      const at = headers.get(ask)!;
      const row = rows[at] as WorkLine;
      if (row.open === false) continue;
      // Over work that folds nothing else, the header opens and shuts these alone.
      const shown = row.open ?? (row.fold && row.toggleKey ? row.toggleKey.startsWith("shut:") !== open.has(row.toggleKey) : null);
      const refreshes = shown === false ? undefined : ats.map((each) => refreshAt(items, each, (item) => {
        const its = askOf(item);
        return its === undefined ? undefined : its === ask;
      }));
      // Work whose other rows aren't loaded may hold more refreshes, so it gives no count.
      const partial = (older && ask === asks[0]) || (newer && ask === asks.at(-1));
      const was = made.get(row);
      const same = was && was.open === shown && was.partial === partial && was.refreshes?.length === refreshes?.length && (refreshes ?? []).every((each, i) => {
        const old = was.refreshes![i]!;
        return old.id === each.id && old.at === each.at && old.during === each.during && old.row?.id === each.row?.id;
      });
      const line = same ? was : { ...row, open: shown, refreshes, partial };
      made.set(row, line);
      out[at] = line;
    }
    return (last.out = out);
  };
}
