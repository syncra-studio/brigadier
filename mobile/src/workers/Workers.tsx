// A session's team as the desktop's Workers and Subagents tabs and strip (workers/{list,strip,subagents,live,view}.tsx)
// [D80, D3010, D3041]: its own workers, at work first, each opening its thread here (live) under its brief,
// with Pause or Resume and End, a review's End review, its details and its composer; Pause all and End all
// while two or more are on hand; then its agent CLI's own subagents, each opening its steps and answer here.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Row as ListRow } from "../../../app/shared/rows";
import { store } from "../../../app/shared/store";
import type { Item, Session } from "../../../app/shared/thread";
import { failure } from "../../../app/shared/session/run";
import { messageTo } from "../../../app/shared/session/composer";
import { duration, hhmm } from "../../../app/shared/words";
import { ago, asWorker, familyOf, finished, onHand, pauseResumeTargets, reviewer, reviewerModel, reviewersOf, reviewTime, reviewWork, subagentItems, subagentOf, type Worker, workersOf, workerThread } from "../../../app/shared/workers";
import { PauseCircle, PlayCircle, X } from "../../../app/ui/src/icons";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { type Line as RowLine, lineMaker } from "../../../app/shared/lines";
import { DialogButton } from "../Button";
import { actOn, type How } from "./act";
import { useLive } from "./live";
import { followSide, lists, type Thread, thread } from "../mac/mac";
import { macNow } from "../link";
import { answering, overlay } from "../cards/answers";
import { Composer } from "../compose/Composer";
import { Card, group } from "../sheets/group";
import { sheet } from "../sheets/open";
import { BAR, Line, Sheet, SheetScroll, st } from "../sheets/Sheet";
import { color, radius, space, touch } from "../theme";
import { Row } from "../thread/Row";
import { SentBubbles } from "../thread/rows/message";
import { SessionOfThread } from "../thread/session-context";
import { ErrorLine } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";

export type { Worker } from "../../../app/shared/workers";
export { waiting } from "../../../app/shared/workers";
type Agent = Extract<Item, { kind: "childAgent" }>;

const NO_ROWS: readonly ListRow[] = [];

/** The rows of `id`'s family, the same array till one of them changes: another session's tick draws nothing here. */
function useRows(id: string): readonly ListRow[] {
  const last = useRef(NO_ROWS);
  return useSyncExternalStore(lists.subscribe, () => {
    const rows = lists.get().rows;
    const root = rows.find((row) => row.id === id)?.worker?.root ?? id;
    const next = rows.filter((row) => row.worker?.root === root);
    if (next.length !== last.current.length || next.some((row, at) => row !== last.current[at])) last.current = next.length ? next : NO_ROWS;
    return last.current;
  });
}

/** Session `parent`'s own workers, its reviewers too, newest first, as the desktop's tab lists them. */
export function useWorkers(parent: string): Worker[] {
  const rows = useRows(parent);
  return useMemo(() => workersOf(rows, parent).reverse(), [rows, parent]);
}

/** The workers under a session, theirs too: a chip or row opens any of them here [D81]. */
function useFamily(id: string): Worker[] {
  const rows = useRows(id);
  return useMemo(() => familyOf(rows, id).map((row) => asWorker(row)), [rows, id]);
}

/** Worker `id`'s reviews, oldest first [D48]. */
function useReviewers(id: string): Worker[] {
  const rows = useRows(id);
  return useMemo(() => reviewersOf(rows, id).map((row) => asWorker(row)), [rows, id]);
}

/** The open thread's subagents, newest first: all of them, held rows or not, as the desktop's. */
function useAgents(owner: string): Agent[] {
  const items = useSyncExternalStore(thread.subscribe, () => {
    const session = thread.get()?.id === owner ? thread.get()?.session : undefined;
    return session?.subagents ?? session?.items;
  });
  return useMemo(() => subagentItems(items).reverse(), [items]);
}

/** Each worker's action at once, one call for all where Rust takes many (stop, pause, resume); `key` marks what's under way. */
function useAct(lead: string) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const act = (how: How, ids: readonly string[], key: string) => {
    setBusy((was) => new Set(was).add(key));
    setError(null);
    const calls = how === "stop" || how === "pause" || how === "resume" ? [actOn(lead, how, ids)] : ids.map((each) => actOn(lead, how, [each]));
    void Promise.all(calls).then((replies) => {
      setBusy((was) => new Set([...was].filter((each) => each !== key)));
      const refused = replies.find((reply) => !reply.ok);
      if (refused) setError(failure(refused));
    });
  };
  return { busy, error, act };
}

