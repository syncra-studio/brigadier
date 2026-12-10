// A turn's work header, after the desktop's components/thread/work.tsx.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Turn, Work } from "../../../../app/shared/thread";
import { workHeaderWords } from "../../../../app/shared/words";
import { shutKey, workKey } from "../../../../app/shared/lines";
import { retryWords } from "../../../../app/shared/rows";
import { haptic } from "../../haptics";
import { lists } from "../../mac/mac";
import { color } from "../../theme";
import { Chevron, Live, s } from "./parts";

/** Now, each second while `live`, as the desktop's useSecond. */
export function useSecond(live: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return live ? now : Date.now();
}

/**
 * Over a turn's work, with no hairline [D93]: "Working for 12s" ticking from the turn's start [D128], with what it
 * waits on and "· waiting for you" [D551]; then "Worked for 3m 4s ›" (with "· waited for 1m 2s"), which opens and shuts
 * the turn's folded work; while it runs, a tap shuts its work away till it ends [D93].
 * shortcut: no workers' count, which needs the session's worker rows the phone doesn't have yet.
 */
export function WorkHeader({ turn, work, open, onToggle }: { turn: Turn; work: Work | undefined; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live);
  const label = workHeaderWords(turn, work, now, 0, 0, turn.heardAt ?? turn.endedAt ?? now);
  const words = <Text style={st.label}>{label}</Text>;
  if (open === null) return <View style={st.rule}>{words}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle(live ? shutKey(turn.id) : workKey(turn.id)))} hitSlop={6} style={({ pressed }) => [st.rule, s.with, pressed && { opacity: 0.6 }]}>
      {words}
      <Chevron open={open} faint />
    </Pressable>
  );
}

/** Under the thread's newest row while its agent's CLI retries, its first request too: "Rate-limited · retrying · try 2 of 5", as the desktop's line (D487, D209). */
export function RetryLine({ id }: { id: string }) {
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id));
  return row?.state === "retrying" ? <Live>{retryWords(row.reason)}</Live> : null;
}

const st = StyleSheet.create({
  rule: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%" },
  label: { ...s.row, ...s.label, flexShrink: 1, color: color.faintForeground, fontVariant: ["tabular-nums"] },
});
