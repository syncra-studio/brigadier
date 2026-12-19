// The cards waiting on the user, after the desktop's composer approval.tsx, question.tsx and decision-parts.tsx, answered from
// here: one-time answers straight through, lasting ones signed with no prompt.
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { APPROVAL_WORDS, type ApprovalDecision, type Given, grantTip, moreWaiting, optionLook, type PendingApproval, type PendingQuestion, parseSecureForm, QUESTION_WORDS, WAITING_FOR_YOU } from "../../../app/shared/cards";
import { answered as answerRound, answerOf, approvalPrioritySort, approvalWaiting, pickedOf, put, shownMarks, shownParts, useShown } from "../../../app/shared/cards-state";
import { plainText } from "../../../app/shared/draft";
import { ChevronDown, Commit, Cursor, Dock, Globe, Key, Paperclip, PencilSquare, Phone, QuestionMarkCircle, Sparkle } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { answering, forget, send } from "../cards/answers";
import { cardFiles, filesOf, pickInto, removeFile, tilesKey } from "../cards/files";
import { current, FRESH, type Kept, kept, keptKey, openCards, picks, sendAnswers } from "../cards/kept";
import { Tile } from "../compose/parts";
import { haptic } from "../haptics";
import { ask } from "../link";
import { lists } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, fontWeight, radius, space, touch } from "../theme";
import { CardBody, CardHeader, CardInput, CloseButton, HiddenCard, Marker, Problem, StepCounter } from "./CardParts";
import { ThreadImage } from "./Image";
import { CodeSpans, describe } from "./rows/asks";
import { type IconType } from "./rows/parts";

export { CardSurface } from "./CardParts";

/** A worker's approval on its parent's card: the worker answers it. */
type Approval = PendingApproval & { session?: string; parent?: string };

/**
 * Show one waiting question or approval in the composer's place, including the workers' approvals.
 * Collapsed cards have a one-line bar each. Switching cards keeps the answers so far.
 */
