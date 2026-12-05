// A turn's work header, after the desktop's components/thread/work.tsx.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Turn, Work } from "../../../../app/shared/thread";
import { workHeaderWords } from "../../../../app/shared/words";
import { shutKey, workKey } from "../../../../app/shared/lines";
import { retryWords } from "../../../../app/shared/rows";
import { lists, thread } from "../../mac/mac";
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
 * the turn's folded work; while it runs, a tap shuts its work away till it ends [D93]. Under it while it runs, the
 * agent's own retry in Thinking's place, as the desktop's line (D487, D209).
 * shortcut: no workers' count, which needs the session's worker rows the phone doesn't have yet.
 */
export function WorkHeader({ turn, work, open, onToggle }: { turn: Turn; work: Work | undefined; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live);
  const label = workHeaderWords(turn, work, now, 0, 0, turn.heardAt ?? turn.endedAt ?? now);
  const words = <Text style={st.label}>{label}</Text>;
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === thread.get()?.id));
  const retry = live && row?.state === "retrying" && <Live>{retryWords(row.reason)}</Live>;
  if (open === null)
    return (
      <View>
        <View style={st.rule}>{words}</View>
        {retry}
      </View>
    );
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => onToggle(live ? shutKey(turn.id) : workKey(turn.id))} hitSlop={6} style={({ pressed }) => [st.rule, s.with, pressed && { opacity: 0.6 }]}>
        {words}
        <Chevron open={open} faint />
      </Pressable>
      {retry}
    </View>
  );
}

const st = StyleSheet.create({
  rule: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%" },
  label: { ...s.row, ...s.label, flexShrink: 1, color: color.faintForeground, fontVariant: ["tabular-nums"] },
});
