// A question card's answers kept outside it, as they stand, and what puts words in it from elsewhere.
import { type Given, type PendingQuestion, type QuestionItem, withMessage as withWords } from "../../../../shared/cards";
import { dropTiles, filedInto, forgetTiles, tilesOf } from "../../session/files";
import { asGiven, cardKey, currentOf, forgetCards, FRESH, type Kept, put, shownParts } from "../../../../shared/cards-state";
import { type Draft, isEmpty } from "./draft";

export { asGiven, FRESH, type Kept, put, shownParts } from "../../../../shared/cards-state";

// Kept by session and card id outside the card: putting it aside or a visit to Settings unmounts it, and coming back
// finds it as it was. Dropped once answered, or by `forgetQuestions`.
export const keptCards = new Map<string, Kept>();
/** Drops the session's kept cards for questions no longer waiting. */
export const forgetQuestions = (session: string, keep: ReadonlySet<string>) => {
  forgetCards(keptCards, session, keep);
  forgetTiles(session, keep);
};
export const tilesKey = (card: string, at: number) => `${card}\n${at}`;

/** A question's answer as it stands, its field's tiles with it: the shared `currentOf`. */
export const current = (session: string, key: string, item: QuestionItem, kept: Kept, at: number, held?: boolean): Given =>
  currentOf(item, kept, at, held, tilesOf(session, tilesKey(key, at)));

/** The round's answers as they stand, sent or not: picked, typed with its files, or marked; null for what's still open. */
export function standing(session: string, { id, items, held }: PendingQuestion): Given[] {
  const key = cardKey(session, id);
  const kept = keptCards.get(key) ?? FRESH;
  return items.map((item, at) => current(session, key, item, kept, at, held));
}

/** The round as it stands with `message` (a message sent while the card waits) in its open question, its chips kept for Rust to read. */
export function withMessage(session: string, question: PendingQuestion, message: Draft): Given[] {
  const { page, answers } = keptCards.get(cardKey(session, question.id)) ?? FRESH;
  return withWords(standing(session, question), answers, Math.min(page, question.items.length - 1), asGiven(message, message.parts.some((part) => typeof part !== "string")));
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
