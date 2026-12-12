// A question card's answers kept outside it, as they stand, and what puts words in it from elsewhere.
import { type Given, type PendingQuestion, type QuestionItem } from "../../../../shared/cards";
import { dropTiles, filedInto, forgetTiles, tilesOf } from "../../session/files";
import { cardKey, forgetCards } from "./decision-parts";
import { type Draft, isEmpty, plainText } from "./draft";

export const put = <T,>(list: readonly T[], at: number, value: T): T[] => {
  const next = [...list];
  next[at] = value;
  return next;
};

/** Where the user is on a card: an answer per question (undefined still open, null skipped), the draft typed (its tiles with the files), the lit and marked answers. */
export type Kept = {
  page: number;
  answers: readonly (Given | undefined)[];
  drafts: readonly (Draft["parts"] | undefined)[];
  lit: readonly (number | null | undefined)[];
  marked: readonly (readonly number[] | undefined)[];
};
export const FRESH: Kept = { page: 0, answers: [], drafts: [], lit: [], marked: [] };

// Kept by session and card id outside the card: putting it aside or a visit to Settings unmounts it, and coming back
// finds it as it was. Dropped once answered, or by `forgetQuestions`.
export const keptCards = new Map<string, Kept>();
/** Drops the session's kept cards for questions no longer waiting. */
export const forgetQuestions = (session: string, keep: ReadonlySet<string>) => {
  forgetCards(keptCards, session, keep);
  forgetTiles(session, keep);
};
export const tilesKey = (card: string, at: number) => `${card}\n${at}`;

/** A field's words and files as an answer: a draft with files (or a held card's, Rust's own), else its words. */
export const asGiven = ({ parts, attachmentIds }: Draft, held?: boolean): Given =>
  held || attachmentIds.length > 0 || parts.some((part) => typeof part !== "string" && "attachmentId" in part) ? { parts, attachmentIds } : plainText(parts).trim();

/** What a question's field opens with: a draft answer's words, or words given that aren't a pick. */
export function shownParts(item: QuestionItem, given: Given | undefined, marks: readonly number[] | undefined): Draft["parts"] {
  if (given && typeof given !== "string") return given.parts;
  const pick = item.options.some((option) => option.label === given) || (item.multiSelect && marks?.map((index) => item.options[index]?.label).join(", ") === given);
  return typeof given === "string" && !pick ? [given] : [];
}

/** A question's answer as it stands: its field with its files, else its marks, else its pick; null for none. Read
 * live, so one changed after paging back to it counts without Next. */
export function current(session: string, key: string, item: QuestionItem, { answers, drafts, marked }: Kept, at: number, held?: boolean): Given {
  const given = answers[at];
  const draft = { parts: drafts[at] ?? shownParts(item, given, marked[at]), attachmentIds: tilesOf(session, tilesKey(key, at)) };
  if (!isEmpty(draft)) return asGiven(draft, held);
  if (marked[at]?.length) return marked[at].map((one) => item.options[one]!.label).join(", ");
  return typeof given === "string" && !item.multiSelect && item.options.some((option) => option.label === given) ? given : null;
}

/** The round's answers as they stand, sent or not: picked, typed with its files, or marked; null for what's still open. */
export function standing(session: string, { id, items, held }: PendingQuestion): Given[] {
  const key = cardKey(session, id);
  const kept = keptCards.get(key) ?? FRESH;
  return items.map((item, at) => current(session, key, item, kept, at, held));
}

const joined = (one: Given, two: Given): Given => {
  if (one === null || two === null) return one ?? two;
  if (typeof one === "string" && typeof two === "string") return `${one}\n\n${two}`;
  const [a, b] = [one, two].map((each) => (typeof each === "string" ? { parts: [each], attachmentIds: [] } : each)) as [Draft, Draft];
  return { parts: [...a.parts, "\n\n", ...b.parts], attachmentIds: [...a.attachmentIds, ...b.attachmentIds] };
};
/** The round as it stands with `message` (a message sent while the card waits) in its open question: the one shown if
 * still open, else the first open one, else after the shown one's answer. */
export function withMessage(session: string, question: PendingQuestion, message: Draft): Given[] {
  const all = standing(session, question);
  const { page, answers } = keptCards.get(cardKey(session, question.id)) ?? FRESH;
  const at = Math.min(page, question.items.length - 1);
  const open = question.items.findIndex((_, index) => answers[index] === undefined);
  const slot = answers[at] === undefined || open < 0 ? at : open;
  return put(all, slot, joined(all[slot] ?? null, asGiven(message)));
}

/** A card answered: what was kept for it goes. */
export function forgetCard(session: string, { id, items }: PendingQuestion): void {
  const key = cardKey(session, id);
  keptCards.delete(key);
  items.forEach((_, index) => dropTiles(tilesKey(key, index)));
}

// Each shown card's redraw, for words put in its field from outside; and the card whose field takes the keyboard next.
export const redraws = new Map<string, () => void>();
export const focusing = new Set<string>();
/** Words, and files as tiles, into the shown question's field after what's typed there (a mockup's notes), lit. */
export function intoQuestion(session: string, { id, items }: PendingQuestion, text: string, files: readonly { id: string; name: string; mime: string }[]): void {
  const key = cardKey(session, id);
  const now = keptCards.get(key) ?? FRESH;
  const at = Math.min(now.page, items.length - 1);
  const typed = now.drafts[at] ?? shownParts(items[at]!, now.answers[at], now.marked[at]);
  const parts = isEmpty({ parts: typed, attachmentIds: [] }) ? [text] : [...typed, "\n\n", text];
  keptCards.set(key, { ...now, drafts: put(now.drafts, at, parts), lit: put(now.lit, at, -1) });
  filedInto(session, tilesKey(key, at), files);
  focusing.add(key);
  redraws.get(key)?.();
}
