import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { type ApprovalDecision, ApprovalSlot, forgetReasons, MoreWaiting, type PendingApproval } from "../components/composer/approval";
import { StepCounter } from "../components/composer/decision-parts";
import { forgetQuestions, type Given, type PendingQuestion, QuestionCard, standing } from "../components/composer/question";
import { forgetCard, withMessage } from "../components/composer/question-kept";
import type { Draft } from "../components/composer/draft";
import type { CardEsc } from "../components/composer/send-button";
import { RailItem, WaitingRow } from "../components/composer/rail";
import { ask, threadSource } from "../daemon";
import { useFamilyRows, useOnline } from "../daemon-hooks";
import type { Session } from "../thread/item";
import type { Source } from "../thread/thread";
import { WAITING_FOR_YOU } from "../../../shared/cards";
import { answering, approvalPrioritySort, type CardAnswer, overlay as sharedOverlay, sendAnswer, setAnswer, settleAnswers, staleAnswers } from "../../../shared/cards-state";
import { NIGHT_WORDS } from "../../../shared/session/composer";
import { familyOf } from "../../../shared/workers";
import type { Runner } from "./composer";
import { BrowserActivityRail } from "./browser-rail";
import { saidDraft } from "./files";

/*
 * Answers to the agent's requests, shown at once [D30, D203]: the card goes and the thread row shows the answer, by
 * request id, until Rust's own row has it. One logged but not proven delivered stays hidden, its row Rust's, until
 * Rust's row moves on; it's never shown as delivered nor sent again [D222]. A refusal brings the card back with its
 * error; one Rust no longer lists (a stale request: the turn ended, it was answered elsewhere) gets Dismiss beside it.
 */
type Answer = CardAnswer;
const subscribe = answering.subscribe;
export const subscribeAnswers = subscribe;
let answeringRev = 0;
answering.subscribe(() => answeringRev++);
export const answersVersion = () => answeringRev;

/** Whether a live thread snapshot has an approval or question card currently waiting on the user. */
export const hasLiveCard = (session: Session | null | undefined): boolean =>
  Boolean(session && ((session.approvals ?? []).some((each) => !each.review && !each.revising) || (session.questions ?? []).some((each) => !each.held)));

/** Whether the user just answered all waiting cards in `session` before Rust's row caught up. */
export function hasAnsweredCards(session: string): boolean {
  const mine = answering.get().get(session);
  if (!mine || mine.size === 0) return false;
  let active = false;
  for (const each of mine.values()) if (each.error === undefined) { active = true; break; }
  if (!active) return false;
  const shown = answeringSource.get();
  return shown?.id === session ? !hasLiveCard(shown) : true;
}

/** A draft answer as its row shows it, its files from the session's own. */
const overlay = (session: Session, mine: ReadonlyMap<string, Answer> | undefined) => sharedOverlay(session, mine, (draft, images) => saidDraft(session.id, draft, images));

let answeringMemo: { from: Session | null; mine: ReadonlyMap<string, Answer> | undefined; out: Session | null } = { from: null, mine: undefined, out: null };
/** The open thread with the answers on their way already in it. */
export const answeringSource: Omit<Source, "older"> & Pick<typeof threadSource, "older" | "newer" | "latest" | "jump" | "findOlder"> = {
  subscribe(listener) {
    const off = threadSource.subscribe(listener);
    const offMine = subscribe(listener);
    return () => {
      off();
      offMine();
    };
  },
  get() {
    const from = threadSource.get();
    const mine = from ? answering.get().get(from.id) : undefined;
    if (from !== answeringMemo.from || mine !== answeringMemo.mine) answeringMemo = { from, mine, out: from && overlay(from, mine) };
    return answeringMemo.out;
  },
  older: () => threadSource.older(),
  newer: () => threadSource.newer(),
  latest: () => threadSource.latest(),
  jump: (n) => threadSource.jump(n),
  findOlder: (query, limit) => threadSource.findOlder(query, limit),
};

/** Another snapshot (a worker's tab) with its answers on their way in it, as `answeringSource` is the open thread's [D305]. */
export function withAnswers(from: Source): Source & { raw(): Session | null } {
  let memo: typeof answeringMemo = { from: null, mine: undefined, out: null };
  return {
    subscribe(listener) {
      const off = from.subscribe(listener);
      const offMine = subscribe(listener);
      return () => {
        off();
        offMine();
      };
    },
    get() {
      const now = from.get();
      const mine = now ? answering.get().get(now.id) : undefined;
      if (now !== memo.from || mine !== memo.mine) memo = { from: now, mine, out: now && overlay(now, mine) };
      return memo.out;
    },
    raw: () => from.get(),
    older: from.older,
  };
}

