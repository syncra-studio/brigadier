// The cards waiting on the user, after the desktop's composer approval.tsx, question.tsx and decision-parts.tsx, answered from
// here: one-time answers straight through, lasting ones signed with no prompt.
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { APPROVAL_WORDS, type ApprovalDecision, type Given, lastingYes, moreWaiting, optionLook, type PendingApproval, type PendingQuestion, parseSecureForm, QUESTION_WORDS, WAITING_FOR_YOU } from "../../../app/shared/cards";
import { answered as answerRound, answerOf, approvalPrioritySort, approvalWaiting, askingWorkers, pickedOf, put, shownMarks, shownParts, useShown, workerCards } from "../../../app/shared/cards-state";
import { plainText } from "../../../app/shared/draft";
import { ChevronDown, Commit, Cursor, Dock, Globe, Key, PencilSquare, Phone, QuestionMarkCircle, Sparkle } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { answering, forget, send } from "../cards/answers";
import { useCardFiles } from "../cards/Files";
import { current, FRESH, type Kept, kept, keptKey, openCards, picks, sendAnswers, tilesKey } from "../cards/kept";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { ask } from "../link";
import { ownCard } from "../../../app/shared/session/send";
import { lists } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, fontWeight, radius, space, touch } from "../theme";
import { CardBody, CardHeader, CardInput, CloseButton, HiddenCard, Marker, Problem, StepCounter } from "./CardParts";
import { ThreadImage } from "./Image";
import { CodeSpans, describe } from "./rows/asks";
import { type IconType } from "./rows/parts";

export { CardSurface } from "./CardParts";

/** A worker's approval or question on its parent's card: the worker answers it. */
type FromWorker = { session?: string; parent?: string };
type Approval = PendingApproval & FromWorker;
type Question = PendingQuestion & FromWorker;

/**
 * Show one waiting question or approval in the composer's place, including the workers'.
 * Collapsed cards have a one-line bar each. Switching cards keeps the answers so far.
 */
