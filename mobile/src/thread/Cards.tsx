// The cards waiting on the user, after the desktop's composer approval.tsx, question.tsx and decision-parts.tsx, answered from
// here: one-time answers straight through, lasting ones signed with no prompt.
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { APPROVAL_WORDS, type Given, moreWaiting, optionLook, type PendingApproval, type PendingQuestion, QUESTION_WORDS, WAITING_FOR_YOU } from "../../../app/shared/cards";
import { ChevronDown, Commit, Cursor, Dock, Globe, Key, PencilSquare, Phone, QuestionMarkCircle, Sparkle } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { answering, begin, forget, send, settle } from "../cards/answers";
import { haptic } from "../haptics";
import { ask } from "../link";
import { lists } from "../mac/mac";
import { color, fontWeight, radius, space, touch } from "../theme";
import { CardHeader, CardInput, CloseButton, HiddenCard, Marker, Problem, StepCounter } from "./CardParts";
import { ThreadImage } from "./Image";
import { CodeSpans, describe } from "./rows/asks";
import { type IconType } from "./rows/parts";

export { CardSurface } from "./CardParts";

/** A worker's approval on its parent's card: the worker answers it. */
type Approval = PendingApproval & { session?: string; parent?: string };

/**
 * What session `id` waits on the user for, each one at a time as the desktop's composer shows them [D104]: the
 * questions on its rail, ‹ 1 of 2 › between them; the approvals (its workers' too) in the composer card's place.
 * `bars`: the ones the user hid, each a one-line bar for the rail that shows it again; `asking`, whether a question waits.
 */
export function useWaiting(id: string, approvals: readonly PendingApproval[] = [], questions: readonly PendingQuestion[] = []): { question: ReactNode; approval: ReactNode; bars: ReactNode[]; asking: boolean } {
  const session = id;
  // The cards waiting when the user hid them, by id: any other coming shows its kind open, so a new ask is never missed.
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
  const stale = [...all].flatMap(([owner, answers]) => [...answers.values()].filter((answer) => answer.error !== undefined && !listed.has(answer.card.id) && (owner === session || (answer.card as Approval).parent === session)).map((answer) => answer.card));
  const shownApprovals: Approval[] = [...approvals, ...workers, ...stale.filter((card): card is PendingApproval => !("items" in card))]
    .filter((card) => shows((card as Approval).session ?? session, card.id))
    // A plan its review holds, or its agent revises, has nothing to answer: what can be answered shows first [D395, D401].
    .sort((a, b) => Number(Boolean(a.review || a.revising)) - Number(Boolean(b.review || b.revising)));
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
  const questionHidden = questionIds.length > 0 && questionIds.every((each) => hidden.has(each));
  const approvalHidden = approvalKeys.length > 0 && approvalKeys.every((each) => hidden.has(each));
  const items = question.card?.items.length ?? 0;
  const itemAt = question.card ? Math.min(kept.get(`${session}\n${question.card.id}`)?.at ?? 0, items - 1) : 0;
  const bars = [
    questionHidden ? <HiddenCard key="question" icon={QuestionMarkCircle} label={["Question", items > 1 ? `${itemAt + 1} of ${items}` : "", "Tap to answer"].filter(Boolean).join(" · ")} onPress={() => hide(questionIds, false)} /> : null,
    approvalHidden ? <HiddenCard key="approval" icon={ICONS[approval.card!.action] ?? Key} label={["Approval needed", shownApprovals.length > 1 ? `${approval.at + 1} of ${shownApprovals.length}` : "", "Tap to review"].filter(Boolean).join(" · ")} onPress={() => hide(approvalKeys, false)} /> : null,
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
        error={approvalError}
        onDismiss={approvalError && !listed.has(approval.card.id) ? () => forget(owner, approval.card!.id) : undefined}
        step={{ index: approval.at, total: shownApprovals.length, onStep: approval.show }}
        onHide={() => hide(approvalKeys, true)}
      />
    ) : null,
  };
}

