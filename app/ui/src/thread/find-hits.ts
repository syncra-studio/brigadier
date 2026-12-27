// Find in the conversation's matches [D470]: where a text is in the thread's rows, drawn or not, folded or not, and in
// the rows not loaded (Rust's count), in the thread's order. find.tsx goes to them.
import { countOf, findInLines, keptAt, NOTHING, sameAway, unloadedAt, withOlder, type Away, type Found as Matches, type OlderFound } from "../../../shared/find";
import { findIn } from "./find-text";
import type { Item } from "./item";
import type { Line } from "./lines";

export { countOf, keptAt, NOTHING, unloadedAt, withOlder, type Away };

/** A row the list draws. */
export type Row = Line;
export type Hit = Range | Away;
export const isRange = (hit: Hit | undefined): hit is Range => hit instanceof Range;
export type Found = Matches<Range>;

/** The newest `MAX_RESULTS` matches in the thread, oldest first (app/shared/find.ts); what each drawn row shows goes to `read`. */
export function findInThread(root: Element, rows: readonly Row[], items: readonly Item[], needle: string, counted: OlderFound | null, textOf: (line: Row) => string | undefined, read: Map<string, { text: string; line: Row }>) {
  const drawn = new Map<string, Element>();
  for (const row of root.querySelectorAll<HTMLElement>("[data-item]")) drawn.set(row.dataset.item!, row);
  const own = (line: Row) => {
    const row = drawn.get(line.id);
    // A drawing's words are in its own frame: Rust counts them.
    if (!row || (line.type === "item" && line.item.kind === "drawing")) return undefined;
    const found = findIn(row, needle);
    read.set(line.id, { text: found.text, line });
    return { hits: found.ranges, more: found.more };
  };
  return findInLines<Range>(rows, items, needle, counted, own, textOf);
}

/** The item a match is in: an opened group's step, or its row's. */
export function itemOf(hit: Hit): string | null {
  if (!isRange(hit)) return hit.item ?? hit.row;
  const at = hit.startContainer.parentElement;
  return at?.closest<HTMLElement>("[data-step]")?.dataset.step ?? at?.closest<HTMLElement>("[data-item]")?.dataset.item ?? null;
}
export function sameHit(a: Hit, b: Hit): boolean {
  if (isRange(a) && isRange(b)) return a.startContainer === b.startContainer && a.startOffset === b.startOffset;
  return !isRange(a) && !isRange(b) && sameAway(a, b);
}

/** The first match from the view's top down, -1 with none. */
export function firstBelow(root: HTMLElement, rows: readonly Row[], hits: readonly Hit[]): number {
  const line = root.getBoundingClientRect().top;
  const top = [...root.querySelectorAll<HTMLElement>("[data-item]")].find((row) => row.getBoundingClientRect().bottom > line);
  const topAt = top ? rows.findIndex((row) => row.id === top.dataset.item) : -1;
  return hits.findIndex((hit) => (isRange(hit) ? hit.getBoundingClientRect().bottom > line : rows.findIndex((row) => row.id === hit.row) > topAt));
}

const CLIPS = "[data-bubble], [data-find-clip]";
/** A "Show more" whose cut hides `range` (a long user message, a folded code block, one inside the other), if one does. */
export function clippedBy(range: Range): HTMLButtonElement | null {
  const bottom = range.getBoundingClientRect().bottom;
  for (let clip = range.startContainer.parentElement?.closest<HTMLElement>(CLIPS); clip; clip = clip.parentElement?.closest<HTMLElement>(CLIPS)) {
    const holder = clip.matches("[data-bubble]") ? clip.parentElement : clip.closest("[data-look]");
    const more = holder?.querySelector<HTMLButtonElement>(':scope > button[aria-expanded="false"], :scope > div > button[data-kept][aria-expanded="false"]');
    // A cut bubble's text fades out under its Show more (a ScrollFade): a match there counts as hidden [D107, D121].
    const edge = holder?.querySelector(':scope > [data-slot="scroll-fade"]')?.getBoundingClientRect().top ?? clip.getBoundingClientRect().bottom;
    if (more && bottom > edge + 1) return more;
  }
  return null;
}