export function useWaiting(id: string, approvals: readonly PendingApproval[] = [], questions: readonly PendingQuestion[] = []): { question: ReactNode; approval: ReactNode; bars: ReactNode[]; asking: boolean } {
  const session = id;
  // Hiding a card applies only to the requests already waiting.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const hide = (cards: string[], on: boolean) => setHidden((was) => (on ? new Set([...was, ...cards]) : new Set([...was].filter((each) => !cards.includes(each)))));
  const all = useSyncExternalStore(answering.subscribe, answering.get);
  const { approvals: workers, questions: workerQuestions, seen } = useWorkerAsks(session);
  const mine = (owner: string) => all.get(owner) ?? new Map();
  const listed = new Set([...approvals, ...questions, ...workers, ...workerQuestions].map((card) => card.id));
  // A taken answer goes once Rust no longer lists its card (a worker's once its own list has been read again); one
  // refused stays, with Dismiss once nothing waits on it.
  useEffect(() => {
    for (const [owner, answers] of all)
      for (const [id, answer] of answers) if (!answer.error && !listed.has(id) && (owner === session || seen.has(owner))) forget(owner, id);
  }, [all, approvals, questions, workers, workerQuestions, session, seen]);
  const shows = (owner: string, id: string) => mine(owner).get(id)?.error !== undefined || !mine(owner).has(id);
  // Its own refused cards and its workers', those of a worker since gone included.
  const stale = [...all].flatMap(([owner, answers]) => [...answers.values()].filter((answer) => answer.error !== undefined && !listed.has(answer.request.id) && (owner === session || (answer.request as Approval).parent === session)).map((answer) => answer.request));
  // A plan its review holds, or its agent revises, has nothing to answer: what can be answered shows first [D395, D401].
  const shownApprovals: Approval[] = approvalPrioritySort([...approvals, ...workers, ...stale.filter((card): card is PendingApproval => !("items" in card))].filter((card) => shows((card as Approval).session ?? session, card.id)));
  const shownQuestions: Question[] = [...questions, ...workerQuestions, ...stale.filter((card): card is PendingQuestion => "items" in card)].filter((card) => shows((card as Question).session ?? session, card.id));
  const approval = useShown(shownApprovals);
  const question = useShown(shownQuestions);
  const answer = (owner: string, id: string) => all.get(owner)?.get(id);
  const owner = approval.card?.session ?? session;
  const approvalError = approval.card ? answer(owner, approval.card.id)?.error : undefined;
  const asker = question.card?.session ?? session;
  const questionError = question.card ? answer(asker, question.card.id)?.error : undefined;
  const approvalKey = approval.card ? `${owner}:${approval.card.id}` : "";
  const questionIds = shownQuestions.map((card) => card.id);
  const approvalKeys = shownApprovals.map((card) => `${card.session ?? session}:${card.id}`);
  // Give one card the available height. The other stays reachable on the rail.
  const [reviewing, setReviewing] = useState(false);
  const showQuestion = questionIds.some((each) => !hidden.has(each));
  const showApproval = approvalKeys.some((each) => !hidden.has(each));
  const questionHidden = questionIds.length > 0 && (!showQuestion || (showApproval && reviewing));
  const approvalHidden = approvalKeys.length > 0 && (!showApproval || (showQuestion && !reviewing));
  // The composer shows only with no card on screen: its message answers this session's own; a worker's answers by its own card.
  const open = ownCard(question.card, shownQuestions, (card) => listed.has(card.id));
  useEffect(() => {
    if (!open) return;
    const card = { question: open, show: () => (question.show(shownQuestions.indexOf(open)), setReviewing(false), hide(questionIds, false)) };
    openCards.set(session, card);
    return () => void (openCards.get(session) === card && openCards.delete(session));
  });
  const items = question.card?.items.length ?? 0;
  const itemAt = question.card ? Math.min(kept.get(keptKey(asker, question.card))?.page ?? 0, items - 1) : 0;
  const bars = [
    questionHidden ? <HiddenCard key="question" icon={QuestionMarkCircle} label={["Question", items > 1 ? `${itemAt + 1} of ${items}` : "", "Tap to answer"].filter(Boolean).join(" · ")} onPress={() => (setReviewing(false), hide(questionIds, false))} /> : null,
    approvalHidden ? <HiddenCard key="approval" icon={ICONS[approval.card!.action] ?? Key} label={["Approval needed", shownApprovals.length > 1 ? `${approval.at + 1} of ${shownApprovals.length}` : "", "Tap to review"].filter(Boolean).join(" · ")} onPress={() => (setReviewing(true), hide(approvalKeys, false))} /> : null,
  ].filter(Boolean);
  return {
    bars,
    asking: question.card !== undefined,
    question: question.card && !questionHidden ? (
      <View style={st.wrap} accessibilityLabel={WAITING_FOR_YOU}>
        <QuestionCard
          key={question.card.id}
          question={question.card}
          session={asker}
          error={questionError}
          onDismiss={questionError && !listed.has(question.card.id) ? () => forget(asker, question.card!.id) : undefined}
          onHide={() => hide(questionIds, true)}
        />
        {shownQuestions.length > 1 && (
          <View style={st.more}>
            <Text style={st.moreText} numberOfLines={1}>
              {shownQuestions.length - 1 - question.at > 0 ? moreWaiting(shownQuestions.length - 1 - question.at) : ""}
            </Text>
            <StepCounter noun="decision" at={question.at} count={shownQuestions.length} canBack={question.at > 0} canForward={question.at < shownQuestions.length - 1} onStep={(by) => question.show(question.at + by)} />
          </View>
        )}
      </View>
    ) : null,
    approval: approval.card && !approvalHidden ? (
      <ApprovalCard
        key={approvalKey}
        approval={approval.card}
        owner={owner}
        session={session}
        error={approvalError}
        onDismiss={approvalError && !listed.has(approval.card.id) ? () => forget(owner, approval.card!.id) : undefined}
        step={{ index: approval.at, total: shownApprovals.length, onStep: approval.show }}
        onHide={() => hide(approvalKeys, true)}
      />
    ) : null,
  };
}

