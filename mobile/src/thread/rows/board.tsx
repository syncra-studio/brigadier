// The Mockups board's card in the thread, after the desktop's mockup/board-card.tsx: its frames, as one calm
// row: no timer, no spinners. Tapping it opens the board's sheet; the phone only reads it.
import { useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { agentOf, cardFrames, featureId, features, FRAME_STATE, frameWords, PAST_CARD, statusWords, titled } from "../../../../app/shared/board";
import { boardStatus, type Board, type BoardFrame } from "../../../../app/shared/mockup";
import type { Item } from "../../../../app/shared/thread";
import { Grid } from "../../../../app/ui/src/icons/tab";
import { thread } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color, colorOf, fontWeight, radius, space, text } from "../../theme";
import { type Picture, ThreadImage } from "../Image";
import { useThreadSession } from "../session-context";

/** An agent's tab group colour, by its name. */
export const groupColor = (name: string | undefined) => {
  try {
    return name ? colorOf(`group-${name}`) : color.mutedForeground;
  } catch {
    return color.mutedForeground;
  }
};

/** A feature of the open thread's board, live as Rust pushes it. */
function useFeature(id: string, feature: number): Board | undefined {
  return useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? features(thread.get()?.session?.board).find((each) => featureId(each) === feature) : undefined));
}

/** A frame's `shot`, `/attachment/<owner>/<id>?v=<ms>`, as the thread's pictures load one. */
export function pictureOf(f: BoardFrame): Picture | null {
  const m = f.shot ? /\/attachment\/([^/]+)\/([^?]+)(?:\?v=(\d+))?/.exec(f.shot) : null;
  return m ? { owner: m[1], attachment: m[2]!, rev: m[3] ?? "", label: f.name } : null;
}

/** One calm row: its status, then each frame's picture with its dot, name and state. */
function LiveCard({ board, onOpen }: { board: Board; onOpen: () => void }) {
  const title = titled(board, statusWords(boardStatus(board)));
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${title}, open the board`} style={s.card}>
      <View style={s.head}>
        <Grid width={15} height={15} color={color.mutedForeground} />
        <Text style={s.title} numberOfLines={1}>{title}</Text>
        <View style={s.fill} />
        <Text style={s.open}>Open</Text>
      </View>
      <View style={s.tiles}>
        {cardFrames(board).map((f) => {
          const picture = pictureOf(f);
          return (
            <View key={f.id} style={s.tile}>
              <View pointerEvents="none">{picture ? <ThreadImage {...picture} style={[s.pic, f.state === "drawing" && s.changing]} /> : <View style={[s.pic, s.stage]} />}</View>
              <View style={s.name}>
                <View style={[s.dot, { backgroundColor: groupColor(agentOf(board, f.id)?.color) }]} />
                <Text style={s.nameText} numberOfLines={1}>{f.name}</Text>
              </View>
              <Text style={[s.state, f.state === "failed" && s.failed]} numberOfLines={2}>{frameWords(board, f) || FRAME_STATE[f.state]}</Text>
            </View>
          );
        })}
      </View>
    </Pressable>
  );
}

/** A feature's card in its thread; none while the thread has no board of it. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const feature = item.feature ?? 0;
  const board = useFeature(id, feature);
  if (!board) return null;
  const onOpen = () => sheet.set({ id, kind: "board", feature });
  // Changed again further down: its card is there now, and this says where it was.
  if (item.card === "past")
    return (
      <Pressable onPress={onOpen} accessibilityRole="button" style={s.said}>
        <Text style={s.line} numberOfLines={1}>{titled(board, PAST_CARD)}</Text>
      </Pressable>
    );
  return <LiveCard board={board} onOpen={onOpen} />;
}

/** What one of the board's agents said as it ended: one quiet line, whole on a tap. */
export function BoardLineRow({ item }: { item: Extract<Item, { kind: "board_line" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={s.said}>
      <View style={[s.dot, { backgroundColor: groupColor(item.color) }]} />
      <Text style={[s.line, s.fill]} numberOfLines={open ? undefined : 1}>
        <Text style={s.nameText}>{item.name}  </Text>
        {item.text}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { marginTop: space(3), padding: space(3), gap: space(3), borderRadius: radius.surface, backgroundColor: color.fillSubtle, borderWidth: 1, borderColor: color.border },
  head: { flexDirection: "row", alignItems: "center", gap: space(2) },
  title: { ...text.sm, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  open: { ...text.sm, color: color.link },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  tiles: { flexDirection: "row", gap: space(2) },
  tile: { flex: 1, gap: space(1), minWidth: 0 },
  pic: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control },
  changing: { opacity: 0.45 },
  stage: { backgroundColor: color.mockupStage },
  name: { flexDirection: "row", alignItems: "center", gap: space(1) },
  nameText: { ...text.xs, color: color.foreground, flexShrink: 1 },
  state: { ...text.xs, color: color.quietForeground },
  dot: { width: 6, height: 6, borderRadius: 3 },
  line: { ...text.xs, color: color.quietForeground },
  failed: { color: color.destructive },
});
