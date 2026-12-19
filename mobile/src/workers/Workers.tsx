// A session's team as the desktop's Workers and Subagents tabs and strip (workers/{list,strip,subagents,live}.tsx)
// [D80, D3010, D3041]: its own workers, at work first, each opening its thread here (read only, live), with
// Pause or Resume and End; Pause all and End all while two or more are on hand; then its agent CLI's own subagents, each
// opening its steps and answer here.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Row as ListRow, WorkerRow } from "../../../app/shared/rows";
import { failure } from "../../../app/shared/session/run";
import type { Item } from "../../../app/shared/thread";
import { duration } from "../../../app/shared/words";
import { finished, onHand, reviewer, subagentOf } from "../../../app/shared/workers";
import { PauseCircle, PlayCircle, X } from "../../../app/ui/src/icons";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { lineMaker } from "../../../app/shared/lines";
import { DialogButton } from "../Button";
import { actOn, type How } from "./act";
import { lists, openThread, thread } from "../mac/mac";
import { macNow } from "../link";
import { Card, group } from "../sheets/group";
import { Line, Sheet, st } from "../sheets/Sheet";
import { color, radius, space, touch } from "../theme";
import { Row } from "../thread/Row";
import { ErrorLine } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";

type Agent = Extract<Item, { kind: "childAgent" }>;
export type Worker = { id: string; name: string; kind: WorkerRow["kind"]; word: string; startedAt: number; lastAt?: number; review?: string | null; reviewing?: boolean };

const asWorker = (row: ListRow & { worker: WorkerRow }): Worker => ({
  id: row.id,
  name: row.title,
  kind: row.worker.kind,
  word: row.worker.word,
  startedAt: row.worker.started,
  lastAt: row.worker.ended ?? row.updated,
  review: row.worker.review,
  reviewing: row.worker.reviewing,
});

/** Session `parent`'s own workers, newest first, as the desktop's tab lists them. */
export function useWorkers(parent: string): Worker[] {
  const rows = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  return useMemo(() => rows.filter((row): row is ListRow & { worker: WorkerRow } => row.worker?.parent === parent && !reviewer(row.worker)).map(asWorker).sort((a, b) => b.startedAt - a.startedAt), [rows, parent]);
}

/** The open thread's subagents, newest first (only the rows it holds, as the desktop's). */
function useAgents(owner: string): Agent[] {
  const items = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === owner ? thread.get()?.session?.items : undefined));
  return useMemo(() => (items ?? []).filter((item): item is Agent => item.kind === "childAgent" && !item.hidden).reverse(), [items]);
}