/**
 * What the session's workers, theirs too, wait on the user for (at Ask, a question, a limit's hold), as the desktop's:
 * read from each with `peek` as its row changes, only the one that changed; a failed read, or a reconnect, reads again.
 * `seen`: the workers whose list as it is now is known (read, or not asking), so a taken answer of theirs can go.
 */
function useWorkerAsks(session: string): { approvals: Approval[]; questions: Question[]; seen: Set<string> } {
  // Each worker, and an asking one's last change, as one word: a working one's tick draws nothing here.
  const word = useSyncExternalStore(lists.subscribe, () => JSON.stringify(session ? askingWorkers(lists.get().rows, session) : []));
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const workers = useMemo(() => JSON.parse(word) as ReturnType<typeof askingWorkers>, [word]);
  const [found, setFound] = useState<ReadonlyMap<string, { at: number; approvals: Approval[]; questions: Question[] }>>(new Map());
  const asked = useRef(new Map<string, number>());
  // A failed read tries again shortly (a hushed reconnect keeps `ready`, and a waiting worker's row doesn't change).
  const [retry, setRetry] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!ready) return void asked.current.clear();
    // A worker no longer asking, or gone, drops what was read of it: a later ask isn't shown its answered cards.
    const asking = new Set(workers.filter(({ at }) => at).map(({ id }) => id));
    setFound((was) => ([...was.keys()].every((id) => asking.has(id)) ? was : new Map([...was].filter(([id]) => asking.has(id)))));
    for (const id of asked.current.keys()) if (!asking.has(id)) asked.current.delete(id);
    for (const worker of workers) {
      const { id, at } = worker;
      if (!at || asked.current.get(id) === at) continue;
      asked.current.set(id, at);
      // A worker whose read failed keeps the cards last read for it, and is read again.
      const failed = () => void (asked.current.get(id) === at && (asked.current.delete(id), clearTimeout(timer.current), (timer.current = setTimeout(() => setRetry((n) => n + 1), 2000))));
      void ask({ op: "peek", session: id })
        .then((reply) => {
          if (asked.current.get(id) !== at) return;
          if (!reply.ok) return failed();
          setFound((was) => new Map(was).set(id, { at, ...workerCards(worker, session, reply.session) }));
        })
        .catch(failed);
    }
  }, [workers, session, ready, retry]);
  return useMemo(
    () => ({
      approvals: workers.flatMap(({ id, at }) => (at ? (found.get(id)?.approvals ?? []) : [])),
      questions: workers.flatMap(({ id, at }) => (at ? (found.get(id)?.questions ?? []) : [])),
      seen: new Set(workers.filter(({ id, at }) => !at || found.get(id)?.at === at).map(({ id }) => id)),
    }),
    [workers, found],
  );
}

const FLAG = "It can't start with --.";
/** A card's Hide: it goes to a bar on the rail, its answers kept; not Skip, which answers. */
const HIDE = "Hide";

/** The card's icon by what it asks, as the desktop's describe gives it. */
const ICONS: Partial<Record<PendingApproval["action"], IconType>> = { command: Dock, edit: PencilSquare, network: Globe, land: Commit, plan: Sparkle, message: Sparkle, browser: Globe, computer: Cursor, simulator: Phone };

/** Where a card stands among those waiting: "1 of 3", with ‹ › to step between them. */
type Step = { index: number; total: number; onStep: (index: number) => void };

// The refusal typed on an approval, by its owner and id, kept outside the card: paging between cards keeps it.
const reasons = new Map<string, string>();

