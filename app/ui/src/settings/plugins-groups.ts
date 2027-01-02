import type { Group } from "../../../shared/plugins";
import type { Plugins } from "./plugins";
import type { Show } from "./plugins-nav";
import { fits, type Thing } from "./plugins-things";

/* The wall's panels: what an add-on is for, as Rust's `group` says, in words that end "Your agents can". */

export type Panel = { can: string; things: Thing[] };

// In the order they show.
const CAN: [Group, string][] = [
  ["other", "use what you added"],
  ["build", "build and ship"],
  ["docs", "write docs and sheets"],
  ["message", "message and post"],
  ["check", "check the work"],
  ["design", "design and draw"],
  ["plan", "plan it with you"],
  ["issues", "follow your issues"],
  ["watch", "see what broke"],
  ["host", "run your sites"],
  ["notes", "keep notes and tasks"],
  ["customers", "look after customers"],
];
// What a service to add lets them do, where that isn't what the ones had do.
const CANT: Partial<Record<Group, string>> = { design: "draw with your tools", other: "do more" };

// Those to add, in the order they show.
const LATER: Group[] = ["issues", "watch", "host", "design", "notes", "customers", "build", "docs", "message", "check", "plan", "other"];

/** What they can do, and what they can't yet: once one of a kind is had, the others like it stand beside it. */
export function panelsOf(mine: Thing[], fresh: Thing[], projects: Plugins["projects"], show: Show, query: string): { can: Panel[]; cant: Panel[] } {
  const project = ({ scope }: Thing) => ("projects" in scope && scope.projects.length === 1 ? projects.find((each) => each.id === scope.projects[0]) : undefined);
  const panel = (can: string, things: Thing[]): Panel => ({ can, things: things.filter((each) => fits(each, show, query, can)) });
  const shared = mine.filter((each) => !project(each));
  const joins = (group: Group) => !CANT[group] && shared.some((each) => each.group === group);
  const some = (each: Panel) => each.things.length > 0;
  const [first, ...rest] = CAN.map(([group, can]) => panel(can, [...shared, ...(joins(group) ? fresh : [])].filter((each) => each.group === group)));
  const own = projects.map((each) => panel(`work on ${each.name}`, mine.filter((thing) => project(thing) === each)));
  const order = [...CAN].sort(([a], [b]) => LATER.indexOf(a) - LATER.indexOf(b));
  return {
    can: [first!, ...own, ...rest].filter(some),
    cant: order.filter(([group]) => !joins(group)).map(([group, can]) => panel(CANT[group] ?? can, fresh.filter((each) => each.group === group))).filter(some),
  };
}

const TILE = 92;
export const PAD = 24;
const GAP = 10;
export const needs = (panel: Panel) => Math.max(190, panel.things.length * TILE + PAD);

/** Shares the panels out over as few rows as hold them, each row about as full as the next, so every row ends on the same edge. */
export function pack(panels: Panel[], width: number): Panel[][] {
  // Every way to share them out is too many to try past the twelve kinds, as with a panel for each of many projects.
  if (panels.length > 12) return packInOrder(panels, width);
  const all = panels.reduce((sum, panel) => sum + needs(panel) + GAP, 0);
  for (let count = Math.ceil(all / (width + GAP)); count < panels.length; count++) {
    let best: Panel[][] | null = null;
    let least = Infinity;
    const rows: { panels: Panel[]; size: number }[] = [];
    const place = (i: number, cost: number) => {
      if (cost >= least) return;
      if (i === panels.length) {
        least = cost;
        best = rows.map((row) => [...row.panels]);
        return;
      }
      const panel = panels[i]!;
      const size = needs(panel) + GAP;
      for (const row of rows) {
        if (row.size + size > width + GAP) continue;
        row.panels.push(panel);
        row.size += size;
        place(i + 1, cost + row.size ** 2 - (row.size - size) ** 2);
        row.panels.pop();
        row.size -= size;
      }
      if (rows.length < count) {
        rows.push({ panels: [panel], size });
        place(i + 1, cost + size ** 2);
        rows.pop();
      }
    };
    place(0, 0);
    if (best) return best;
  }
  return panels.map((panel) => [panel]);
}

/** Each panel in the first row with room for it. */
function packInOrder(panels: Panel[], width: number): Panel[][] {
  const rows: { panels: Panel[]; size: number }[] = [];
  for (const panel of panels) {
    const size = needs(panel) + GAP;
    const row = rows.find((each) => each.size + size <= width + GAP);
    if (row) {
      row.panels.push(panel);
      row.size += size;
    } else rows.push({ panels: [panel], size });
  }
  return rows.map((row) => row.panels);
}
