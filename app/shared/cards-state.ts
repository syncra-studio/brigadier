// The cards' state both apps keep: where the user is on a question card, and the answers on their way, which hide
// their card at once and show in its thread row until Rust's own row has them [D30, D203, D222].
import { useState } from "react";
import { type ApprovalDecision, type Given, type PendingApproval, type PendingQuestion, type QuestionItem, refusalWords } from "./cards";
import type { Frame } from "./client";
import { chipText, type Draft, isEmpty, plainText } from "./draft";
import type { Attached } from "./files";
import type { WorkerRow } from "./rows";
import type { Runner } from "./session/run";
import { store } from "./store";
import type { Item, SentFile, Session } from "./thread";
import { familyOf } from "./workers";

/** A card cache's key: request ids are only unique within their session. */
export const cardKey = (session: string, id: string) => `${session}\n${id}`;

/** Drops a session's cached cards that are no longer waiting, settled or gone. */
export function forgetCards(cache: Map<string, unknown>, session: string, keep: ReadonlySet<string>): void {
  for (const key of cache.keys()) if (key.startsWith(`${session}\n`) && !keep.has(key.slice(session.length + 1))) cache.delete(key);
}

/** The card shown, by id, so another coming or going doesn't change it; where it was, for the one after it when it goes. */
export function useShown<T extends { id: string }>(cards: readonly T[]) {
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const found = cards.findIndex((each) => each.id === shown.id);
  const at = Math.max(found >= 0 ? found : Math.min(shown.index, cards.length - 1), 0);
  const card = cards[at] as T | undefined;
  if (shown.id !== (card?.id ?? null)) setShown({ id: card?.id ?? null, index: at });
  return { card, at, show: (index: number) => setShown({ id: cards[index]?.id ?? null, index }) };
}

/** A plan its review holds, or its agent revises: nothing to answer yet [D395, D401]. */
export const approvalWaiting = (approval: Pick<PendingApproval, "review" | "revising">) => Boolean(approval.review || approval.revising);

/** What can be answered first, a held or revised plan after it. */
export const approvalPrioritySort = <T extends Pick<PendingApproval, "review" | "revising">>(approvals: readonly T[]): T[] =>
  [...approvals].sort((a, b) => Number(approvalWaiting(a)) - Number(approvalWaiting(b)));

export const put = <T>(list: readonly T[], at: number, value: T): T[] => {
  const next = [...list];
  next[at] = value;
  return next;
};

/** The workers under `owner`, theirs too: `at`, when an asking one's row changed (at Ask, a question, a limit's hold) [D126]; 0 for one that isn't. */
export const askingWorkers = (rows: readonly { id: string; title: string; updated: number; worker?: WorkerRow | null }[], owner: string) =>
  familyOf(rows, owner).map(({ id, title, updated, worker }) => ({ id, title, at: worker.kind === "needsYou" || worker.kind === "limit" ? updated : 0 }));

/** A worker's cards on the cards of `parent`, each naming its worker: the worker (`session`) answers them. */
export function workerCards({ id, title }: { id: string; title: string }, parent: string, from: Pick<Session, "approvals" | "questions"> | null) {
  const tag = { agent: title, session: id, parent };
  return {
    approvals: (from?.approvals ?? []).map((each) => ({ ...each, ...tag })),
    questions: (from?.questions ?? []).map((each) => ({ ...each, ...tag, title: each.title ? `${each.title} · ${title}` : title })),
  };
}

/** Where the user is on a card: an answer per question (undefined still open, null skipped), the words typed on each, the lit and marked answers. */
export type Kept = {
  page: number;
  answers: readonly (Given | undefined)[];
  drafts: readonly (Draft["parts"] | undefined)[];
  lit: readonly (number | null | undefined)[];
  marked: readonly (readonly number[] | undefined)[];
};
export const FRESH: Kept = { page: 0, answers: [], drafts: [], lit: [], marked: [] };

/** A field's words and files as an answer: a draft with files or a quote (or a held card's, Rust's own), else its words. */
export const asGiven = ({ parts, attachmentIds }: Draft, held?: boolean): Given =>
  held || attachmentIds.length > 0 || parts.some((part) => typeof part !== "string" && ("attachmentId" in part || part.kind === "quote")) ? { parts, attachmentIds } : plainText(parts).trim();

/** What a question's field opens with: a draft answer's words, or words given that aren't a pick. */
export function shownParts(item: QuestionItem, given: Given | undefined, marks: readonly number[] | undefined): Draft["parts"] {
  if (given && typeof given !== "string") return given.parts;
  const pick = item.options.some((option) => option.label === given) || (item.multiSelect && marks?.map((index) => item.options[index]?.label).join(", ") === given);
  return typeof given === "string" && !pick ? [given] : [];
}

/** The marks a question opens with: kept ones, else a multi-select answer's labels. */
export function shownMarks(item: QuestionItem, given: Given | undefined, marks: readonly number[] | undefined): readonly number[] {
  if (marks) return marks;
  if (!item.multiSelect || typeof given !== "string") return [];
  const at = given.split(", ").map((label) => item.options.findIndex((option) => option.label === label));
  return at.every((each) => each >= 0) ? at : [];
}

