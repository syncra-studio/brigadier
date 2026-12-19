// Where the user is on each question card, kept outside it in the desktop's per-question shape (app/shared/cards-state.ts);
// and Build's words put in one.
import { type Given, type PendingQuestion, withMessage } from "../../../app/shared/cards";
import { answerOf, currentOf, FRESH as BARE, type Kept as Shared, put, shownParts } from "../../../app/shared/cards-state";
import { send } from "./answers";
import { dropFiles, readyIds, tilesKey } from "./files";

/** The desktop's kept card; `build`: Build's message, once put among its answers. */
export type Kept = Shared & { build?: string };
/** By `keptKey`, so leaving the thread and coming back finds the card as it was. */
export const kept = new Map<string, Kept>();
export const FRESH: Kept = BARE;
export const keptKey = (session: string, question: PendingQuestion) => `${session}\n${question.id}`;
/** The label just picked on a card, while its checkmark shows; taken from here, it doesn't answer by itself. */
export const picks = new Map<string, string>();

/** A question's answer as it stands, its files included. */
export const current = (key: string, item: PendingQuestion["items"][number], now: Kept, at: number, held?: boolean) => currentOf(item, now, at, held, readyIds(tilesKey(key, at)));

/** Sends a card's answers; what was kept for it goes once the Mac takes them, so a refused round comes back as it was. */
export async function sendAnswers(session: string, question: PendingQuestion, answers: readonly (Given | undefined)[], onStale?: () => void) {
  await send(session, { request: question, answers: answers.map((each) => each ?? null) }, { onStale });
  if (answerOf(session, question.id)?.error !== undefined) return;
  const key = keptKey(session, question);
  kept.delete(key);
  question.items.forEach((_, at) => dropFiles(tilesKey(key, at)));
}

/** Each session's question card that waits and can take words (not held, not stale), and what shows it again if hidden. */
export const openCards = new Map<string, { question: PendingQuestion; show: () => void }>();

/**
 * Build's message as the open card's answer, in its open question, with the answers already given, as the desktop's
 * `answerWith`: a plain send would end the card with the message alone. False with no card to take it. Refused, the
 * card comes back with the message in its field; `onStale`: the card closed first, so the message answered nothing.
 * `request`: only that card, never another open by then.
 */
export function answerWith(session: string, message: string, onStale: () => void, request?: string): boolean {
  const card = openCards.get(session);
  if (!card || (request !== undefined && card.question.id !== request)) return false;
  const { question } = card;
  const key = keptKey(session, question);
  let now = kept.get(key) ?? FRESH;
  const at = Math.min(now.page, question.items.length - 1);
  // A pick still showing its checkmark counts as given, and no longer answers by itself.
  const pick = picks.get(key);
  if (pick !== undefined) {
    picks.delete(key);
    now = { ...now, page: at, answers: put(now.answers, at, pick), drafts: put(now.drafts, at, undefined), marked: put(now.marked, at, undefined) };
    kept.set(key, now);
  }
  const { answers, build } = now;
  // A refused Build's message is already among them: this one takes its place.
  const bare = (given: Given) => (build && typeof given === "string" ? given.replace(build, "").trim() || null : given);
  const standing = question.items.map((item, i) => bare(i === at ? current(key, item, now, at) : (answers[i] ?? null)));
  const sent = withMessage(standing, answers, at, message);
  // Kept as it went, the message in its field and what's open still open, for a refusal to bring back; taken, `sendAnswers` drops it.
  const slot = sent.findIndex((each, i) => each !== standing[i]);
  const item = question.items[slot]!;
  kept.set(key, { ...now, page: slot, answers: sent.map((each, i) => (answers[i] === undefined ? undefined : each)), drafts: put(now.drafts, slot, shownParts(item, sent[slot]!, undefined)), marked: put(now.marked, slot, []), build: message });
  void sendAnswers(session, question, sent, onStale).then(() => {
    if (answerOf(session, question.id)?.error !== undefined) card.show();
  });
  return true;
}
