// The thread's one line on what goes on now, under all its rows, after the desktop's thread/bottom.tsx.
import { type ReactNode, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { bottomLine, type Row, waitingOn } from "../../../../app/shared/blocks";
import { STILL_STARTING } from "../../../../app/shared/session/turn";
import type { Session, Turn } from "../../../../app/shared/thread";
import { useSecond } from "../../../../app/shared/thread-rows";
import { finished, reviewer, subagentItems, workersOf } from "../../../../app/shared/workers";
import { workHeaderWords } from "../../../../app/shared/words";
import { haptic } from "../../haptics";
import { lists } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color } from "../../theme";
import { ThinkingLine } from "./message";
import { Line, s } from "./parts";
import { Glyphs } from "./team";

/** "Working for 12s", from the turn's start and never reset; `still`, its motion off while it waits on the user. */
export function Working({ turn, still = false }: { turn: Turn; still?: boolean }) {
  const words = workHeaderWords(turn, undefined, useSecond(true), 0, 0, Infinity);
  if (still) return <Text style={st.quiet} numberOfLines={1}>{words}</Text>;
  const first = words.split(" ", 1)[0]!;
  return <ThinkingLine heading={first} rest={words.slice(first.length)} turn={turn.id} />;
}

/** The line as `bottomLine` says, null when there's none. */
export function useBottomLine(id: string, session: Session | null, tail: Row | undefined): ReactNode {
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id));
  // As one word, so another session's tick draws nothing here.
  const workers = useSyncExternalStore(lists.subscribe, () => workersOf(lists.get().rows, id).filter((worker) => !finished(worker) && !reviewer(worker)).map((worker) => worker.id).join("\n"));
  const on = workers ? workers.split("\n") : subagentItems(session?.items, true).map((agent) => agent.id);
  const last = session?.turns.at(-1);
  const now = bottomLine(tail, last, session?.after ?? null, row, on.length > 0);
  if (!now) return null;
  if (now === "starting") return <Text style={s.row}>{STILL_STARTING}</Text>;
  if (now !== "waits") return <Working turn={last!} still={now === "still"} />;
  const words = waitingOn(on.length, workers ? "worker" : "subagent");
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={words} accessibilityHint="Opens the first" hitSlop={6} onPress={() => (haptic.soft(), sheet.set({ kind: "workers", id, ...(workers ? { worker: on[0]! } : { agent: on[0]! }) }))} style={({ pressed }) => pressed && { opacity: 0.6 }}>
      <Line>
        <Glyphs workers={on.map((each) => ({ id: each }))} />
        <Text style={[st.quiet, s.shrink]} numberOfLines={1}>{words}</Text>
      </Line>
    </Pressable>
  );
}

const st = StyleSheet.create({ quiet: { ...s.row, color: color.faintForeground, fontVariant: ["tabular-nums"] } });
