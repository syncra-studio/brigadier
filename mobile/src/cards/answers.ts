// Answers on their way, in the store the desktop's session/decisions.tsx keeps them in: the card goes at once; a refusal
// brings it back with its words; one the Mac took stays hidden until Rust no longer lists it. Nothing is ever resent by itself.
import { refusalWords } from "../../../app/shared/cards";
import { answerOf, answering, type CardAnswer, overlay as overlaid, saidDraft, sendAnswer, setAnswer } from "../../../app/shared/cards-state";
import type { Frame } from "../../../app/shared/client";
import type { Session } from "../../../app/shared/thread";
import * as Haptics from "expo-haptics";
import { runOn, signed } from "../act/act";
import { forMac } from "../compose/state";
import { macNow } from "../link";

export { answering };

/** The thread with the answers on their way already in its rows, and their cards gone, as the desktop's. */
export const overlay = (session: Session) => overlaid(session, answering.get().get(session.id), (draft, images) => saidDraft(forMac().files.of(session.id).all, draft, images));

/** Rust's refusal in words, and the phone's own two. */
function refusal(reply: Frame): string {
  // The phone's allowlist refuses an answer to a request that no longer waits before the answer is read.
  if (reply.error === "Not from the phone") return "Nothing is waiting for this answer";
  // No reply from the Mac, its stream ended or its wait over: it may have been taken. Check before answering again.
  if (reply.error === "closed" || reply.error === "timeout") return `Your answer may not have reached your computer`;
  return refusalWords(reply);
}

/** Nothing took the answer, as its card closed first. A reply lost on the way isn't this: the answer may have been taken. */
const closedFirst = (reply: Frame) => reply.error === "Not from the phone" || reply.error === "not_running" || (reply.error === "not_pending" && reply.why !== "uncertain");

const once = (args: string[]): Promise<Frame> => runOn(macNow(), args);

/**
 * An answer through Rust (`brigadier answer`): one-time straight through, a lasting one signed with no prompt. With
 * `onStale`, one whose card closed first goes there instead; not after a try that failed, which may be what closed it.
 */
export async function send(session: string, answer: Omit<CardAnswer, "state" | "error">, { onStale, lasting }: { onStale?: () => void; lasting?: boolean } = {}) {
  const error = await sendAnswer(lasting ? (args) => signed(args) : once, session, answer, { onStale, words: refusal, stale: closedFirst });
  if (error !== null) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  else if (answerOf(session, answer.request.id)) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
}

/** Drops what is no longer needed: a taken answer once Rust stops listing its card, or a refused one dismissed. */
export const forget = (session: string, request: string) => setAnswer(session, request, undefined);
