// The thread's footer, after the desktop's session/thread.tsx footer and session/sent.tsx: the start, its setup or
// status line, the messages on their way with their own live line under them, then other sessions' on their way.
import type { ReactNode } from "react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { type Draft, plainText } from "../../../../app/shared/draft";
import { markSentDrawn } from "../../../../app/shared/arrivals";
import { launching, type Line as ThreadLine, pendingSetup, threadActivity } from "../../../../app/shared/lines";
import { type ComposerRow, inThread } from "../../../../app/shared/session/queued";
import { sends } from "../../../../app/shared/session/sent";
import { pickRow } from "../../../../app/shared/session/picks";
import { sideLines } from "../../../../app/shared/session/side";
import { liveLine, STARTING_CONVERSATION, STILL_STARTING } from "../../../../app/shared/session/turn";
import { flagOf } from "../../../../app/shared/session/uncertain";
import type { Session } from "../../../../app/shared/thread";
import { statusLineOf, useWorkWord } from "../../../../app/shared/thread-rows";
import { datedAfter, datedWords } from "../../../../app/shared/words";
import { CopyButton } from "../../Button";
import { Link, OnItsWay, st as cs } from "../../compose/parts";
import { forMac, modelPicks, sides } from "../../compose/state";
import { computers, lists } from "../../mac/mac";
import { again, discard, heldIn, type Starting as StartingNow, starts, textOf } from "../../start/starting";
import { color, space } from "../../theme";
import { Bubble, chipsOf, PeerBubble, ThinkingLine } from "./message";
import { Live, s } from "./parts";
import { SetupRow } from "./setup";
import { StartedLine } from "./moments";
import { ChangeLine, SwitchRow } from "./notices";
import { IdleLine, PendingHeader } from "./work";
import { waitingFor } from "../../../../app/shared/session/composer";

/** The live line in words: "Still starting" quiet, else Thinking with Brigadier's mark. */
const LiveLine = ({ line, turn }: { line: "thinking" | "starting"; turn: string | undefined }) => (line === "starting" ? <Text style={cs.muted}>{STILL_STARTING}</Text> : <ThinkingLine turn={turn} />);

/**
 * Messages on their way, after the thread's last row, as the desktop's SentBubbles: in their row's gap, dated as it
 * will be, so the row takes a bubble's place without a shift [D30]. Rust's queue may show one instead: never both.
 * `session` is null before the thread's first rows come: what's sent meanwhile still shows.
 */