export function Workers({ id, agent: first, worker: peek, onClose }: { id: string; /** A subagent to open at once. */ agent?: string; /** A worker to open at once. */ worker?: string; onClose: () => void }) {
  const all = useWorkers(id);
  const family = useFamily(id);
  const agents = useAgents(id);
  const [agent, setAgent] = useState(first);
  const [open, setOpen] = useState(peek);
  // A tap on a worker's page asks this same sheet for one of its own workers or subagents.
  useLayoutEffect(() => (setAgent(first), setOpen(peek)), [id, first, peek]);
  const { busy, error, act } = useAct(id);
  const shown = agents.find((each) => each.id === agent);
  if (shown) return <Subagent item={shown} onBack={() => setAgent(undefined)} onClose={onClose} />;
  // Tapped on a worker's page: that worker's own, which the open chat doesn't hold.
  if (agent && thread.get()?.id !== id) return <WorkerSubagent key={agent} owner={id} agent={agent} onClose={onClose} />;
  const opened = family.find((worker) => worker.id === open);
  if (opened) return <WorkerPage key={opened.id} lead={id} worker={opened} onBack={() => setOpen(undefined)} onClose={onClose} />;
  const workers = all.filter((worker) => !reviewer(worker));
  // A review on hand sits in its worker's line, End review its only control; Pause all leaves a worker under review be.
  const { regular, reviewOf, ordered, resuming, toggled } = pauseResumeTargets(all);
  // A review whose worker isn't on hand stands on its own line, with End review.
  const active = [...workers.filter(onHand), ...ordered.filter(reviewer)];
  const done = workers.filter((worker) => !onHand(worker));
  const held = active.filter((worker) => worker.kind === "needsYou" || worker.kind === "limit" || worker.kind === "cliEnded").length;
  const paused = active.filter((worker) => worker.kind === "paused").length;
  const line = (worker: Worker) => <WorkerLine key={worker.id} worker={worker} review={reviewOf.get(worker.id)} busy={busy.has(worker.id)} onOpen={() => setOpen(worker.id)} onAct={(how, target) => act(how, [target], worker.id)} />;
  return (
    <Sheet title="Workers" onClose={onClose}>
      {regular.length > 1 && (
        <View style={styles.all}>
          {toggled.length > 0 && <Act label={resuming ? "Resume all" : "Pause all"} icon={resuming ? PlayCircle : PauseCircle} busy={busy.has("all-pause")} onPress={() => act(resuming ? "resume" : "pause", toggled, "all-pause")} />}
          <Act label="End all" icon={X} busy={busy.has("all-stop")} onPress={() => act("stop", regular.map((worker) => worker.id), "all-stop")} />
        </View>
      )}
      <ErrorLine error={error} />
      <Text style={group.heading}>{`Active · ${active.length}${held > 0 ? ` · ${held} waiting` : ""}${paused > 0 ? ` · ${paused} paused` : ""}`}</Text>
      {active.length === 0 ? <Text style={st.muted}>No active workers</Text> : <Card>{active.map(line)}</Card>}
      {done.length > 0 && <Text style={group.heading}>{`Done · ${done.length}`}</Text>}
      {done.length > 0 && <Card>{done.map(line)}</Card>}
      {agents.length > 0 && <Text style={group.heading}>{`Subagents · ${agents.length}`}</Text>}
      {agents.length > 0 && <Card>{agents.map((item) => <WorkerLine key={item.id} worker={subagentOf(item)} onOpen={() => setAgent(item.id)} />)}</Card>}
    </Sheet>
  );
}

/**
 * A worker on one line: its glyph, name and time, ticking; Pause or Resume and End while on hand, a Mockups board's only
 * End, a reviewer only its End review, a worker under `review` only the review's End. `compact` fits the slim strip above the composer [desktop workers/strip.tsx].
 */
