// The Mockups board in the thread, after the desktop's mockup/board-card.tsx: a set of designs as a live card, the
// place it comes to while it's drawn, and a line for a board from before design cards. They open the board's sheet.
import { useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { listNames } from "../../../../app/shared/accounts";
import { boardOrEmpty, featureId, features, PAST_CARD, statusWords, STOPPED_STAGE, titled } from "../../../../app/shared/board";
import { boardStatus, draftsOf, type Board } from "../../../../app/shared/mockup";
import type { Item } from "../../../../app/shared/thread";
import { asWorker } from "../../../../app/shared/workers";
import { duration } from "../../../../app/shared/words";
import { Shimmer } from "../../compose/motion";
import { lists, thread } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color, colorOf, radius, space, text } from "../../theme";
import { chatSize, Designs } from "../DesignCard";
import { useThreadSession } from "../session-context";
import { useSecond } from "./work";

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

type StageItem = Extract<Item, { kind: "board"; card: "stage" }>;

/** What the set's worker does now, as its row says it, and for how long the set has been drawn. */
function StageLine({ item, board }: { item: StageItem; board?: Board }) {
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === item.worker));
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  const agent = board?.agents.find((each) => each.id === item.worker);
  // Paused or held at a limit, it says so and stands still.
  const held = agent?.state === "waiting" ? agent.line : worker && worker.kind !== "working" ? worker.word : undefined;
  const since = board?.stage?.at;
  const now = useSecond(since !== undefined);
  return (
    <View style={s.doing}>
      {held ? <Text style={s.held} numberOfLines={1}>{held}</Text> : <Shimmer style={s.held}>{worker?.now ?? `Drawing ${listNames(item.names) || "the designs"}`}</Shimmer>}
      {since !== undefined ? <Text style={s.time}>{duration(now - since)}</Text> : null}
    </View>
  );
}

/** Where the first design comes to, as large as it will be. */
function Stage({ item, board }: { item: StageItem; board?: Board }) {
  const screen = useWindowDimensions();
  const [room, setRoom] = useState(screen.width - 2 * space(4));
  const { width, height } = chatSize(item.screen, room, screen.height);
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      <View style={[s.stage, { width, height }]} />
      <View style={s.over}><StageLine item={item} board={board} /></View>
    </View>
  );
}

/** A feature's card in its thread; none while the thread has no board of it. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const feature = item.feature ?? 0;
  const board = useFeature(id, feature);
  const whole = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session?.board : undefined));
  if (item.card === "stage") {
    if (item.over) return item.stopped ? <View style={s.said}><Text style={s.line}>{STOPPED_STAGE}</Text></View> : null;
    const drafts = draftsOf(board);
    // Of the version the set to come will be: the design open in it stays so as that takes over.
    if (board && drafts.length) return <><Designs board={board} designs={drafts} screen={item.screen} set={setKey(id, feature, (board.version ?? 0) + 1)} draft /><StageLine item={item} board={board} /></>;
    return <Stage item={item} board={board} />;
  }
  const onOpen = () => sheet.set({ id, kind: "board", feature });
  if (item.card === "set") {
    const kept = boardOrEmpty(whole, feature);
    return kept && item.designs.length ? <Designs board={kept} designs={item.designs} screen={item.screen} set={setKey(id, feature, item.version)} onSide={onOpen} /> : null;
  }
  if (!board) return null;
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
  stage: { alignSelf: "center", marginTop: space(3), borderRadius: radius.surface, backgroundColor: color.card },
  // Over the whole row, not the stage alone: a phone's is too narrow for the words on one line.
  over: { ...StyleSheet.absoluteFill, top: space(3), justifyContent: "center" },
  doing: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(1.5), marginTop: space(2) },
  held: { ...text.sm, color: color.mutedForeground, textAlign: "center", flexShrink: 1 },
  time: { ...text.sm, color: color.faintForeground, fontVariant: ["tabular-nums"] },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  name: { ...text.xs, color: color.foreground, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  line: { ...text.xs, color: color.quietForeground },
});