/** "4m ago": how long since a finished worker last said anything. */
function ago(at: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export const waiting = (worker: Worker) => worker.kind === "needsYou" || worker.kind === "limit" || worker.kind === "cliEnded";

export function Workers({ id, agent: first, worker: peek, onClose }: { id: string; /** A subagent to open at once. */ agent?: string; /** A worker to open at once. */ worker?: string; onClose: () => void }) {
  const workers = useWorkers(id);
  const agents = useAgents(id);
  const [agent, setAgent] = useState(first);
  const [open, setOpen] = useState(peek);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const shown = agents.find((each) => each.id === agent);
  if (shown) return <Subagent item={shown} onBack={() => setAgent(undefined)} onClose={onClose} />;
  /** Each id's action at once, one call each where Rust takes one (pause, resume); `key` marks what's under way. */
  const act = (how: How, ids: readonly string[], key: string) => {
    setBusy((was) => new Set(was).add(key));
    setError(null);
    const calls = how === "stop" ? [actOn(id, how, ids)] : ids.map((each) => actOn(id, how, [each]));
    void Promise.all(calls).then((replies) => {
      setBusy((was) => new Set([...was].filter((each) => each !== key)));
      const refused = replies.find((reply) => !reply.ok);
      if (refused) setError(failure(refused));
    });
  };
  const opened = workers.find((worker) => worker.id === open);
  if (opened) return <WorkerPage lead={id} worker={opened} busy={busy.has(opened.id)} error={error} onAct={(how) => act(how, [opened.id], opened.id)} onBack={() => setOpen(undefined)} onClose={onClose} />;
  const active = workers.filter((worker) => !finished(worker));
  const done = workers.filter(finished);
  const live = workers.filter(onHand);
  const pausable = live.filter((worker) => worker.kind !== "paused" && worker.kind !== "limit").map((worker) => worker.id);
  const resuming = pausable.length === 0;
  const toggled = resuming ? live.filter((worker) => worker.kind === "paused").map((worker) => worker.id) : pausable;
  const held = active.filter(waiting).length;
  const line = (worker: Worker) => <WorkerLine key={worker.id} worker={worker} busy={busy.has(worker.id)} onOpen={() => setOpen(worker.id)} onAct={(how) => act(how, [worker.id], worker.id)} />;
  return (
    <Sheet title="Workers" onClose={onClose}>
      {live.length > 1 && (
        <View style={styles.all}>
          {toggled.length > 0 && <Act label={resuming ? "Resume all" : "Pause all"} icon={resuming ? PlayCircle : PauseCircle} busy={busy.has("all-pause")} onPress={() => act(resuming ? "resume" : "pause", toggled, "all-pause")} />}
          <Act label="End all" icon={X} busy={busy.has("all-stop")} onPress={() => act("stop", live.map((worker) => worker.id), "all-stop")} />
        </View>
      )}
      <ErrorLine error={error} />
      <Text style={group.heading}>{`Active · ${active.length}${held > 0 ? ` · ${held} waiting` : ""}`}</Text>
      {active.length === 0 ? <Text style={st.muted}>No active workers</Text> : <Card>{active.map(line)}</Card>}
      {done.length > 0 && <Text style={group.heading}>{`Done · ${done.length}`}</Text>}
      {done.length > 0 && <Card>{done.map(line)}</Card>}
      {agents.length > 0 && <Text style={group.heading}>{`Subagents · ${agents.length}`}</Text>}
      {agents.length > 0 && (
        <Card>
          {agents.map((item) => {
            const each = subagentOf(item);
            return <WorkerLine key={item.id} worker={{ ...each, lastAt: each.lastAt }} onOpen={() => setAgent(item.id)} />;
          })}
        </Card>
      )}
    </Sheet>
  );
}

/** A worker on one line: its glyph, name and time; Pause or Resume and End while on hand. `compact` fits the slim strip above the composer [desktop workers/strip.tsx]. */
export function WorkerLine({ worker, busy = false, compact = false, onOpen, onAct }: { worker: Worker; busy?: boolean; compact?: boolean; onOpen?: () => void; onAct?: (how: How) => void }) {
  const done = finished(worker);
  const tick = useSecond(!done);
  const time = done ? (worker.lastAt ? ago(worker.lastAt, tick) : null) : duration(tick - worker.startedAt);
  const paused = worker.kind === "paused";
  const glyphSize = compact ? 17 : 20;
  const controls = onAct && onHand(worker) && (
    <View style={[styles.controls, compact && styles.compactControls]}>
      {worker.kind !== "limit" && <Icon label={`${paused ? "Resume" : "Pause"} ${worker.name}`} icon={paused ? PlayCircle : PauseCircle} size={glyphSize} compact={compact} busy={busy} onPress={() => onAct(paused ? "resume" : "pause")} />}
      <Icon label={`End ${worker.name}`} icon={X} size={glyphSize} compact={compact} busy={busy} onPress={() => onAct("stop")} />
    </View>
  );
  if (compact) {
    return (
      <View style={styles.compactWrap}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${worker.name}, ${worker.word}`} onPress={onOpen} style={({ pressed }) => [styles.compactMain, pressed && { opacity: 0.7 }]}>
          <WorkerGlyph id={worker.id} className="size-4" />
          <Text style={styles.compactName} numberOfLines={1}>{worker.name}</Text>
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
      {onOpen && worker.reviewing && worker.review ? <Text style={st.muted} numberOfLines={1}>{worker.review}</Text> : null}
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
 * A worker's own thread, read only and live, under its time, Pause and End; ‹ back to the list [mobile-fixes D7 D8].
 * The computer follows one thread per phone: this one while it's open, the lead's again once it's gone.
 */
function WorkerPage({ lead, worker, busy, error, onAct, onBack, onClose }: { lead: string; worker: Worker; busy: boolean; error: string | null; onAct: (how: How) => void; onBack: () => void; onClose: () => void }) {
  useEffect(() => (openThread(worker.id), () => openThread(lead)), [worker.id, lead]);
  const now = useSyncExternalStore(thread.subscribe, thread.get);
  const session = now?.id === worker.id ? now.session : null;
  const make = useMemo(lineMaker, []);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const turns = useMemo(() => new Map((session?.turns ?? []).map((turn) => [turn.id, turn])), [session?.turns]);
  const work = useMemo(() => new Map((session?.work ?? []).map((each) => [each.turnId, each])), [session?.work]);
  // shortcut: the rows the phone holds (the newest page), no older pages; page back as the thread does if workers' threads grow long.
  const lines = session ? make(session.items, turns, work, opened) : [];
  const toggle = useCallback((id: string) => setOpened((was) => (was.has(id) ? new Set([...was].filter((each) => each !== id)) : new Set(was).add(id))), []);
  return (
    <Sheet title={worker.name} follow onBack={onBack} onClose={onClose}>
      <Card><WorkerLine worker={worker} busy={busy} onAct={onAct} /></Card>
      {worker.review && <Text style={st.muted}>{worker.review}</Text>}
      <ErrorLine error={error} />
      {!session ? <Text style={st.muted}>Opening…</Text> : lines.length === 0 ? <Text style={st.muted}>Nothing yet</Text> : <View>{lines.map((line) => <Row key={line.id} line={line} onToggle={toggle} session={worker.id} mac={macNow()} />)}</View>}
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
  const { name, word } = subagentOf(item);
  return (
    <Sheet title={name} description={word} onBack={onBack} onClose={onClose}>
      {lines.length === 0 ? <Text style={st.muted}>Nothing yet</Text> : <View>{lines.map((line) => <Row key={line.id} line={line} onToggle={toggle} />)}</View>}
    </Sheet>
  );
}

const SLOP = 4;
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
  shrink: { flexShrink: 1, flex: 1 },
  time: { fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
});
