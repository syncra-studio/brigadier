// Where the user is on each question card, kept outside it in the desktop's per-question shape (app/shared/cards-state.ts);
// and a message's words and files put in one.
import { type Given, type PendingQuestion, withMessage } from "../../../app/shared/cards";
import { answerOf, asGiven, cardKey, currentOf, FRESH as BARE, type Kept as Shared, put, shownParts } from "../../../app/shared/cards-state";
import { isEmpty } from "../../../app/shared/draft";
import { forMac } from "../compose/state";
import { send } from "./answers";

/** The desktop's kept card; `build`: the message last put among its answers, and its files. */
export type Kept = Shared & { build?: { words: string; tiles: readonly string[] } };
/** By `keptKey`, so leaving the thread and coming back finds the card as it was. */
export const kept = new Map<string, Kept>();
export const FRESH: Kept = BARE;
export const keptKey = (session: string, question: PendingQuestion) => cardKey(session, question.id);
/** The label just picked on a card, while its checkmark shows; taken from here, it doesn't answer by itself. */
export const picks = new Map<string, string>();

/** The draft a question's files are tiles of, as the desktop's: its card's key and its place in the round. */
export const tilesKey = (card: string, at: number) => `${card}\n${at}`;
/** A question's answer as it stands, its files with it, the failed ones left out: the shared `currentOf`. */
export function current(session: string, question: PendingQuestion, now: Kept, at: number): Given {
  const { of } = forMac().files;
  const tiles = of(tilesKey(keptKey(session, question), at)).tiles.filter((id) => of(session).all.get(id)?.state !== "failed");
  return currentOf(question.items[at]!, now, at, question.held, tiles);
}

/** Sends a card's answers; what was kept for it goes once the Mac takes them, so a refused round comes back as it was. */
export async function sendAnswers(session: string, question: PendingQuestion, answers: readonly (Given | undefined)[], onStale?: () => void) {
  await send(session, { request: question, answers: answers.map((each) => each ?? null) }, { onStale });
  if (answerOf(session, question.id)?.error !== undefined) return;
  const key = keptKey(session, question);
  kept.delete(key);
  question.items.forEach((_, at) => forMac().files.sent(tilesKey(key, at)));
}

/** Each session's question card that waits and can take words (not held, not stale), and what shows it again if hidden. */
export const openCards = new Map<string, { question: PendingQuestion; show: () => void }>();

/**
 * A message sent while the card is open as its answer, in its open question, with the answers already given, as the
 * desktop's `answerWith`. Refused, the card comes back with the words typed and the files in its field (`typed`, `tiles`:
 * `message` without its chips); `onStale`: the card closed first, so the message answered nothing. Whether nothing refused it.
 */
export function answerWith(session: string, typed: string, tiles: readonly string[], message: Given, onStale: () => void): Promise<boolean> {
  const card = openCards.get(session)!;
  const { question } = card;
  const key = keptKey(session, question);
  const { files } = forMac();
  let now = kept.get(key) ?? FRESH;
  const at = Math.min(now.page, question.items.length - 1);
  // A pick still showing its checkmark counts as given, and no longer answers by itself.
  const pick = picks.get(key);
  if (pick !== undefined) {
    picks.delete(key);
    files.sent(tilesKey(key, at));
    now = { ...now, page: at, answers: put(now.answers, at, pick), drafts: put(now.drafts, at, undefined), marked: put(now.marked, at, undefined) };
    kept.set(key, now);
  }
  const { answers, build } = now;
  // A refused message is already among them: this one takes its place.
  const bare = (given: Given): Given => {
    if (!build || given === null) return given;
    const { parts, attachmentIds } = typeof given === "string" ? { parts: [given], attachmentIds: [] } : given;
    const left = { parts: parts.map((part) => (typeof part === "string" ? part.replace(build.words, "") : part)), attachmentIds: attachmentIds.filter((id) => !build.tiles.includes(id)) };
    return isEmpty(left) ? null : asGiven(left);
  };
  const standing = question.items.map((_, i) => bare(current(session, question, now, i)));
  if (build) question.items.forEach((_, i) => files.sent(tilesKey(key, i), build.tiles));
  const sent = withMessage(standing, answers, at, message);
  // Kept as it went, the message in its field and what's open still open, for a refusal to bring back; taken, `sendAnswers` drops it.
  const slot = sent.findIndex((each, i) => each !== standing[i]);
  const own = { parts: typed ? [typed] : [], attachmentIds: [...tiles] };
  const back = withMessage(standing, answers, at, isEmpty(own) ? null : asGiven(own));
  files.restore(session, tiles, tilesKey(key, slot));
  const item = question.items[slot]!;
  kept.set(key, { ...now, page: slot, answers: back.map((each, i) => (answers[i] === undefined ? undefined : each)), drafts: put(now.drafts, slot, shownParts(item, back[slot]!, undefined)), marked: put(now.marked, slot, []), build: { words: typed, tiles } });
  return sendAnswers(session, question, sent, onStale).then(() => {
    const refused = answerOf(session, question.id)?.error !== undefined;
    if (refused) card.show();
    return !refused;
  });
}
