// A turn's work header, after the desktop's components/thread/work.tsx.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Turn, Work, WorkFold } from "../../../../app/shared/thread";
import { workHeaderWords } from "../../../../app/shared/words";
import { shutKey, workKey } from "../../../../app/shared/lines";
import { finished, reviewer } from "../../../../app/shared/workers";
import { haptic } from "../../haptics";
import { lists, thread } from "../../mac/mac";
import { color } from "../../theme";
import { Chevron, s } from "./parts";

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
export function WorkHeader({ turn, work, fold, toggleKey, open, onToggle }: { turn: Turn; work: Work | undefined; fold?: WorkFold; toggleKey?: string; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live);
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id ?? "");
  // Narrow derived summary (no Workers.tsx import, avoids require cycle and skips re-renders on unrelated list updates).
  const stats = useSyncExternalStore(lists.subscribe, () => {
    if (!live || !owner) return "0:0:0";
    let activeCount = 0;
    let pausedCount = 0;
    let lastHeard = 0;
    for (const row of lists.get().rows) {
      const w = row.worker;
      if (!w || w.parent !== owner || reviewer(w)) continue;
      if (w.kind === "paused") pausedCount++;
      if (!finished(w)) {
        activeCount++;
        const t = w.ended ?? row.updated ?? 0;
        if (t > lastHeard) lastHeard = t;
      }
    }
    return `${activeCount}:${pausedCount}:${lastHeard}`;
  });
  const [activeCount, pausedCount, lastHeard] = stats.split(":").map(Number);
  const heard = Math.max(turn.heardAt ?? turn.endedAt ?? now, lastHeard ?? 0);
  const label = workHeaderWords(turn, work, now, activeCount ?? 0, pausedCount ?? 0, heard, fold);
  const words = <Text style={st.label}>{label}</Text>;
  if (open === null) return <View style={st.rule}>{words}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle(toggleKey ?? (live ? shutKey(turn.id) : (fold?.id ?? workKey(turn.id)))))} hitSlop={6} style={({ pressed }) => [st.rule, s.with, pressed && { opacity: 0.6 }]}>
      {words}
      <Chevron open={open} faint />
    </Pressable>
  );
}

const st = StyleSheet.create({
  rule: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%" },
  label: { ...s.row, ...s.label, flexShrink: 1, color: color.faintForeground, fontVariant: ["tabular-nums"] },
});