/** Typing a refusal replaces the approval actions with Send. */
function ApprovalCard({ approval, owner, session, error, onDismiss, step, onHide }: { approval: Approval; owner: string; session: string; error?: string; onDismiss?: () => void; step?: Step; onHide: () => void }) {
  const { width, fontScale } = useWindowDimensions();
  const stack = fontScale >= 1.35 || width < 340;
  const shown = describe(approval);
  const secureForm = parseSecureForm(approval) !== null;
  const reasonKey = `${owner}\n${approval.id}`;
  const [typed, setReason] = useState(() => reasons.get(reasonKey) ?? "");
  const setTyped = (next: string) => (reasons.set(reasonKey, next), setReason(next));
  const [local, setLocal] = useState<string | null>(null);
  const waits = approvalWaiting(approval);
  const reviewing = approval.revising ? undefined : approval.review;
  // A secure form's secret is typed on the computer: nothing to say instead here.
  const reason = secureForm ? "" : typed.trim();
  // Computer use lasts for the chat, a permission request or a simulator for the turn: all are signed, as a lasting yes is.
  const answer = (decision: ApprovalDecision, why?: string) => {
    setLocal(null);
    const lasting = decision === "allowSession" || decision === "allowProject" || (decision === "allow" && ["computer", "permission", "simulator"].includes(approval.action));
    void send(owner, { request: approval, decision, reason: why }, { lasting }).then(() => {
      // Answered: its words go; refused, they stay for the next try.
      if (answerOf(owner, approval.id)?.error === undefined) reasons.delete(reasonKey);
    });
  };
  const deny = () => {
    if (reason.startsWith("--")) return setLocal(FLAG);
    answer("deny", reason || undefined);
  };
  const icon = ICONS[approval.action] ?? Key;
  const activeError = local ?? error;
  const hasBody = Boolean(shown.body || secureForm);
  const project = useSyncExternalStore(lists.subscribe, () => Boolean(lists.get().rows.find((row) => row.id === session)?.project));
  const yes = lastingYes(approval, project);
  return (
    <View style={st.card} accessibilityLabel="Approval">
      <CardHeader
        icon={icon}
        kind={shown.kind}
        agent={approval.agent}
        trailing={
          <>
            {step && step.total > 1 ? <StepCounter noun="request" at={step.index} count={step.total} canBack={step.index > 0} canForward={step.index < step.total - 1} onStep={(by) => step.onStep(step.index + by)} /> : null}
            <CloseButton icon={ChevronDown} label={HIDE} onPress={onHide} />
          </>
        }
      />
      <CardBody
        title={
          <>
            <CodeSpans text={shown.title} />
            {reviewing ? (
              <>
                {" "}
                {/* The reviewer, as the desktop's chip: it opens that worker's page. */}
                <Text accessibilityRole="link" style={st.reviewer} onPress={() => sheet.set({ kind: "workers", id: approval.parent ?? session, worker: reviewing.by })}>
                  {reviewing.name}
                </Text>
                {reviewing.waits ? " · waiting for you" : ""}
              </>
            ) : null}
          </>
        }
        detail={shown.detail}
      >
        {hasBody ? (
          <View style={st.body}>
            {shown.body || null}
            {secureForm ? (
              <Text style={st.description}>Enter this secret privately in Brigadier on your computer so it stays sealed in Keychain, or decline below.</Text>
            ) : null}
          </View>
        ) : null}
        {waits ? null : (
          <View style={[st.actions, !reason && st.reverse]}>
            {secureForm ? null : <CardInput label={APPROVAL_WORDS.insteadLabel} placeholder={APPROVAL_WORDS.instead} value={typed} onChange={setTyped} />}
            {reason ? (
              <DialogButton title={approval.action === "message" ? APPROVAL_WORDS.sendInstead : APPROVAL_WORDS.send} variant="default" size="card" onPress={deny} />
            ) : secureForm ? (
              <DialogButton title={shown.deny ?? APPROVAL_WORDS.deny} variant="secondary" size="card" onPress={deny} />
            ) : (
              <View style={st.buttonStack}>
                {yes ? (
                  <View style={st.grant}>
                    <DialogButton title={yes.label} variant="secondary" size="card" onPress={() => answer(yes.decision)} />
                    <Text style={st.grantTip}>{yes.tip}</Text>
                  </View>
                ) : null}
                <View style={[st.row, stack && st.stackReverse]}>
                  {!shown.noDeny ? (
                    <View style={!stack && st.grow}>
                      <DialogButton title={shown.deny ?? APPROVAL_WORDS.deny} variant="secondary" size="card" onPress={deny} />
                    </View>
                  ) : null}
                  <View style={!stack && st.grow}>
                    <DialogButton title={shown.allow ?? APPROVAL_WORDS.allowOnce} variant="default" size="card" onPress={() => answer("allow")} />
                  </View>
                </View>
              </View>
            )}
          </View>
        )}
      </CardBody>
      <Problem error={activeError} onDismiss={onDismiss} style={st.problem} />
    </View>
  );
}