/**
 * Sends an answer through Rust (`brigadier answer`); the promise fails with a refusal's words, after the card was already
 * hidden. `owner`: whose card shows it, a worker's approval its parent's, so its error and Dismiss stay there.
 */
const send = (run: Runner, session: string, answer: Omit<Answer, "state">, onStale?: () => void, owner = session): Promise<void> =>
  sendAnswer(run, session, answer, { owner, onStale }).then((error) => {
    if (error !== null) throw new Error(error);
  });

// Each session's question card shown while it can take words (not held, not stale), and what brings it back from aside.
// More than one while the Mockups board shows the same chat: each takes out only its own.
const openCards = new Map<string, Set<{ question: PendingQuestion; show: () => void }>>();
/** The question card in `session` that waits on the user and can take words now, if one does. */
export const openQuestion = (session: string) => [...(openCards.get(session) ?? [])].at(-1) ?? null;

/**
 * A message sent while the open card has answers given on it goes as that card's answer, in its open question, so they
 * aren't lost; a plain send would end the card with the message alone. Whether it went so; refused, `onRefused`.
 * `request`: only that card, answers given or not, never another open by then. `onStale`: the card closed first, so the
 * message answered nothing.
 */
export function answerWith(
  run: Runner,
  session: string,
  message: Draft,
  onRefused?: (error: string) => void,
  options?: { request?: string; onStale?: () => void },
): boolean {
  const question = openQuestion(session)?.question;
  // A worker's card is kept under the worker, as its files are.
  const target = (question as Partial<FromWorker> | undefined)?.session ?? session;
  const takes = options?.request ? question?.id === options.request : question && standing(target, question).some((given) => given !== null);
  if (!question || !takes) return false;
  void send(run, target, { request: question, answers: withMessage(target, question, message) }, options?.onStale, session).then(
    () => forgetCard(target, question),
    (cause: Error) => onRefused?.(cause.message),
  );
  return true;
}

/** A worker's approval or question on its parent's cards: the worker answers it. */
type FromWorker = { session: string };
type WorkerApproval = PendingApproval & FromWorker;
type WorkerQuestion = PendingQuestion & FromWorker & { agent: string };
type Asked = { approvals: WorkerApproval[]; questions: WorkerQuestion[] };
const NONE_ASKED: Asked = { approvals: [], questions: [] };

/**
 * What its workers, theirs too, wait on the user for (at Ask, a question, a limit's hold) [D126]: on the parent's own
 * cards, each naming its worker, as the old app's. Rust's snapshot of each, asked again only as that worker's row changes.
 */
function useWorkerAsks(owner: string): Asked {
  const family = useFamilyRows(owner);
  const asking = useMemo(() => familyOf(family, owner).filter((row) => row.worker.kind === "needsYou" || row.worker.kind === "limit"), [family, owner]);
  const key = asking.map((row) => `${row.id}:${row.updated}`).join(" ");
  const [found, setFound] = useState<ReadonlyMap<string, Asked>>(new Map());
  // Each worker's row as last asked: an unchanged one isn't asked again; a failed peek, or a reconnect, asks again.
  const asked = useRef(new Map<string, number>());
  const online = useOnline();
  // A failed peek tries again shortly: a waiting worker's row doesn't change to ask it again.
  const [retry, setRetry] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!online) return void asked.current.clear();
    const now = new Set(asking.map((row) => row.id));
    for (const id of asked.current.keys()) if (!now.has(id)) asked.current.delete(id);
    setFound((was) => ([...was.keys()].every((id) => now.has(id)) ? was : new Map([...was].filter(([id]) => now.has(id)))));
    for (const row of asking) {
      if (asked.current.get(row.id) === row.updated) continue;
      asked.current.set(row.id, row.updated);
      const tag = { agent: row.title, session: row.id };
      ask({ op: "peek", session: row.id }, (reply) => {
        // A newer ask is on its way, or the worker no longer waits.
        if (asked.current.get(row.id) !== row.updated) return;
        // What it showed stays till a peek reads it again.
        if (!reply.ok) return void (asked.current.delete(row.id), clearTimeout(timer.current), (timer.current = setTimeout(() => setRetry((n) => n + 1), 2000)));
        const session: Pick<Session, "approvals" | "questions"> | null = reply.session;
        const approvals = (session?.approvals ?? []).map((each) => ({ ...each, ...tag }));
        const questions = (session?.questions ?? []).map((each) => ({ ...each, ...tag, title: each.title ? `${each.title} · ${row.title}` : row.title }));
        setFound((was) => new Map(was).set(row.id, { approvals, questions }));
      });
    }
  }, [key, online, retry]);
  return useMemo(() => (found.size === 0 ? NONE_ASKED : { approvals: [...found.values()].flatMap((each) => each.approvals), questions: [...found.values()].flatMap((each) => each.questions) }), [found]);
}

