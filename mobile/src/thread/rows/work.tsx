// A turn's work header, after the desktop's components/thread/work.tsx.
import { useSyncExternalStore } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import type { Turn, Work, WorkFold } from "../../../../app/shared/thread";
import { workHeaderWords } from "../../../../app/shared/words";
import { headOf, idleWords } from "../../../../app/shared/blocks";
import { workKey } from "../../../../app/shared/lines";
import { type liveLine, REFRESHING_MEMORY, STILL_STARTING } from "../../../../app/shared/session/turn";
import type { Row } from "../../../../app/shared/rows";
import { waitsOnWorkers, workHeaderStats } from "../../../../app/shared/workers";
import { haptic } from "../../haptics";
import { pauseClock, useSecond } from "../../../../app/shared/thread-rows";
import { st as cs } from "../../compose/parts";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { color } from "../../theme";
import { ThinkingLine } from "./message";
import { Chevron, Live, s } from "./parts";

export { useSecond };
// Paused while the app is away, as the desktop's while its window is hidden.
AppState.addEventListener("change", (state) => pauseClock(state === "background"));

/**
 * Over a turn's work, with no hairline [D93]: "Working for 12s" ticking from the turn's start [D128], with what it
 * waits on and "· waiting for you" [D551]; then "Worked for 3m 4s ›" (with "· waited for 1m 2s"), which opens and shuts
 * the turn's folded work, as it runs too [D93]. "· waiting for 2 workers" shimmers: not stopped.
 */
export function WorkHeader({ turn, work, fold, toggleKey, waiting, open, onToggle }: { turn: Turn; work: Work | undefined; fold?: WorkFold; toggleKey?: string; waiting?: boolean; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live || Boolean(turn.waits));
  const owner = useThreadSession().id;
  // Narrow derived summary: skips re-renders on unrelated list updates.
  const stats = useSyncExternalStore(lists.subscribe, () => {
    if (!(live || waiting) || !owner) return "0:0:0";
    const { activeCount, pausedCount, lastHeard } = workHeaderStats(lists.get().rows, owner);
    return `${activeCount}:${pausedCount}:${lastHeard}`;
  });
  const [activeCount, pausedCount, lastHeard] = stats.split(":").map(Number);
  const heard = Math.max(turn.heardAt ?? turn.endedAt ?? now, lastHeard ?? 0);
  const label = workHeaderWords(turn, work, now, activeCount ?? 0, pausedCount ?? 0, heard, fold, waiting);
  const words = waitsOnWorkers(fold, waiting, activeCount ?? 0, pausedCount ?? 0) ? <Live style={st.label}>{label}</Live> : <Text style={st.label}>{label}</Text>;
  if (open === null) return <View style={st.rule}>{words}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle(toggleKey ?? fold?.id ?? workKey(turn.id)))} hitSlop={6} style={({ pressed }) => [st.rule, s.with, pressed && { opacity: 0.6 }]}>
      {words}
      <Chevron open={open} faint />
    </Pressable>
  );
}

/** The header of a turn on its way, there with its message so no line shows first [D85]; its clock starts with Rust's turn. */
export const PendingHeader = ({ cid }: { cid: string }) => <WorkHeader turn={{ id: cid, status: "running", startedAt: Infinity, endedAt: null }} work={undefined} open={null} onToggle={() => {}} />;

/**
 * A block's last line, one through all its turns so its mark and word never start again, as the desktop's: its turn's live
 * line (`line`: "Still starting" quiet, else its word with Brigadier's mark), then what it waits on, that alone once nothing works.
 * `cid`: a message on its way, whose turn it will be.
 */
export function LastLine({ line, turn, cid, row }: { line: ReturnType<typeof liveLine>; turn?: Turn; cid?: string; row?: Row }) {
  const waiting = line ? undefined : turn;
  const now = useSecond(Boolean(waiting?.waits?.jobs));
  const words = useSyncExternalStore(lists.subscribe, () => idleWords(waiting, row, lists.get().rows, now));
  const head = turn ? headOf(turn) : cid;
  if (line === "refreshing") return <Text style={cs.muted}>{REFRESHING_MEMORY}</Text>;
  if (line === "starting") return <Text style={cs.muted}>{STILL_STARTING}</Text>;
  if (waiting?.waits && words === null) return null;
  if (waiting?.waits?.you) return <Text numberOfLines={1} style={[cs.muted, { fontVariant: ["tabular-nums"] }]}>{words}</Text>;
  return <ThinkingLine turn={head} waits={words} />;
}

const st = StyleSheet.create({
  rule: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%" },
  label: { ...s.row, ...s.label, flexShrink: 1, color: color.faintForeground, fontVariant: ["tabular-nums"] },
});