/** How long a picked answer shows its checkmark before advancing, as the desktop's. */
const COMMIT_MS = 300;

/** Each question keeps its own words, marks and pick, so paging back and forth loses none of them. */
function QuestionCard({ question, session, error, onDismiss, onHide }: { question: PendingQuestion; session: string; error?: string; onDismiss?: () => void; onHide: () => void }) {
  const { width, fontScale } = useWindowDimensions();
  const stack = fontScale >= 1.3 || width < 340;
  const key = keptKey(session, question);
  const [state, setState] = useState<Kept>(() => kept.get(key) ?? FRESH);
  const [chosen, setChosen] = useState<number | null>(null);
  const [picked, setOther] = useState<string | null>(null);
  // A pick's mark, before it answers: while it waits, nothing else answers or moves the card.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<(given: string) => void>(() => {});
  useEffect(() => () => void (timer.current && (clearTimeout(timer.current), picks.delete(key))), []);
  const { items } = question;
  const at = Math.min(state.page, items.length - 1);
  const files = useCardFiles(session, tilesKey(key, at), question.held);
  const keep = (next: Kept) => {
    kept.set(key, next);
    setState(next);
  };
  const item = items[at];
  if (!item) return null;
  const other = picked ?? item.field ?? null;
  const given = state.answers[at];
  const marks = shownMarks(item, given, state.marked[at]);
  const typed = plainText(state.drafts[at] ?? shownParts(item, given, state.marked[at]));
  const lit = typed.trim() || files.filled ? -1 : pickedOf(item, given);
  const go = (answers: (Given | undefined)[]) => {
    if (timer.current) return;
    keep({ ...state, answers });
    void sendAnswers(session, question, answers);
  };
  // The answers given so far as they stand now: one changed after paging back goes changed.
  const givenAt = (i: number) => (state.answers[i] === undefined ? undefined : current(session, question, state, i));
  const answer = (given: Given, picked = false) => {
    if (timer.current && !picked) return;
    // A pick, words alone or a skip goes without the field's files, as the desktop's.
    if (given === null || typeof given === "string") forMac().files.sent(tilesKey(key, at));
    // On to the first one still open, or the round goes.
    const round = answerRound(state, items.length, at, given, givenAt);
    setOther(null);
    if (round.open >= 0) return keep(round.kept);
    go(round.answers);
  };
  const answered = state.answers.filter((each) => each !== undefined).length;
  // Back to any question answered so far, or on to the first one still open.
  const reachable = (to: number) => to >= 0 && to < items.length && to <= answered;
  const page = (to: number) => {
    if (timer.current || !reachable(to)) return;
    setOther(null);
    keep({ ...state, page: to });
  };
  const pick = (n: number) => {
    if (timer.current) return;
    haptic.select();
    if (item.multiSelect) return keep({ ...state, marked: put(state.marked, at, marks.includes(n) ? marks.filter((m) => m !== n) : [...marks, n].sort((a, b) => a - b)) });
    if (item.options[n]!.field) return setOther(item.options[n]!.field!);
    setChosen(n);
    const label = item.options[n]!.label;
    picks.set(key, label);
    timer.current = setTimeout(() => {
      timer.current = null;
      setChosen(null);
      if (picks.delete(key)) latest.current(label);
    }, COMMIT_MS);
  };
  // The timer answers with the card as it is then, not as it was when picked.
  latest.current = (given) => answer(given, true);
  const now = current(session, question, state, at);
  const ready = now !== null;
  const last = items.every((_, i) => i === at || state.answers[i] !== undefined);
  const pickable = item.options.length > 0;
  const hasField = !question.held || Boolean(other || typed);
  const trailing = (
    <>
      {items.length > 1 ? <StepCounter noun="question" at={at} count={items.length} canBack={reachable(at - 1)} canForward={reachable(at + 1)} onStep={(by) => page(at + by)} /> : null}
      <CloseButton icon={ChevronDown} label={HIDE} onPress={onHide} />
      {!question.held ? <CloseButton label={items.length > 1 ? "Skip all" : QUESTION_WORDS.skip} onPress={() => go(items.map((_, i) => givenAt(i) ?? null))} /> : null}
    </>
  );
  return (
    <View style={st.card} accessibilityLabel="Question">
      <CardHeader icon={QuestionMarkCircle} kind={question.title ? <CodeSpans text={question.title} /> : "Question"} trailing={trailing} />
      <CardBody key={at} title={<CodeSpans text={item.text} />} hint={item.multiSelect ? "Select one or more" : undefined}>
        {pickable ? (
          <View style={st.options}>
            {item.options.map((option, n) => {
              const look = optionLook(item, n);
              const marked = chosen !== null ? n === chosen : item.multiSelect ? marks.includes(n) : n === lit;
              return (
                <View key={`${n}:${option.label}`} style={[st.optionRow, stack && st.stack]}>
                  <Pressable
                    onPress={() => pick(n)}
                    accessibilityRole={item.multiSelect ? "checkbox" : "radio"}
                    accessibilityLabel={option.label.replaceAll("`", "")}
                    accessibilityState={{ checked: marked }}
                    style={({ pressed }) => [st.option, !stack && st.grow, marked && st.optionPicked, pressed && !marked && { backgroundColor: color.fillHover }]}
                  >
                    <Marker chosen={marked} multi={item.multiSelect}>{n + 1}</Marker>
                    <View style={st.optionBody}>
                      <View style={st.labelRow}>
                        <Text style={st.label}><CodeSpans text={look.label} /></Text>
                        {look.recommended ? <View style={st.badge}><Text style={st.badgeText}>Recommended</Text></View> : null}
                      </View>
                      {option.description ? <Text style={st.description}><CodeSpans text={option.description} /></Text> : null}
                    </View>
                  </Pressable>
                  <Shot shot={option.shot} label={[option.letter, option.name].filter(Boolean).join(" · ") || option.label} />
                </View>
              );
            })}
          </View>
        ) : null}
        {hasField || item.multiSelect ? (
          <View style={[st.footer, (stack || !hasField) && st.stack]}>
            {hasField ? (
              <View style={[st.field, !stack && st.grow]}>
                {files.tiles}
                <View style={st.row}>
                  {files.add}
                  <CardInput
                    key={picked}
                    marker={pickable}
                    label={QUESTION_WORDS.answer}
                    placeholder={other ?? (pickable ? QUESTION_WORDS.answer : QUESTION_WORDS.typeHere)}
                    value={typed}
                    onChange={(t) => keep({ ...state, drafts: put(state.drafts, at, t ? [t] : []) })}
                    autoFocus={picked !== null}
                    style={st.grow}
                  />
                </View>
              </View>
            ) : null}
            <DialogButton
              title={!ready && !question.held ? QUESTION_WORDS.skip : last ? QUESTION_WORDS.submit : QUESTION_WORDS.next}
              variant={ready ? "default" : "secondary"}
              size="card"
              disabled={files.waits !== undefined || (question.held && !ready)}
              onPress={() => (!question.held || ready) && answer(now)}
            />
          </View>
        ) : null}
      </CardBody>
      <Problem error={error} onDismiss={onDismiss} style={st.problem} />
    </View>
  );
}