export function useWaiting(id: string, approvals: readonly PendingApproval[] = [], questions: readonly PendingQuestion[] = []): { question: ReactNode; approval: ReactNode; bars: ReactNode[]; asking: boolean } {
  const session = id;
  // Hiding a card applies only to the requests already waiting.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const hide = (cards: string[], on: boolean) => setHidden((was) => (on ? new Set([...was, ...cards]) : new Set([...was].filter((each) => !cards.includes(each)))));
  const all = useSyncExternalStore(answering.subscribe, answering.get);
  const { workers, seen } = useWorkerApprovals(session);
  const mine = (owner: string) => all.get(owner) ?? new Map();
  const listed = new Set([...approvals, ...questions, ...workers].map((card) => card.id));
  // A taken answer goes once Rust no longer lists its card (a worker's once its own list has been read again); one
  // refused stays, with Dismiss once nothing waits on it.
  useEffect(() => {
    for (const [owner, answers] of all)
      for (const [id, answer] of answers) if (!answer.error && !listed.has(id) && (owner === session || seen.has(owner))) forget(owner, id);
  }, [all, approvals, questions, workers, session, seen]);
  const shows = (owner: string, id: string) => mine(owner).get(id)?.error !== undefined || !mine(owner).has(id);
  // Its own refused cards and its workers', those of a worker since gone included.
  const stale = [...all].flatMap(([owner, answers]) => [...answers.values()].filter((answer) => answer.error !== undefined && !listed.has(answer.request.id) && (owner === session || (answer.request as Approval).parent === session)).map((answer) => answer.request));
  // A plan its review holds, or its agent revises, has nothing to answer: what can be answered shows first [D395, D401].
  const shownApprovals: Approval[] = approvalPrioritySort([...approvals, ...workers, ...stale.filter((card): card is PendingApproval => !("items" in card))].filter((card) => shows((card as Approval).session ?? session, card.id)));
  const shownQuestions = [...questions, ...stale.filter((card): card is PendingQuestion => "items" in card)].filter((card) => shows(session, card.id));
  const approval = useShown(shownApprovals);
  const question = useShown(shownQuestions);
  const answer = (owner: string, id: string) => all.get(owner)?.get(id);
  const owner = approval.card?.session ?? session;
  const approvalError = approval.card ? answer(owner, approval.card.id)?.error : undefined;
  const questionError = question.card ? answer(session, question.card.id)?.error : undefined;
  const approvalKey = approval.card ? `${owner}:${approval.card.id}` : "";
  const questionIds = shownQuestions.map((card) => card.id);
  const approvalKeys = shownApprovals.map((card) => `${card.session ?? session}:${card.id}`);
  // Give one card the available height. The other stays reachable on the rail.
  const [reviewing, setReviewing] = useState(false);
  const showQuestion = questionIds.some((each) => !hidden.has(each));
  const showApproval = approvalKeys.some((each) => !hidden.has(each));
  const questionHidden = questionIds.length > 0 && (!showQuestion || (showApproval && reviewing));
  const approvalHidden = approvalKeys.length > 0 && (!showApproval || (showQuestion && !reviewing));
  // Build's message goes in the card shown, else in the first that can take words.
  const open = [question.card, ...shownQuestions].find((card) => card && !card.held && listed.has(card.id));
  useEffect(() => {
    if (!open) return;
    const card = { question: open, show: () => (question.show(shownQuestions.indexOf(open)), setReviewing(false), hide(questionIds, false)) };
    openCards.set(session, card);
    return () => void (openCards.get(session) === card && openCards.delete(session));
  });
  const items = question.card?.items.length ?? 0;
  const itemAt = question.card ? Math.min(kept.get(keptKey(session, question.card))?.page ?? 0, items - 1) : 0;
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
          session={session}
          error={questionError}
          onDismiss={questionError && !listed.has(question.card.id) ? () => forget(session, question.card!.id) : undefined}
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
 * The approvals the session's workers wait on the user for, read from each with `peek` as its row changes. `seen`: the
 * workers whose list as it is now is known (read, or not asking), so a taken answer of theirs can go.
 */
function useWorkerApprovals(session: string): { workers: Approval[]; seen: Set<string> } {
  const rows = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  const workers = session ? rows.filter((row) => row.worker?.parent === session) : [];
  const asking = workers.filter((row) => row.worker!.kind === "needsYou");
  const key = asking.map((row) => `${row.id}:${row.updated}`).join(" ");
  const [found, setFound] = useState<{ key: string; approvals: Approval[]; read: Set<string> }>({ key: "", approvals: [], read: new Set() });
  useEffect(() => {
    let live = true;
    if (!asking.length) return setFound({ key, approvals: [], read: new Set() });
    Promise.all(
      asking.map((row) =>
        ask({ op: "peek", session: row.id })
          .then((reply) => (reply.ok ? { id: row.id, approvals: (reply.session.approvals ?? []).map((each: PendingApproval): Approval => ({ ...each, agent: row.title, session: row.id, parent: session })) } : null))
          .catch(() => null),
      ),
    ).then((each) => {
      if (!live) return;
      const read = each.filter((one) => one !== null);
      // A worker whose read failed keeps the cards last read for it, until its row changes and it is read again.
      setFound((was) => ({
        key,
        approvals: [...read.flatMap((one) => one.approvals), ...was.approvals.filter((card) => asking.some((row) => row.id === card.session) && !read.some((one) => one.id === card.session))],
        read: new Set(read.map((one) => one.id)),
      }));
    });
    return () => {
      live = false;
    };
  }, [key]);
  const current = found.key === key;
  const seen = new Set(workers.filter((row) => (row.worker!.kind === "needsYou" ? current && found.read.has(row.id) : true)).map((row) => row.id));
  return { workers: found.approvals, seen };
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
  // Computer use lasts for the chat, a permission request or a simulator for the turn: all are signed, as a session grant is.
  const answer = (decision: ApprovalDecision, why?: string) => {
    setLocal(null);
    const lasting = decision === "allowSession" || (decision === "allow" && ["computer", "permission", "simulator"].includes(approval.action));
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
  const grant = approval.grant ? grantTip(approval.grant) : null;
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
                {grant ? (
                  <View style={st.grant}>
                    <DialogButton title={APPROVAL_WORDS.allowSession} variant="secondary" size="card" onPress={() => answer("allowSession")} />
                    <Text style={st.grantTip}>{grant}</Text>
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

/** Each question keeps its own words, marks, pick and files, so paging back and forth loses none of them. */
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
  const filesKey = tilesKey(key, at);
  const files = useSyncExternalStore(cardFiles.subscribe, () => filesOf(filesKey));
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
  const lit = typed.trim() ? -1 : pickedOf(item, given);
  const go = (answers: (Given | undefined)[]) => {
    if (timer.current) return;
    keep({ ...state, answers });
    void sendAnswers(session, question, answers);
  };
  const answer = (given: Given, picked = false) => {
    if (timer.current && !picked) return;
    // On to the first one still open, or the round goes.
    const round = answerRound(state, items.length, at, given, (i) => state.answers[i]);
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
  const now = current(key, item, state, at, question.held);
  const ready = now !== null;
  const last = items.every((_, i) => i === at || state.answers[i] !== undefined);
  const pickable = item.options.length > 0;
  const hasField = !question.held || Boolean(other || typed || files.length);
  const trailing = (
    <>
      {items.length > 1 ? <StepCounter noun="question" at={at} count={items.length} canBack={reachable(at - 1)} canForward={reachable(at + 1)} onStep={(by) => page(at + by)} /> : null}
      <CloseButton icon={ChevronDown} label={HIDE} onPress={onHide} />
      {!question.held ? <CloseButton label={QUESTION_WORDS.skip} onPress={() => go(items.map((_, i) => state.answers[i] ?? null))} /> : null}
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
        {files.length > 0 ? (
          <View style={st.tiles}>
            {files.map((file) => <Tile key={file.id} owner={session} file={file} onOpen={() => {}} onRemove={() => removeFile(session, filesKey, file.id)} />)}
          </View>
        ) : null}
        {hasField || item.multiSelect ? (
          <View style={[st.footer, (stack || !hasField) && st.stack]}>
            {hasField ? (
              <View style={[st.row, !stack && st.grow]}>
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
                <CloseButton icon={Paperclip} label="Attach files" onPress={() => void pickInto(session, filesKey)} />
              </View>
            ) : null}
            <DialogButton
              title={!ready && !question.held ? QUESTION_WORDS.skip : last ? QUESTION_WORDS.submit : QUESTION_WORDS.next}
              variant={ready ? "default" : "secondary"}
              size="card"
              disabled={question.held && !ready}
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
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: space(2), paddingHorizontal: space(4), paddingBottom: space(2) },
});