/**
 * What waits on the user in this session: Rust's lists without the answers on their way, plus refused stale ones, and
 * its workers' approvals and questions. Once per composer: its cards take it from there.
 */
export function useDecisions(id: string, source: Source) {
  // Its workers' answers too: those are kept under this session, whose card shows them.
  const all = useSyncExternalStore(subscribe, answering.get);
  const mine = all.get(id);
  const hasMine = Boolean(mine?.size);
  // Subscribe only to this session's pending approvals/questions (and raw while settling an answer) so streaming tokens don't re-render the composer.
  const snap = useRef<{ approvals: Session["approvals"]; questions: Session["questions"]; raw: Session | null }>({ approvals: undefined, questions: undefined, raw: null });
  const { approvals: ownApprovals, questions: ownQuestions, raw } = useSyncExternalStore(source.subscribe, () => {
    const shown = source.get();
    const s = shown?.id === id ? shown : null;
    const rawNow = hasMine ? ((source as { raw?: () => Session | null }).raw?.() ?? threadSource.get()) : null;
    const approvals = s?.approvals;
    const questions = s?.questions;
    const cur = snap.current;
    if (cur.approvals === approvals && cur.questions === questions && cur.raw === rawNow) return cur;
    return (snap.current = { approvals, questions, raw: rawNow });
  });
  const fromWorkers = useWorkerAsks(id);
  const asked = useMemo(() => [...fromWorkers.approvals, ...fromWorkers.questions], [fromWorkers]);
  const workersAsked = useRef(new Set<string>());
  // A worker's card answered goes at once; refused, it comes back with its error.
  const open = (each: { id: string }) => mine?.get(each.id)?.error !== undefined || !mine?.has(each.id);
  useEffect(() => {
    const cur = raw ?? ((source as { raw?: () => Session | null }).raw?.() ?? threadSource.get());
    if (cur?.id !== id) return;
    if (mine?.size) settleAnswers(cur, mine);
    // A worker's answer taken goes once that worker no longer lists it.
    for (const each of mine?.values() ?? [])
      if ("session" in each.request && each.error === undefined && each.state !== "sending" && !asked.some((one) => one.id === each.request.id)) setAnswer(id, each.request.id, undefined);
    // The cards' kept text goes with requests that no longer wait, so nothing outlives its request.
    const keep = new Set([...(cur.approvals ?? []), ...(cur.questions ?? []), ...asked].map((each) => each.id).concat([...(mine?.keys() ?? [])]));
    forgetReasons(id, keep);
    forgetQuestions(id, keep);
    // A worker's question's draft is kept under the worker, as its card has it.
    const workers = new Set(asked.map((each) => each.session));
    for (const worker of new Set([...workersAsked.current, ...workers])) forgetQuestions(worker, keep);
    workersAsked.current = workers;
  }, [raw, ownApprovals, ownQuestions, mine, asked, id, source]);
  // Refused, and nothing waits on it any more (the turn ended, it was answered elsewhere): stale.
  const stale = staleAnswers(mine, new Set([...(ownApprovals ?? []), ...(ownQuestions ?? []), ...asked].map((each) => each.id)));
  // A plan its review holds, or its agent revises, has nothing to answer: what can be answered (its reviewer's own ask) shows first [D395, D401].
  const approvals: (PendingApproval | WorkerApproval)[] = approvalPrioritySort([...(ownApprovals ?? []), ...stale.flatMap((each) => ("items" in each.request ? [] : [each.request])), ...fromWorkers.approvals.filter(open)]);
  const questions: (PendingQuestion | WorkerQuestion)[] = [...(ownQuestions ?? []), ...stale.flatMap((each) => ("items" in each.request ? [each.request] : [])), ...fromWorkers.questions.filter(open)];
  return {
    approvals,
    questions,
    error: (request: string) => mine?.get(request)?.error ?? null,
    /** A stale card's Dismiss (PROPOSED): nothing waits on it, so it only goes. */
    dismiss: (request: string) => (stale.some((each) => each.request.id === request) ? () => setAnswer(id, request, undefined) : undefined),
  };
}