export function WorkerLine({ worker, review, busy = false, compact = false, onOpen, onAct }: { worker: Worker; review?: Worker; busy?: boolean; compact?: boolean; onOpen?: () => void; onAct?: (how: How, id: string) => void }) {
  const done = finished(worker);
  const tick = useSecond(!done);
  // A finished one's "4m ago" moves by the minute, not the second.
  const [minute, setMinute] = useState(Date.now);
  useEffect(() => {
    if (!done || worker.lastAt === undefined) return;
    const timer = setInterval(() => setMinute(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [done, worker.lastAt]);
  const time = done ? (worker.lastAt ? ago(worker.lastAt, Math.max(minute, Date.now())) : null) : duration(tick - worker.startedAt);
  const paused = worker.kind === "paused";
  const glyphSize = compact ? 17 : 20;
  const ends = review ?? worker;
  const isReview = reviewer(ends);
  const controls = onAct && onHand(ends) && (
    <View style={[styles.controls, compact && styles.compactControls]}>
      {!isReview && worker.kind !== "limit" && (paused || !worker.board) && <Icon label={`${paused ? "Resume" : "Pause"} ${worker.name}`} icon={paused ? PlayCircle : PauseCircle} size={glyphSize} compact={compact} busy={busy} onPress={() => onAct(paused ? "resume" : "pause", worker.id)} />}
      <Icon label={isReview ? "End review" : `End ${worker.name}`} icon={X} size={glyphSize} compact={compact} busy={busy} onPress={() => onAct("stop", ends.id)} />
    </View>
  );
  if (compact) {
    return (
      <View style={styles.compactWrap}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${worker.name}, ${worker.word}`} onPress={onOpen} style={({ pressed }) => [styles.compactMain, pressed && { opacity: 0.7 }]}>
          <WorkerGlyph id={worker.id} className="size-4" />
          <Text style={styles.compactName} numberOfLines={1}>{review || worker.reviewing ? (worker.review ?? worker.name) : worker.name}</Text>
          {time ? <Text style={styles.compactTime}>{time}</Text> : null}
        </Pressable>
        {controls || null}
      </View>
    );
  }
  return (
    <Line icon={<WorkerGlyph id={worker.id} className="size-5" />} label={`${worker.name}, ${worker.word}`} onPress={onOpen} end={controls || undefined}>
      <View style={styles.top}>
        <Text style={[st.lineText, styles.shrink]} numberOfLines={1}>{worker.name}</Text>
        {time ? <Text style={styles.time}>{time}</Text> : null}
      </View>
      {/* While its review or fix pass runs, that in the list; the result is on its page [D63, D64]. */}
      {/* At work, its newest call, as the desktop's list [D143]. */}
      {onOpen && worker.reviewing && worker.review ? <Text style={st.muted} numberOfLines={1}>{worker.review}</Text> : paused ? <Text style={st.muted}>{worker.word}</Text> : !done && worker.now ? <Text style={st.muted} numberOfLines={1}>{worker.now}</Text> : worker.note ? <Text style={st.muted} numberOfLines={1}>{worker.note}</Text> : null}
    </Line>
  );
}

type IconType = typeof X;

const Icon = ({ label, icon: Glyph, size = 20, compact = false, busy, onPress }: { label: string; icon: IconType; size?: number; compact?: boolean; busy: boolean; onPress: () => void }) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    disabled={busy}
    onPress={onPress}
    hitSlop={compact ? { top: 7, bottom: 7, left: 6, right: 6 } : { top: 6, bottom: 6, left: SLOP, right: SLOP }}
    style={({ pressed }) => [compact ? styles.compactIcon : styles.icon, pressed && { backgroundColor: color.fill }]}
  >
    <Glyph width={size} height={size} color={busy ? color.placeholder : color.mutedForeground} />
  </Pressable>
);

const Act = ({ label, icon: Glyph, busy, onPress }: { label: string; icon: IconType; busy: boolean; onPress: () => void }) => (
  <DialogButton title={label} Icon={Glyph} variant="soft" disabled={busy} onPress={onPress} />
);

/**
 * A worker's own thread, live, as the desktop's WorkerView: its line, its brief, what routing picked, its reviews in
 * place with End review, its rows without what the reviews already show, and the lead's own composer to message it and
 * answer its asks [D293, D305]; its name opens its details. ‹ back to the list [mobile-fixes D7 D8]. Followed beside its
 * lead's thread while it's open, so the lead's stays live under it. Its newest rows, the earlier a tap away.
 */
function WorkerPage({ lead, worker, onBack, onClose }: { lead: string; worker: Worker; onBack: () => void; onClose: () => void }) {
  const reviewers = useReviewers(worker.id);
  // One thread streams beside the open one: its newest review's while one runs, which is what it waits on.
  const reviewing = reviewers.findLast(onHand)?.id;
  const following = reviewing ?? worker.id;
  useEffect(() => followSide(following), [following]);
  useEffect(() => () => followSide(null), []);
  const { session: held, error: problem, retry, older } = useLive(worker.id, reviewing === undefined);
  // An answer given here shows in its row at once, as the thread's.
  const answers = useSyncExternalStore(answering.subscribe, () => answering.get().get(worker.id));
  const session = useMemo(() => held && overlay(held), [held, answers]);
  // The composer reads it as it reads the open thread: its own asks, turns and messages, never the lead's. As Rust has
  // it, without the answers on their way: a card gone from here would drop its answer, and come back.
  const [source] = useState(() => store<Thread | null>(null));
  useLayoutEffect(() => source.set(held && { id: worker.id, status: "ready", session: held }), [source, worker.id, held]);
  const composer = useMemo(() => <View style={styles.composer}><Composer id={worker.id} source={source} placeholder={messageTo(worker.name)} bar={AROUND} /></View>, [worker.id, worker.name, source]);
  const { busy, error, act } = useAct(lead);
  const [details, setDetails] = useState(false);
  const review = reviewers.find(onHand);
  const items = useMemo(() => (session ? workerThread(session.items, new Set(reviewers.map((each) => each.id))).rest : []), [session?.items, reviewers]);
  const { lines, toggle } = useLines(items, session);
  // Its rows are the worker's own: what they do goes to it, not the lead.
  const ctx = useMemo(() => ({ id: worker.id, mac: macNow(), session }), [worker.id, session]);
  // shortcut: the sheet is a ScrollView, so only the newest rows are drawn, a page more per tap; a list that recycles them would need its own sheet.
  const [pages, setPages] = useState(1);
  const from = Math.max(0, lines.length - PAGE * pages);
  // Each review before the first row of a turn begun after it, else after its last.
  const place = reviewers.map((each) => {
    const at = lines.findIndex((line) => "turn" in line && (line.turn?.startedAt ?? 0) > each.startedAt);
    return at < 0 ? lines.length : at;
  });
  // One placed before the rows drawn shows over the first of them: no review is left out.
  const reviewsAt = (index: number) => reviewers.map((each, k) => (place[k] === index || (index === from && place[k] < from)) && <ReviewBlock key={each.id} reviewer={each} follow={each.id === reviewing} busy={busy.has(each.id)} onEnd={() => act("stop", [each.id], each.id)} />);
  return (
    <Sheet title={worker.name} follow pin onBack={details ? () => setDetails(false) : onBack} onClose={onClose} footer={details ? undefined : composer}>
      <Card><WorkerLine worker={worker} review={review} busy={busy.has(worker.id)} onOpen={() => setDetails(!details)} onAct={(how, target) => act(how, [target], worker.id)} /></Card>
      <ErrorLine error={error} />
      {details ? (
        <WorkerDetails worker={worker} />
      ) : (
        <>
          {worker.brief ? <WorkerBrief text={worker.brief} /> : null}
          {worker.receipt ? <Text style={st.muted}>{worker.receipt}</Text> : null}
          {problem ? <ErrorLine error={problem === "not_found" ? "This worker is no longer on your computer." : "Couldn't open this worker."} /> : null}
          {problem && problem !== "not_found" ? <DialogButton title="Try again" variant="soft" size="sm" onPress={retry} /> : null}
          <SessionOfThread.Provider value={ctx}>
            <View>
              {/* The rows held first, then older pages from the computer. */}
              {from > 0 || session?.before != null ? <Text accessibilityRole="button" style={styles.more} onPress={() => (from > 0 || older()) && setPages(pages + 1)}>Show earlier</Text> : null}
              {lines.slice(from).map((line, at) => [reviewsAt(from + at), <Row key={line.id} line={line} onToggle={toggle} session={worker.id} mac={macNow()} />])}
              {session ? reviewsAt(lines.length) : problem ? null : <Text style={st.muted}>Opening…</Text>}
              {session && lines.length === 0 && reviewers.length === 0 ? <Text style={st.muted}>Nothing yet</Text> : null}
              <Sent id={worker.id} session={session} tail={lines.at(-1)} />
            </View>
          </SessionOfThread.Provider>
        </>
      )}
    </Sheet>
  );
}

/** The messages on their way to it, one just sent brought into view. */
function Sent(props: { id: string; session: Session | null; tail?: RowLine }) {
  const scroll = useContext(SheetScroll);
  return <SentBubbles {...props} onSent={() => requestAnimationFrame(() => scroll?.current?.scrollToEnd())} />;
}

/** A thread's rows as the sheet draws them, each group opening on its own. shortcut: the rows the phone holds (the newest page). */
function useLines(items: readonly Item[], session: Pick<Session, "turns" | "work"> | null) {
  const make = useMemo(lineMaker, []);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const turns = useMemo(() => new Map((session?.turns ?? []).map((turn) => [turn.id, turn])), [session?.turns]);
  const work = useMemo(() => new Map((session?.work ?? []).map((each) => [each.turnId, each])), [session?.work]);
  const lines: RowLine[] = make(items as Item[], turns, work, opened);
  const toggle = useCallback((id: string) => setOpened((was) => (was.has(id) ? new Set([...was].filter((each) => each !== id)) : new Set(was).add(id))), []);
  return { lines, toggle };
}

/** The brief, as the thread's first bubble: three lines, then Show brief for the rest. */
function WorkerBrief({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 200 || text.split("\n").length > 3;
  return (
    <View style={styles.brief}>
      <Text style={st.lineText} numberOfLines={open ? undefined : 3} selectable>{text}</Text>
      {long ? <Text accessibilityRole="button" style={styles.more} onPress={() => setOpen(!open)}>{open ? "Show less" : "Show brief"}</Text> : null}
    </View>
  );
}

/** Its details, as the desktop's: its state, why this model, its review, and the instructions it was started with. */
function WorkerDetails({ worker }: { worker: Worker }) {
  const part = (title: string, lines: (string | undefined | false)[]) =>
    lines.some(Boolean) ? (
      <View style={styles.part}>
        <Text style={group.heading}>{title}</Text>
        {lines.filter(Boolean).map((each, at) => <Text key={at} style={at === 0 ? st.lineText : st.muted} selectable>{each}</Text>)}
      </View>
    ) : null;
  return (
    <>
      {part("Status", [worker.word, worker.startedAt > 0 && `Started ${hhmm(worker.startedAt)}`])}
      {worker.model ? part("Why this model", [worker.model, worker.receipt, worker.why, worker.asked]) : null}
      {part("Review", [worker.review])}
      {part("Instructions", [worker.brief])}
    </>
  );
}

/** A review in its worker's thread: "Review by ‹model› · Reviewing for 1m 2s" and End review while it runs; under it its own rows. */
function ReviewBlock({ reviewer, follow, busy, onEnd }: { reviewer: Worker; /** Its thread is the one streamed; else it's read as it starts and ends. */ follow: boolean; busy: boolean; onEnd: () => void }) {
  const { session, error, retry } = useLive(reviewer.id, follow);
  const work = useMemo(() => reviewWork(session?.items ?? []), [session?.items]);
  const { lines, toggle } = useLines(work, session);
  const ctx = useMemo(() => ({ id: reviewer.id, mac: macNow(), session }), [reviewer.id, session]);
  const live = onHand(reviewer);
  const now = useSecond(live);
  return (
    <View style={styles.review} accessibilityLabel={`Review by ${reviewerModel(reviewer)}`}>
      <View style={styles.top}>
        <WorkerGlyph id={reviewer.id} className="size-4" />
        <Text style={[styles.reviewWords, styles.shrink]} numberOfLines={1}>{`Review by ${reviewerModel(reviewer)} · ${reviewTime(reviewer, now)}`}</Text>
        {live ? <DialogButton title="End review" Icon={X} variant="ghost" size="inline" disabled={busy} onPress={onEnd} /> : null}
      </View>
      {error ? <ErrorLine error="Couldn't load this review." /> : null}
      {error ? <DialogButton title="Try again" variant="soft" size="sm" onPress={retry} /> : null}
      <SessionOfThread.Provider value={ctx}>
        {lines.map((line) => <Row key={line.id} line={line} onToggle={toggle} session={reviewer.id} mac={macNow()} />)}
      </SessionOfThread.Provider>
    </View>
  );
}

/** A worker's own subagent, from its thread, followed while it's open; ‹ back to the worker's page. */
function WorkerSubagent({ owner, agent, onClose }: { owner: string; agent: string; onClose: () => void }) {
  useEffect(() => (followSide(owner), () => followSide(null)), [owner]);
  const { session, error, retry } = useLive(owner, true);
  const ctx = useMemo(() => ({ id: owner, mac: macNow(), session }), [owner, session]);
  const item = useMemo(() => subagentItems(session?.subagents ?? session?.items).find((each) => each.id === agent), [session, agent]);
  const back = () => sheet.set({ kind: "workers", id: thread.get()?.id ?? owner, worker: owner });
  if (item) return <SessionOfThread.Provider value={ctx}><Subagent item={item} onBack={back} onClose={onClose} /></SessionOfThread.Provider>;
  const gone = error === "not_found" || (session && !error);
  return (
    <Sheet title="Workers" onBack={back} onClose={onClose}>
      {gone ? <ErrorLine error="This worker is no longer on your computer." /> : error ? <ErrorLine error="Couldn't open this worker." /> : <Text style={st.muted}>Opening…</Text>}
      {error && !gone ? <DialogButton title="Try again" variant="soft" size="sm" onPress={retry} /> : null}
    </Sheet>
  );
}

/** One subagent, as the desktop's SubagentView: its steps as they come, and its answer once it's in; ‹ back to the list. */
function Subagent({ item, onBack, onClose }: { item: Agent; onBack: () => void; onClose: () => void }) {
  const make = useMemo(lineMaker, []);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const items = useMemo<Item[]>(() => [...(item.log ?? []), ...(item.answer ? [{ id: `${item.id}:answer`, turnId: item.turnId, kind: "message" as const, role: "assistant" as const, text: item.answer, streaming: false }] : [])], [item]);
  const lines = make(items, NO_TURNS, NO_WORK, opened);
  const toggle = useCallback((id: string) => setOpened((was) => (was.has(id) ? new Set([...was].filter((each) => each !== id)) : new Set(was).add(id))), []);
  const worker = subagentOf(item);
  const done = finished(worker);
  const now = useSecond(!done);
  const took = worker.startedAt > 0 && (!done || worker.lastAt) ? duration((done ? worker.lastAt! : now) - worker.startedAt) : null;
  return (
    <Sheet title={worker.name} description={took ? `${worker.word} · ${took}` : worker.word} onBack={onBack} onClose={onClose}>
      {worker.brief ? <WorkerBrief text={worker.brief} /> : null}
      {lines.length === 0 ? <Text style={st.muted}>Nothing yet</Text> : <View>{lines.map((line) => <Row key={line.id} line={line} onToggle={toggle} />)}</View>}
    </Sheet>
  );
}

const SLOP = 4;
const PAGE = 60;
// What a sheet takes of the screen's height round the composer: its bar, the gap over it, and the foot under it.
const AROUND = BAR + 68;
const NO_TURNS = new Map();
const NO_WORK = new Map();

const styles = StyleSheet.create({
  all: { flexDirection: "row", gap: space(2), flexWrap: "wrap" },
  // The buttons' padding takes the row's gaps, so the glyphs sit close to the time and the row's edge.
  controls: { flexDirection: "row", alignItems: "center", marginStart: -space(2), marginEnd: -space(2) },
  compactControls: { marginStart: 0, marginEnd: -space(1), gap: 2 },
  // Narrower than a finger, the slop makes it one: the name gets the width without bloating Line's height.
  icon: { width: touch - 2 * SLOP, height: 32, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
  compactIcon: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
  compactWrap: { flexDirection: "row", alignItems: "center", minHeight: 38, paddingHorizontal: space(3), paddingVertical: space(1), gap: space(1.5) },
  compactMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(2), minWidth: 0 },
  compactName: { flex: 1, flexShrink: 1, fontSize: 14, color: color.foreground },
  compactTime: { fontSize: 12.5, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  top: { flexDirection: "row", alignItems: "center", gap: space(2) },
  brief: { alignSelf: "flex-end", maxWidth: "100%", gap: space(1), borderRadius: radius.thread, backgroundColor: color.muted, paddingHorizontal: space(3), paddingVertical: space(2) },
  more: { fontSize: 13, color: color.mutedForeground },
  part: { gap: space(1) },
  review: { gap: space(1), paddingVertical: space(2) },
  reviewWords: { fontSize: 14, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  // It has its own sides: the sheet's come off.
  composer: { marginHorizontal: -16 },
  shrink: { flexShrink: 1, flex: 1 },
  time: { fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
});