/** The card shown, by id, so another coming or going doesn't change it; where it was, for the one after it when it goes. */
function useShown<T extends { id: string }>(cards: readonly T[]) {
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const found = cards.findIndex((each) => each.id === shown.id);
  const at = Math.max(found >= 0 ? found : Math.min(shown.index, cards.length - 1), 0);
  return { card: cards[at] as T | undefined, at, show: (index: number) => setShown({ id: cards[index]?.id ?? null, index }) };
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

/**
 * An approval, as the desktop's ApprovalCard: pinned header, scrollable body, and pinned action bar with a refusal
 * input that morphs the actions into Send when typed.
 */
function ApprovalCard({ approval, owner, error, onDismiss, step, onHide }: { approval: Approval; owner: string; error?: string; onDismiss?: () => void; step?: Step; onHide: () => void }) {
  const { width, fontScale } = useWindowDimensions();
  const stack = fontScale >= 1.35 || width < 340;
  const shown = describe(approval);
  const secureForm = approval.id.startsWith("browser-secret-");
  const reasonKey = `${owner}\n${approval.id}`;
  const [typed, setReason] = useState(() => reasons.get(reasonKey) ?? "");
  const setTyped = (next: string) => (reasons.set(reasonKey, next), setReason(next));
  const [local, setLocal] = useState<string | null>(null);
  const waits = Boolean(approval.review || approval.revising);
  const reason = typed.trim();
  const base = ["answer", owner, approval.id];
  const once = (args: string[]) => {
    setLocal(null);
    void send(owner, approval, [...base, ...args]).then(() => {
      // Answered: its words go; refused, they stay for the next try.
      if (answering.get().get(owner)?.get(approval.id)?.error === undefined) reasons.delete(reasonKey);
    });
  };
  const deny = () => {
    if (reason.startsWith("--")) return setLocal(FLAG);
    once(reason ? ["deny", "--reason", reason] : ["deny"]);
  };
  // Computer use lasts for the chat, a permission request or a simulator for the turn: all are signed, as a session grant is.
  const lastingAllow = ["computer", "permission", "simulator"].includes(approval.action);
  const sign = (args: string[]) => {
    setLocal(null);
    // Pending at once, as a one-time answer is: a second tap meanwhile isn't a second answer.
    begin(owner, approval);
    void signed(args).then((reply) => settle(owner, approval, reply));
  };
  const allow = () => (lastingAllow ? sign([...base, "allow"]) : once(["allow"]));
  const icon = ICONS[approval.action] ?? Key;
  const activeError = local ?? error;
  const hasBody = Boolean(shown.body || secureForm || activeError);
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
        title={
          <>
            <CodeSpans text={shown.title} />
            {approval.review?.waits && !approval.revising ? " · waiting for you" : ""}
          </>
        }
        detail={shown.detail}
      />
      {hasBody ? (
        <ScrollView style={st.scroll} contentContainerStyle={st.body} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
          {shown.body || null}
          {secureForm ? (
            <Text style={st.description}>Enter this secret privately in Brigadier on your computer so it stays sealed in Keychain, or decline below.</Text>
          ) : null}
          <Problem error={activeError} onDismiss={onDismiss} />
        </ScrollView>
      ) : null}
      {waits ? null : (
        <View style={st.actions}>
          <CardInput label={APPROVAL_WORDS.insteadLabel} placeholder={APPROVAL_WORDS.instead} value={typed} onChange={setTyped} />
          {reason ? (
            <DialogButton title={approval.action === "message" ? APPROVAL_WORDS.sendInstead : APPROVAL_WORDS.send} variant="default" size="card" onPress={deny} />
          ) : secureForm ? (
            <DialogButton title={shown.deny ?? APPROVAL_WORDS.deny} variant="secondary" size="card" onPress={deny} />
          ) : (
            <View style={st.buttonStack}>
              {approval.grant ? (
                <DialogButton title={APPROVAL_WORDS.allowSession} variant="secondary" size="card" onPress={() => sign([...base, "allowSession"])} />
              ) : null}
              <View style={[st.row, stack && st.stackReverse]}>
                {!shown.noDeny ? (
                  <View style={!stack && st.grow}>
                    <DialogButton title={shown.deny ?? APPROVAL_WORDS.deny} variant="secondary" size="card" onPress={deny} />
                  </View>
                ) : null}
                <View style={!stack && st.grow}>
                  <DialogButton title={shown.allow ?? APPROVAL_WORDS.allowOnce} variant="default" size="card" onPress={allow} />
                </View>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

// Where the user is on a question card, kept outside it so leaving the thread and coming back finds it as it was:
// an answer per question (undefined still open, null skipped).
type Kept = { at: number; answers: (Given | undefined)[]; marked: number[]; typed: string };
const kept = new Map<string, Kept>();
const FRESH: Kept = { at: 0, answers: [], marked: [], typed: "" };
/** How long a picked answer shows its checkmark before advancing, as the desktop's. */
const COMMIT_MS = 300;

/**
 * A question card, as the desktop's: pinned header with round stepper and dismiss, scrollable option cards, and a
 * pinned footer input with Skip / Next / Submit.
 */
function QuestionCard({ question, session, error, onDismiss, onHide }: { question: PendingQuestion; session: string; error?: string; onDismiss?: () => void; onHide: () => void }) {
  const { width, fontScale } = useWindowDimensions();
  const stackFooter = fontScale >= 1.3 || width < 340;
  const key = `${session}\n${question.id}`;
  const [state, setState] = useState<Kept>(() => kept.get(key) ?? FRESH);
  const [chosen, setChosen] = useState<number | null>(null);
  const [picked, setOther] = useState<string | null>(null);
  // A pick's mark, before it answers: while it waits, nothing else answers or moves the card.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<(given: string) => void>(() => {});
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const keep = (next: Kept) => {
    kept.set(key, next);
    setState(next);
  };
  const { items } = question;
  const at = Math.min(state.at, items.length - 1);
  const item = items[at];
  if (!item) return null;
  const other = picked ?? item.field ?? null;
  const go = (answers: (Given | undefined)[]) => {
    if (timer.current) return;
    // Kept until the Mac takes it: a refused round comes back as it was sent.
    keep({ ...state, answers });
    void send(session, question, ["answer", session, question.id, "--answers", JSON.stringify(answers.map((each) => each ?? null))]).then(() => {
      if (answering.get().get(session)?.get(question.id)?.error === undefined) kept.delete(key);
    });
  };
  const answer = (given: Given, picked = false) => {
    if (timer.current && !picked) return;
    const answers = items.map((_, i) => (i === at ? given : state.answers[i]));
    // On to the first one still open, or the round goes.
    const open = answers.findIndex((each) => each === undefined);
    if (open >= 0) return keep({ at: open, answers, ...restored(items[open]!, null) });
    go(answers);
  };
  const answered = state.answers.filter((each) => each !== undefined).length;
  // Back to any question answered so far, or on to the first one still open.
  const reachable = (to: number) => to >= 0 && to < items.length && to <= answered;
  const page = (to: number) => !timer.current && reachable(to) && keep({ ...state, at: to, ...restored(items[to]!, state.answers[to] ?? null) });
  const pick = (n: number) => {
    if (timer.current) return;
    haptic.select();
    if (item.multiSelect) return keep({ ...state, marked: state.marked.includes(n) ? state.marked.filter((m) => m !== n) : [...state.marked, n].sort((a, b) => a - b) });
    if (item.options[n]!.field) return setOther(item.options[n]!.field!);
    setChosen(n);
    const label = item.options[n]!.label;
    timer.current = setTimeout(() => {
      timer.current = null;
      setChosen(null);
      latest.current(label);
    }, COMMIT_MS);
  };
  // The timer answers with the card as it is then, not as it was when picked.
  latest.current = (given) => answer(given, true);
  const typed = state.typed.trim();
  const ready = typed !== "" || state.marked.length > 0;
  const last = items.every((_, i) => i === at || state.answers[i] !== undefined);
  const pickable = item.options.length > 0;
  const hasField = !question.held || Boolean(other);
  const trailing = (
    <>
      {items.length > 1 ? <StepCounter noun="question" at={at} count={items.length} canBack={reachable(at - 1)} canForward={reachable(at + 1)} onStep={(by) => page(at + by)} /> : null}
      <CloseButton icon={ChevronDown} label={HIDE} onPress={onHide} />
      {!question.held ? <CloseButton label={QUESTION_WORDS.skip} onPress={() => go(items.map((_, i) => state.answers[i] ?? null))} /> : null}
    </>
  );
  return (
    <View style={st.card} accessibilityLabel="Question">
      <View style={st.live} accessibilityLiveRegion="polite">
        <CardHeader
          icon={QuestionMarkCircle}
          kind={question.title ? <CodeSpans text={question.title} /> : "Question"}
          trailing={trailing}
          title={<CodeSpans text={item.text} />}
          hint={item.multiSelect ? "Select one or more" : undefined}
        />
      </View>
      {pickable || error ? (
        <ScrollView style={st.scroll} contentContainerStyle={st.options} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
          {item.options.map((option, n) => {
            const look = optionLook(item, n);
            const marked = n === chosen || (item.multiSelect && state.marked.includes(n));
            const longLabel = look.label.length > 24 || look.label.includes("\n");
            return (
              <View key={`${n}:${option.label}`} style={st.optionRow}>
                <Pressable
                  onPress={() => pick(n)}
                  accessibilityRole={item.multiSelect ? "checkbox" : "radio"}
                  accessibilityLabel={option.label.replaceAll("`", "")}
                  accessibilityState={{ checked: marked }}
                  style={({ pressed }) => [st.option, marked && st.optionPicked, pressed && !marked && { backgroundColor: color.fillHover }]}
                >
                  <Marker chosen={marked} multi={item.multiSelect}>{n + 1}</Marker>
                  <View style={st.optionBody}>
                    {look.recommended && longLabel ? (
                      <>
                        <View style={st.badge}><Text style={st.badgeText}>Recommended</Text></View>
                        <Text style={st.label}><CodeSpans text={look.label} /></Text>
                      </>
                    ) : (
                      <View style={st.labelRow}>
                        <Text style={st.label}><CodeSpans text={look.label} /></Text>
                        {look.recommended ? <View style={st.badge}><Text style={st.badgeText}>Recommended</Text></View> : null}
                      </View>
                    )}
                    {option.description ? <Text style={st.description}><CodeSpans text={option.description} /></Text> : null}
                  </View>
                </Pressable>
                <Shot shot={option.shot} label={[option.letter, option.name].filter(Boolean).join(" · ") || option.label} />
              </View>
            );
          })}
          <Problem error={error} onDismiss={onDismiss} />
        </ScrollView>
      ) : null}
      {hasField || item.multiSelect ? (
        <View style={[st.footer, (stackFooter || !hasField) && st.footerStack]}>
          {hasField ? (
            <CardInput
              marker={pickable}
              label={QUESTION_WORDS.answer}
              placeholder={other ?? (pickable ? QUESTION_WORDS.differently : QUESTION_WORDS.typeHere)}
              value={state.typed}
              onChange={(t) => keep({ ...state, typed: t })}
              autoFocus={picked !== null}
              style={!stackFooter && st.grow}
            />
          ) : null}
          <DialogButton
            title={!ready && !question.held ? QUESTION_WORDS.skip : last ? QUESTION_WORDS.submit : QUESTION_WORDS.next}
            variant={ready ? "default" : "secondary"}
            size="card"
            disabled={question.held && !ready}
            onPress={() => (!question.held || ready) && answer(typed ? (question.held ? { parts: [typed], attachmentIds: [] } : typed) : state.marked.length ? state.marked.map((m) => item.options[m]!.label).join(", ") : null)}
          />
        </View>
      ) : null}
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

/** A question gone back to shows its answer as given: its marks, or its own words (a picked single answer shows as words too, so Next keeps it). */
function restored(item: PendingQuestion["items"][number], given: Given): { marked: number[]; typed: string } {
  if (given === null) return { marked: [], typed: "" };
  if (typeof given !== "string") return { marked: [], typed: given.parts.filter((part) => typeof part === "string").join("") };
  const labels = item.options.map((option) => option.label);
  const marks = item.multiSelect ? given.split(", ").map((label) => labels.indexOf(label)) : [];
  if (marks.length && marks.every((m) => m >= 0)) return { marked: marks, typed: "" };
  return { marked: [], typed: given };
}

const st = StyleSheet.create({
  wrap: { flexShrink: 1 },
  card: { flexDirection: "column", flexShrink: 1 },
  live: { flexShrink: 0 },
  scroll: { flexShrink: 1 },
  body: { paddingHorizontal: space(4), paddingBottom: space(3), gap: space(2.5) },
  actions: { flexShrink: 0, gap: space(2.5), paddingHorizontal: space(4), paddingTop: space(3), paddingBottom: space(3.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  buttonStack: { gap: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(2) },
  stackReverse: { flexDirection: "column-reverse", alignItems: "stretch" },
  grow: { flex: 1, minWidth: 0 },
  options: { gap: space(2), paddingHorizontal: space(4), paddingBottom: space(3) },
  optionRow: { flexDirection: "row", alignItems: "center", gap: space(2) },
  option: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: space(2.5), minHeight: touch, borderRadius: 14, borderWidth: 1, borderColor: color.border, backgroundColor: color.fillSubtle, paddingHorizontal: space(3), paddingVertical: space(2.5) },
  optionPicked: { borderColor: color.link, backgroundColor: color.pickedRow },
  optionBody: { flex: 1, minWidth: 0, gap: space(1) },
  labelRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(1.5) },
  label: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium, color: color.chatTitle, flexShrink: 1 },
  description: { fontSize: 13.5, lineHeight: 19, color: color.mutedForeground },
  badge: { alignSelf: "flex-start", borderRadius: radius.capsule, backgroundColor: color.pickedRow, borderWidth: StyleSheet.hairlineWidth, borderColor: color.picked, paddingHorizontal: space(2), paddingVertical: 2 },
  badgeText: { fontSize: 11, lineHeight: 16, fontWeight: fontWeight.semibold, color: color.link },
  shot: { width: space(24), height: space(16), borderRadius: 10, borderWidth: 1, borderColor: color.border, backgroundColor: color.muted },
  footer: { flexShrink: 0, flexDirection: "row", alignItems: "flex-end", gap: space(2), paddingHorizontal: space(4), paddingTop: space(2.5), paddingBottom: space(3.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  footerStack: { flexDirection: "column", alignItems: "stretch" },
  more: { flexShrink: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2.5), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  moreText: { fontSize: 13, color: color.mutedForeground, flex: 1 },
});