/** The answer picked on a single-select question, kept to light it again; -1 none. */
export const pickedOf = (item: QuestionItem, given: Given | undefined) => (item.multiSelect ? -1 : item.options.findIndex((option) => option.label === given));

/**
 * A question's answer as it stands: its field with its files, else its marks, else its pick; null for none. Read live,
 * so one changed after paging back to it counts without Next. `files`: the field's tiles, where the app keeps them apart.
 */
export function currentOf(item: QuestionItem, kept: Kept, at: number, held?: boolean, files: readonly string[] = []): Given {
  const given = kept.answers[at];
  const draft = { parts: kept.drafts[at] ?? shownParts(item, given, kept.marked[at]), attachmentIds: [...files] };
  if (!isEmpty(draft)) return asGiven(draft, held);
  const marks = kept.marked[at] ?? shownMarks(item, given, undefined);
  if (marks.length) return marks.map((one) => item.options[one]!.label).join(", ");
  return pickedOf(item, given) >= 0 ? (given as string) : null;
}

/** A question answered: the round goes on to the first one still open (`open`, -1 when none is left). */
export function answered(kept: Kept, count: number, at: number, given: Given, now: (index: number) => Given | undefined): { kept: Kept; answers: (Given | undefined)[]; open: number } {
  const answers = Array.from({ length: count }, (_, index) => (index === at ? given : now(index)));
  const open = answers.findIndex((each) => each === undefined);
  return { kept: { ...kept, answers, drafts: put(kept.drafts, at, undefined), ...(open >= 0 && { page: open }) }, answers, open };
}

/** Each question of a row with its answer in words, as an answered row lists them. */
export const questionPairs = <T>(items: readonly QuestionItem[], answers: readonly (string | null)[] | null | undefined, question: string, answer: string | null, words: (item: QuestionItem, given: string | null) => T) =>
  items.length > 0 ? items.map((item, at) => ({ text: item.text, given: words(item, answers ? (answers[at] ?? null) : at === 0 ? answer : null) })) : [{ text: question, given: answer as T | string | null }];

/** A card's words split on their backticked names: odd parts are code. */
export const codeSpanTokens = (text: string) => text.split(/`([^`\n]+)`/).map((part, index) => ({ text: part, code: index % 2 === 1 }));

/** An answer on its way: the card goes at once; refused, it comes back with its error; taken, it stays hidden until Rust's row moves on. */
export type CardAnswer = {
  request: PendingApproval | PendingQuestion;
  decision?: ApprovalDecision;
  /** What to do instead, typed with a deny [D192]. */
  reason?: string;
  answers?: Given[];
  /** How far it got: on its way, delivered, or logged without proof it was delivered. */
  state: "sending" | "delivered" | "logged";
  /** Rust refused it; kept, with the card, until answered again or (once Rust no longer lists it) dismissed. */
  error?: string;
};
/** By the session whose card shows it (a worker's approval: its parent's), then request id. */
export const answering = store<ReadonlyMap<string, ReadonlyMap<string, CardAnswer>>>(new Map());

export function setAnswer(session: string, request: string, answer: CardAnswer | undefined): void {
  const mine = new Map(answering.get().get(session));
  if (answer) mine.set(request, answer);
  else mine.delete(request);
  answering.set(new Map(answering.get()).set(session, mine));
}
export const answerOf = (session: string, request: string) => answering.get().get(session)?.get(request);

export const requestOf = (item: Item) => (item.kind === "approval" ? item.request.id : item.kind === "question" ? item.request?.id : undefined);
/** Rust's row shows an answer. */
export const decided = (item: Item) => (item.kind === "approval" ? item.decision === "approved" || item.decision === "denied" : item.kind === "question" && item.answer !== null && !item.withdrawn);
/** Rust's row no longer waits: answered or withdrawn. */
export const moved = (item: Item) => (item.kind === "approval" ? item.decision !== null : item.kind === "question" && (item.answer !== null || item.withdrawn === true));

/** Rust's rows of `session` against its answers on their way: those whose row caught up go. */
export function settleAnswers(session: Session, mine: ReadonlyMap<string, CardAnswer> | undefined): void {
  for (const item of session.items) {
    const request = requestOf(item);
    const answer = request === undefined ? undefined : mine?.get(request);
    // One on its way waits for its reply (Rust's row reads withdrawn between log and delivery); a refused one for another answer or its Dismiss.
    if (!answer || answer.error !== undefined || answer.state === "sending") continue;
    if (answer.state === "delivered" ? decided(item) : moved(item)) setAnswer(session.id, request!, undefined);
  }
}

/** A draft answer's files (`all`: its session's) as Rust keeps a sent message's, and its words as Rust's row shows them, `from` images before its first. */
export function saidDraft(all: ReadonlyMap<string, Attached>, draft: Draft, from: number): { text: string; files: SentFile[]; images: number } {
  let n = from;
  const image = () => `[Image #${++n}]`;
  let text = draft.parts.map((part) => (typeof part === "string" ? part : part.kind === "image" ? image() : part.kind === "paste" ? (part.preview ?? "") : chipText(part))).join("");
  const tiles = draft.attachmentIds.flatMap((id) => all.get(id) ?? []);
  const isImage = (each: Attached) => each.mime.startsWith("image/");
  for (const each of [...tiles.filter(isImage), ...tiles.filter((one) => !isImage(one))]) text += `${text && !/\s$/.test(text) ? " " : ""}${isImage(each) ? image() : `[${each.name}]`}`;
  const ids = [...draft.parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : [])), ...draft.attachmentIds];
  return { text, images: n, files: [...new Set(ids)].flatMap((id) => all.get(id) ?? []).map(({ id, name, mime }) => ({ id, name, mime, bytes: 0, pasted: mime === "text/plain" && !draft.attachmentIds.includes(id) })) };
}

