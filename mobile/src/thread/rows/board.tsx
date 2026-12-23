// The Mockups board in the thread, after the desktop's mockup/board-card.tsx: a set of designs as a live card, the
// place it comes to while it's drawn, and a line for a board from before design cards. They open the board's sheet.
import { useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { featureId, features, PAST_CARD, statusWords, titled } from "../../../../app/shared/board";
import { boardStatus, type Board } from "../../../../app/shared/mockup";
import type { Item } from "../../../../app/shared/thread";
import { Shimmer } from "../../compose/motion";
import { thread } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color, colorOf, radius, space, text } from "../../theme";
import { Designs } from "../DesignCard";
import { useThreadSession } from "../session-context";

/** An agent's tab group colour, by its name. */
export const groupColor = (name: string | undefined) => {
  try {
    return name ? colorOf(`group-${name}`) : color.mutedForeground;
  } catch {
    return color.mutedForeground;
  }
};

/** Which set of designs one is: its card and the board's sheet show the same design of it. */
export const setKey = (session: string, feature: number, version = 0) => `${session}:${feature}:${version}`;

/** A feature of the open thread's board, live as Rust pushes it. */
function useFeature(id: string, feature: number): Board | undefined {
  return useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? features(thread.get()?.session?.board).find((each) => featureId(each) === feature) : undefined));
}

/** "Calm, Dense and Split": iOS's own Hermes has no `Intl.ListFormat`. */
const listed = (names: string[]) => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");

/** A feature's card in its thread; none while the thread has no board of it. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const feature = item.feature ?? 0;
  const board = useFeature(id, feature);
  if (item.card === "stage") {
    const worker = board?.agents.find((agent) => agent.id === item.worker);
    if (item.over) return null;
    return (
      <View style={[s.stage, item.screen === "phone" ? { aspectRatio: 0.65, maxWidth: 393 } : { aspectRatio: 1.6 }]}>
        {worker?.state === "waiting" ? <Text style={s.held}>{worker.line}</Text> : <Shimmer style={s.held}>{`Drawing ${listed(item.names)}`}</Shimmer>}
      </View>
    );
  }
  if (!board) return null;
  const onOpen = () => sheet.set({ id, kind: "board", feature });
  if (item.card === "set") return item.designs.length ? <Designs board={board} designs={item.designs} screen={item.screen} set={setKey(id, feature, item.version)} onSide={onOpen} /> : null;
  // From before design cards, or changed again further down: its board is in its sheet, and this says where.
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" style={s.said}>
      <Text style={s.line} numberOfLines={1}>{titled(board, item.card === "past" ? PAST_CARD : statusWords(boardStatus(board)))}</Text>
    </Pressable>
  );
}

/** What one of the board's agents said as it ended: one quiet line, whole on a tap. */
export function BoardLineRow({ item }: { item: Extract<Item, { kind: "board_line" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={s.said}>
      <View style={[s.dot, { backgroundColor: groupColor(item.color) }]} />
      <Text style={[s.line, s.fill]} numberOfLines={open ? undefined : 1}>
        <Text style={s.name}>{item.name}  </Text>
        {item.text}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  stage: { width: "100%", alignSelf: "center", marginTop: space(3), alignItems: "center", justifyContent: "center", padding: space(4), borderRadius: radius.panel, backgroundColor: color.mockupStage },
  held: { ...text.sm, color: color.mutedForeground, textAlign: "center" },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  name: { ...text.xs, color: color.foreground, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  line: { ...text.xs, color: color.quietForeground },
});