/**
 * The approvals waiting [D199, D203, D317]: in the composer's place, the field kept hidden under it. Deny with what
 * to do instead [D192], Allow … for this session from Rust's grant structure [D65, D193], Allow once; nothing else
 * while one waits [D327]. A refusal's error is Rust's, kept with the answer.
 */
export type Decisions = ReturnType<typeof useDecisions>;

export function SessionApprovals({ id, run, waiting, onEsc }: { id: string; run: Runner; waiting: Decisions; onEsc: CardEsc }) {
  const { approvals, dismiss, error } = waiting;
  return (
    <ApprovalSlot
      session={id}
      approvals={approvals}
      dismiss={dismiss}
      error={error}
      onEsc={onEsc}
      onAnswer={(request, decision, reason) => {
        const found = approvals.find((each) => each.id === request);
        return found ? send(run, "session" in found ? found.session : id, { request: found, decision, reason }, undefined, id) : Promise.resolve();
      }}
    />
  );
}

/**
 * The questions waiting, on the rail above the composer, one at a time, ‹ 1 of 2 › between them; Esc puts them aside
 * [D199, D207]. A mockup's card shows its variants' pictures as they are now, and Open brings its own tab to the front.
 * Above them, the session's browser tabs its agents wait on or drive (browser-rail.tsx).
 */
export function SessionQuestions(props: QuestionsProps) {
  return (
    <>
      <BrowserActivityRail session={props.id} />
      <Questions {...props} />
    </>
  );
}

type QuestionsProps = { id: string; run: Runner; waiting: Decisions; /** Asked before a night, which starts once they're answered. */ night?: boolean; /** The agent that takes an answer's images, and whether its model can. */ backend?: string; images: boolean };

function Questions({ id, run, waiting, night, ...takes }: QuestionsProps) {
  const { questions, error, dismiss } = waiting;
  const [aside, setAside] = useState(false);
  // The card shown, by id, so another coming or going doesn't change it; where it was, for the one after it when it goes.
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const found = questions.findIndex((each) => each.id === shown.id);
  const at = found >= 0 ? found : Math.min(shown.index, questions.length - 1);
  const question = questions[at];
  if (shown.id !== (question?.id ?? null)) setShown({ id: question?.id ?? null, index: Math.max(at, 0) });
  const taking = question && !question.held && !dismiss(question.id) ? question : null;
  useEffect(() => {
    if (!taking) return;
    const mine = { question: taking, show: () => setAside(false) };
    const cards = openCards.get(id) ?? new Set();
    openCards.set(id, cards.add(mine));
    return () => void cards.delete(mine);
  });
  if (!question) return null;
  const target = "session" in question ? question.session : id;
  if (aside) return <WaitingRow count={questions.length} onShow={() => setAside(false)} />;
  // The other decisions waiting, a step away, under either card.
  const steps = questions.length > 1 && (
    <div className="flex items-start">
      <MoreWaiting more={questions.length - 1 - at} />
      <StepCounter
        noun="decision"
        at={at}
        count={questions.length}
        canBack={at > 0}
        canForward={at < questions.length - 1}
        onStep={(by) => setShown({ id: questions[at + by]?.id ?? null, index: at + by })}
        className="ms-auto pe-4 pb-3"
      />
    </div>
  );
  return (
    <RailItem variant="decision" label={night ? NIGHT_WORDS.beforeYouGo : WAITING_FOR_YOU}>
      <QuestionCard
        key={question.id}
        session={target}
        run={run}
        {...takes}
        question={question}
        error={error(question.id)}
        dismiss={dismiss(question.id)}
        onAnswer={(answers) => send(run, target, { request: question, answers }, undefined, id)}
        onDismiss={() => setAside(true)}
        footer={
          <>
            {night && <p className="px-4 pb-3 text-xs text-muted-foreground">{NIGHT_WORDS.starts}</p>}
            {steps}
          </>
        }
      />
    </RailItem>
  );
}