type Said = (draft: Draft, images: number) => { text: string; files: SentFile[] | null; images: number };
const plainSaid: Said = (draft, images) => ({ text: plainText(draft.parts), files: null, images });

/** The thread with the answers on their way already in its rows, and their cards gone. `said`: a draft answer as its row shows it. */
export function overlay(session: Session, mine: ReadonlyMap<string, CardAnswer> | undefined, said: Said = plainSaid): Session {
  if (!mine?.size) return session;
  const hidden = (id: string) => mine.has(id) && mine.get(id)?.error === undefined;
  return {
    ...session,
    items: session.items.map((item) => {
      const id = requestOf(item);
      const answer = id === undefined ? undefined : mine.get(id);
      if (!answer || answer.error !== undefined || answer.state === "logged" || decided(item)) return item;
      if (item.kind === "approval") return { ...item, decision: answer.decision === "deny" ? "denied" : "approved" };
      if (item.kind === "question") {
        let images = 0;
        const each = (answer.answers ?? []).map((one) => {
          if (one === null || typeof one === "string") return { text: one, files: null };
          const shown = said(one, images);
          images = shown.images;
          return shown;
        });
        const answers = each.map((one) => one.text);
        return { ...item, answer: answers.filter((one) => one !== null).join("\n"), answers, files: each.map((one) => one.files), withdrawn: false };
      }
      return item;
    }),
    approvals: session.approvals?.filter((each) => !hidden(each.id)),
    questions: session.questions?.filter((each) => !hidden(each.id)),
  };
}

/** Nothing took the answer, as its card closed first. A reply lost on the way isn't this: the answer may have been taken. */
const closedFirst = (reply: Frame) => (reply.error === "not_pending" && reply.why !== "uncertain") || reply.error === "not_running";

/**
 * Sends an answer through Rust (`brigadier answer`) after hiding its card; resolves with a refusal's words, else null.
 * `session` answers it, `owner` shows it (a worker's approval sits on its parent's card). With `onStale`, one whose card
 * closed first goes there instead; not after a try that failed, which may be what closed it: the same words would go twice.
 */
export async function sendAnswer(
  run: Runner,
  session: string,
  answer: Omit<CardAnswer, "state" | "error">,
  { owner = session, onStale, words = refusalWords, stale = closedFirst }: { owner?: string; onStale?: () => void; words?: (reply: Frame) => string; stale?: (reply: Frame) => boolean } = {},
): Promise<string | null> {
  const { request, decision, reason, answers } = answer;
  const retry = answerOf(owner, request.id)?.error !== undefined;
  const sending: CardAnswer = { ...answer, state: "sending" };
  setAnswer(owner, request.id, sending);
  // Files typed in the owner's composer are in its draft, not the worker's.
  const args = answers ? ["--answers", JSON.stringify(answers), ...(owner !== session ? ["--from", owner] : [])] : [decision!, ...(reason ? ["--reason", reason] : [])];
  const reply = await run(["answer", session, request.id, ...args]);
  if (reply.ok) {
    setAnswer(owner, request.id, { ...sending, state: reply.result === "delivered" ? "delivered" : "logged" });
    return null;
  }
  if (onStale && !retry && stale(reply)) {
    setAnswer(owner, request.id, undefined);
    onStale();
    return null;
  }
  const error = words(reply);
  // A held worker's card drawn again (its model filled): the refusal shows on the new card, the old id gone [C22].
  if (typeof reply.request === "string" && reply.request !== request.id) {
    setAnswer(owner, request.id, undefined);
    setAnswer(owner, reply.request, { ...sending, request: { ...request, id: reply.request }, error });
  } else setAnswer(owner, request.id, { ...sending, error });
  return error;
}

/** Withdrawn requests' kept answers that were refused and nothing lists any more: stale, with Dismiss. */
export const staleAnswers = (mine: ReadonlyMap<string, CardAnswer> | undefined, listed: ReadonlySet<string>) =>
  [...(mine?.values() ?? [])].filter((each) => each.error !== undefined && !listed.has(each.request.id));
