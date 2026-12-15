// Where the user is on each question card, kept outside it, after the desktop's question-kept.ts; and Build's words put in one.
import { type Given, type PendingQuestion, withMessage } from "../../../app/shared/cards";
import { answering, send } from "./answers";

/** An answer per question (undefined still open, null skipped), and the marks and words on the one shown. */
export type Kept = { at: number; answers: (Given | undefined)[]; marked: number[]; typed: string };
/** By `keptKey`, so leaving the thread and coming back finds the card as it was. */
export const kept = new Map<string, Kept>();
export const FRESH: Kept = { at: 0, answers: [], marked: [], typed: "" };
export const keptKey = (session: string, question: PendingQuestion) => `${session}\n${question.id}`;
/** The label just picked on a card, while its checkmark shows; taken from here, it doesn't answer by itself. */
export const picks = new Map<string, string>();

/** A question gone back to shows its answer as given: its marks, or its own words (a picked single answer shows as words too, so Next keeps it). */
export function restored(item: PendingQuestion["items"][number], given: Given): { marked: number[]; typed: string } {
  if (given === null) return { marked: [], typed: "" };
  if (typeof given !== "string") return { marked: [], typed: given.parts.filter((part) => typeof part === "string").join("") };
  const labels = item.options.map((option) => option.label);
  const marks = item.multiSelect ? given.split(", ").map((label) => labels.indexOf(label)) : [];
  if (marks.length && marks.every((m) => m >= 0)) return { marked: marks, typed: "" };
  return { marked: [], typed: given };
}

/** The shown question's marks as its answer, else none. */
export const markedLabels = (item: PendingQuestion["items"][number], marked: readonly number[]): Given => (marked.length ? marked.map((m) => item.options[m]!.label).join(", ") : null);

/** Sends a card's answers; what was kept for it goes once the Mac takes them, so a refused round comes back as it was. */
export async function sendAnswers(session: string, question: PendingQuestion, answers: readonly (Given | undefined)[], onStale?: () => void) {
  await send(session, question, ["answer", session, question.id, "--answers", JSON.stringify(answers.map((each) => each ?? null))], onStale);
  if (answering.get().get(session)?.get(question.id)?.error === undefined) kept.delete(keptKey(session, question));
}

/** Each session's question card that waits and can take words (not held, not stale), and what shows it again if hidden. */
export const openCards = new Map<string, { question: PendingQuestion; show: () => void }>();

/**
 * Build's message as the open card's answer, in its open question, with the answers already given, as the desktop's
 * `answerWith`: a plain send would end the card with the message alone. False with no card to take it. Refused, the
 * card comes back as it was; `onStale`: the card closed first, so the message answered nothing.
 */
export function answerWith(session: string, message: string, onStale: () => void): boolean {
  const card = openCards.get(session);
  if (!card) return false;
  const { question } = card;
  const key = keptKey(session, question);
  let now = kept.get(key) ?? FRESH;
  const at = Math.min(now.at, question.items.length - 1);
  const item = question.items[at]!;
  // A pick still showing its checkmark counts as given, and no longer answers by itself.
  const pick = picks.get(key);
  if (pick !== undefined) {
    picks.delete(key);
    now = { at, answers: question.items.map((_, i) => (i === at ? pick : now.answers[i])), ...restored(item, pick) };
    kept.set(key, now);
  }
  const { answers, typed, marked } = now;
  // The shown question as it stands: its words, else its marks, else its pick (a refused one comes back with no words), as the desktop's `current`.
  const given = answers[at];
  const shown = typed.trim() || markedLabels(item, marked) || (!item.multiSelect && item.options.some((option) => option.label === given) ? given! : null);
  const standing = question.items.map((_, i) => (i === at ? shown : (answers[i] ?? null)));
  void sendAnswers(session, question, withMessage(standing, answers, at, message), onStale).then(() => {
    if (answering.get().get(session)?.get(question.id)?.error !== undefined) card.show();
  });
  return true;
}
