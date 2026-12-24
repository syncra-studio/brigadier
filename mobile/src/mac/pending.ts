// A computer's lists with its unanswered space changes laid over them, for every screen that reads them.
import type { Project, Row } from "../../../app/shared/rows";
import { pendingSpaces, type SpaceChange, type SpacesHeld } from "../../../app/shared/spaces";

/** `list` with what `to` changes; the same list, and the same rows in it, where nothing did. */
const each = <T extends object>(list: T[], to: (one: T) => Partial<T>): T[] => {
  let changed = false;
  const next = list.map((one) => {
    const part = to(one);
    if ((Object.keys(part) as (keyof T)[]).every((key) => part[key] === one[key])) return one;
    changed = true;
    return { ...one, ...part };
  });
  return changed ? next : list;
};

type Held = SpacesHeld & { rows: Row[]; indexing?: Row[]; projects: Project[] };
/** Each computer's changes it hasn't answered yet, in the order made. */
export const unanswered = new Map<string, SpaceChange[]>();
export function laidOver<L extends Held>(pk: string, held: L): L {
  const changes = unanswered.get(pk);
  if (!changes?.length) return held;
  const { at, moved, folded, within, ...spaces } = pendingSpaces(held, changes);
  const space = (one: { id: string; space?: string }) => {
    const to = at[one.id] ?? one.space;
    return to && (moved[to] ?? to);
  };
  const row = (one: Row): Partial<Row> => ({ space: space(one), ...(one.id in within ? { within: within[one.id]! } : {}) });
  return {
    ...held,
    ...spaces,
    rows: each(held.rows, row),
    indexing: held.indexing && each(held.indexing, row),
    projects: each(held.projects, (one) => ({ space: space(one), ...(one.id in folded ? { folded: folded[one.id]! } : {}) })),
  };
}