export function SentBubbles({ id, session, tail, onSent }: { id: string; session: Session | null; tail?: ThreadLine; onSent: () => void }) {
  const { uncertain } = forMac();
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as ComposerRow | undefined;
  const queued = row?.queue?.items;
  const delivered = inThread(session);
  const shown = sends(going).filter((each) => !delivered.has(each.cid) && !queued?.some((item) => item.id === each.cid));
  // A new one sent here is brought into view, as the desktop's follow.ts glides to a send.
  const count = useRef(shown.length);
  useEffect(() => {
    if (shown.length > count.current) onSent();
    count.current = shown.length;
  });
  let previous: { sentAt?: number } | undefined = session?.items.findLast((item) => item.kind === "message");
  const start = useSyncExternalStore(starts.subscribe, () => starts.get().get(id));
  const held = start && heldIn(start, session);
  if (start && !start.back && !held) markSentDrawn(start.entry.cid);
  const first = start && !start.back && !held ? (
    <View key={start.entry.cid} style={{ paddingTop: space(8) }}>
      <Bubble keep={start.entry.cid} text={textOf(start.entry.op) || plainText(start.entry.draft.parts)} time={start.entry.at} />
    </View>
  ) : null;
  // Keep the start under the message until its own turn takes over in this render.
  const blocked = start && !start.back && (start.error || start.entry.offline);
  const waiting = start && !start.back && !blocked && !session?.turns.some((turn) => turn.id === start.entry.cid) ? start : null;
  const told = session?.setup?.after === null ? session.setup : null;
  const setup = told ? (waiting ? launching(told, waiting.worktree?.cli ?? null) : told) : waiting?.worktree ? pendingSetup(waiting.worktree.base) : null;
  const last = session?.turns.at(-1);
  // The running turn's own line, the desktop's in its rows: over what's sent since.
  const line = useWorkWord(threadActivity(tail, last, session?.after, row), tail);
  const status = statusLineOf(row);
  // Its block still open with nothing running: what it waits on, till a message on its way takes the line's place.
  const idle = session?.after == null && !shown.some((each) => each.stuck === undefined) ? session?.turns.findLast((turn) => !turn.quiet) : undefined;
  let progress: ReactNode;
  if (setup) {
    progress = (
      <View style={{ gap: space(3) }}>
        {waiting && <PendingHeader cid={waiting.entry.cid} />}
        <SetupRow keep={id + ":setup"} setup={setup} />
      </View>
    );
  } else if (status) progress = status.live ? <Live>{status.words}</Live> : <Text style={cs.muted}>{status.words}</Text>;
  else if (waiting) {
    progress = (
      <View style={{ gap: space(3) }}>
        <PendingHeader cid={waiting.entry.cid} />
        <Live>{STARTING_CONVERSATION}</Live>
      </View>
    );
  } else if (line) progress = <LiveLine key="line" line={line} turn={last?.id} />;
  else if (idle?.waits) progress = <IdleLine turn={idle} row={row} />;
  const activity = (progress || blocked) && (
    <View key="progress" style={{ paddingTop: space(3), gap: space(3) }}>
      {progress}
      {blocked && <Starting start={start} />}
    </View>
  );
  const lastItem = session?.items.at(-1);
  const afterUser = lastItem?.kind === "message" && lastItem.role === "user";
  const bubbles = shown.map((each, index) => {
    markSentDrawn(each.cid);
    const dated = datedAfter(previous, each.at);
    previous = { sentAt: each.at };
    const words = (each.op[0] === "send" ? each.op[2] : undefined) ?? plainText(each.draft.parts);
    const parts = flagOf(each.op, "--parts");
    const chips = chipsOf(parts ? (JSON.parse(parts) as Draft).parts : each.draft.parts);
    const steer = last?.status === "running" && !each.stuck && !each.offline;
    // Match UserBubble's gap and Copy row height so the real row takes its place without shifting.
    const padTop = !dated && (index > 0 || afterUser) ? space(3) : steer ? space(6) : space(8);
    const actions = each.stuck || each.offline ? <OnItsWay id={id} entry={each} /> : <CopyButton text={words} copied="Message copied" size="xs" tint={color.mutedForeground} />;
    return (
      <View key={each.cid} style={{ paddingTop: padTop }}>
        {dated && <Text style={[s.row, s.label, { textAlign: "center", paddingBottom: space(3) }]}>{datedWords(each.at!)}</Text>}
        <Bubble keep={each.cid} text={chips?.markdown ?? words} chips={chips?.list} time={each.at} actions={actions} under={steer} />
      </View>
    );
  });
  // Its own Thinking under a new message when the thread draws none: a running or held turn's line is the thread's [D170].
  const newest = shown.at(-1);
  const own = newest && newest.stuck === undefined && !(last?.status === "running" || (last?.held && row?.holding)) ? liveLine(row?.state) : null;
  // The turn's own line then takes this one's place under the same keys, so it doesn't fade in twice.
  const under = own && (
    <View key={activity ? "live" : "progress"} style={{ paddingTop: space(3), gap: space(3) }}>
      {!last?.waits && <PendingHeader cid={newest!.cid} />}
      <LiveLine key="line" line={own} turn={newest!.cid} />
    </View>
  );
  // Other sessions' messages its agent hasn't got yet, less those its thread or queue shows.
  const arriving = (row?.arriving ?? []).filter((each) => !delivered.has(each.id) && !queued?.some((item) => item.id === each.id));
  return [
    first,
    activity,
    ...bubbles,
    under,
    ...arriving.map((each) => (
      <View key={each.id} style={{ paddingTop: space(8) }}>
        <PeerBubble from={each.from} text={each.text} at={each.at} waiting />
      </View>
    )),
    <PendingLines key="pending" id={id} session={session} />,
  ];
}

/** Sends as new and a model pick on their way, as the desktop's PendingSideLines and PendingModelLine, till Rust's rows take their place [D76, D204]. */
function PendingLines({ id, session }: { id: string; session: Session | null }) {
  const { shown, settled } = sideLines(useSyncExternalStore(sides.pending.subscribe, sides.pending.get), id, session);
  useEffect(() => {
    for (const entry of settled) sides.put(entry.id, null);
  });
  const pick = pickRow(useSyncExternalStore(modelPicks.picks.subscribe, modelPicks.picks.get).get(id), id, session);
  return (
    <>
      {shown.map((entry) => (
        <View key={entry.id} style={{ paddingTop: space(3) }}>
          <StartedLine item={{ id: `side:${entry.id}`, turnId: "", kind: "started", session: entry.id, state: "starting", replay: false, text: entry.text, title: entry.title }} />
        </View>
      ))}
      {pick && <View style={{ paddingTop: space(2) }}>{pick.kind === "switch" ? <SwitchRow item={pick} /> : pick.kind === "line" && <ChangeLine item={pick} />}</View>}
    </>
  );
}

/** Under a start's message: waiting for its computer, or why it didn't go with Try again and Discard. */
function Starting({ start }: { start: StartingNow }) {
  if (start.error) {
    return (
      <View style={{ gap: 4, flexShrink: 1 }}>
        <Text style={cs.error}>{start.error}</Text>
        <View style={cs.actions}>
          {start.entry.left ? null : <Link title="Try again" disabled={start.asking || start.busy} onPress={() => again(start.id)} />}
          <Link title="Discard" disabled={start.asking || start.busy} onPress={() => discard(start.id)} />
        </View>
      </View>
    );
  }
  if (start.entry.offline && !start.asking) {
    return (
      <View style={{ gap: 4, flexShrink: 1 }}>
        <Text style={cs.muted}>{waitingFor(computers.get()[start.pk]?.name ?? "")}</Text>
        <View style={cs.actions}><Link title="Discard" disabled={start.busy} onPress={() => discard(start.id)} /></View>
      </View>
    );
  }
  return null;
}