/**
 * A mockup answer's picture, beside its row: Rust gives it as the desktop's `/attachment/<owner>/<id>` address, read here
 * through the phone's attachment reader. Any other address draws nothing, as before.
 */
function Shot({ shot, label }: { shot?: string | null; label: string }) {
  const [, owner, id] = /^\/attachment\/([^/?#]+)\/([^/?#]+)/.exec(shot ?? "") ?? [];
  if (!owner || !id) return null;
  return <ThreadImage owner={decodeURIComponent(owner)} attachment={decodeURIComponent(id)} label={label} style={st.shot} />;
}

const st = StyleSheet.create({
  wrap: { flexShrink: 1 },
  card: { flexDirection: "column", flexShrink: 1 },
  reverse: { flexDirection: "column-reverse" },
  // Outside the scroll, so a long card never hides why its answer didn't go.
  problem: { flexShrink: 0, marginHorizontal: space(4), marginBottom: space(3) },
  body: { paddingHorizontal: space(4), paddingBottom: space(3), gap: space(2.5) },
  actions: { flexShrink: 0, gap: space(2.5), paddingHorizontal: space(4), paddingTop: space(3), paddingBottom: space(3.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  buttonStack: { gap: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(2) },
  stackReverse: { flexDirection: "column-reverse", alignItems: "stretch" },
  grow: { flex: 1, minWidth: 0 },
  options: { gap: space(2), paddingHorizontal: space(4), paddingBottom: space(3) },
  optionRow: { flexDirection: "row", alignItems: "center", gap: space(2) },
  option: { flexDirection: "row", alignItems: "flex-start", gap: space(2.5), minHeight: touch, borderRadius: 14, borderWidth: 1, borderColor: color.border, backgroundColor: color.fillSubtle, paddingHorizontal: space(3), paddingVertical: space(2.5) },
  optionPicked: { borderColor: color.link, backgroundColor: color.pickedRow },
  optionBody: { flex: 1, minWidth: 0, gap: space(1) },
  labelRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1.5) },
  label: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium, color: color.chatTitle, flexShrink: 1 },
  description: { fontSize: 14, lineHeight: 20, color: color.foreground },
  badge: { maxWidth: "100%", alignSelf: "flex-start", borderRadius: radius.capsule, backgroundColor: color.pickedRow, borderWidth: StyleSheet.hairlineWidth, borderColor: color.picked, paddingHorizontal: space(2), paddingVertical: 2 },
  badgeText: { fontSize: 11, lineHeight: 16, fontWeight: fontWeight.semibold, color: color.link },
  shot: { width: space(24), height: space(16), borderRadius: 10, borderWidth: 1, borderColor: color.border, backgroundColor: color.muted },
  footer: { flexShrink: 0, flexDirection: "row", alignItems: "flex-end", gap: space(2), paddingHorizontal: space(4), paddingTop: space(2.5), paddingBottom: space(3.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  stack: { flexDirection: "column", alignItems: "stretch" },
  more: { flexShrink: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  moreText: { fontSize: 13, color: color.mutedForeground, flex: 1 },
  reviewer: { color: color.link, fontWeight: fontWeight.medium },
  grant: { gap: space(1) },
  grantTip: { fontSize: 12, lineHeight: 16, color: color.mutedForeground },
  field: { gap: space(2) },
});
