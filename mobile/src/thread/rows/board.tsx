// The Mockups board's cards in the thread, after the desktop's mockup/board-card.tsx: the live card (its frames, as
// one calm row: no timer, no spinners) and the review card. Tapping either opens the board's sheet; the phone only reads it.
import { useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { agentOf, FRAME_STATE, header, REVIEW_TITLE, reviewLine, roleOf } from "../../../../app/shared/board";
import type { Board, BoardFrame } from "../../../../app/shared/mockup";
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

/** The open thread's board, live as Rust pushes it. */
export function useBoard(id: string): Board | null {
  return useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? (thread.get()?.session?.board ?? null) : null));
}

/** A frame's `shot`, `/attachment/<owner>/<id>?v=<ms>`, as the thread's pictures load one. */
export function pictureOf(f: BoardFrame): Picture | null {
  const m = f.shot ? /\/attachment\/([^/]+)\/([^?]+)(?:\?v=(\d+))?/.exec(f.shot) : null;
  return m ? { owner: m[1], attachment: m[2]!, rev: m[3] ?? "", label: f.name } : null;
}

/** One calm row: the phase and its count, then each frame's picture with its dot, name and state. */
function LiveCard({ board, onOpen }: { board: Board; onOpen: () => void }) {
  const [title, count] = header(board);
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${title}, open the board`} style={s.card}>
      <View style={s.head}>
        <Grid width={15} height={15} color={color.mutedForeground} />
        <Text style={s.title} numberOfLines={1}>{title}</Text>
        {count ? <Text style={s.count} numberOfLines={1}>{count}</Text> : null}
        <View style={s.fill} />
        <Text style={s.open}>Open</Text>
      </View>
      <View style={s.tiles}>
        {board.frames.map((f) => {
          const picture = pictureOf(f);
          const dim = board.picked && f.kind === "direction" && f.id !== board.picked;
          return (
            <View key={f.id} style={[s.tile, dim ? s.dim : null]}>
              <View pointerEvents="none">{picture ? <ThreadImage {...picture} style={s.pic} /> : <View style={[s.pic, s.stage]} />}</View>
              <View style={s.name}>
                <View style={[s.dot, { backgroundColor: groupColor(agentOf(board, f.id)?.color) }]} />
                <Text style={s.nameText} numberOfLines={1}>{f.name}</Text>
              </View>
              <Text style={[s.state, f.state === "failed" && s.failed]} numberOfLines={1}>{FRAME_STATE[f.state]}</Text>
            </View>
          );
        })}
      </View>
    </Pressable>
  );
}

function ReviewCard({ board, onOpen }: { board: Board; onOpen: () => void }) {
  const finished = board.phase === "shipped";
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${REVIEW_TITLE}, open the board`} style={[s.card, s.row]}>
      <View style={[s.dotLg, { backgroundColor: groupColor(roleOf(board, "reviewer")?.color) }]} />
      <View style={s.fill}>
        <Text style={s.title}>{REVIEW_TITLE}</Text>
        <Text style={s.line}>{reviewLine(board)}</Text>
      </View>
      <Text style={s.open}>{finished ? "Finished" : "Open"}</Text>
    </Pressable>
  );
}

/** A board's card in its thread; none while the thread has no board. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const board = useBoard(id);
  if (!board) return null;
  const onOpen = () => sheet.set({ id, kind: "board" });
  return item.card === "live" ? <LiveCard board={board} onOpen={onOpen} /> : <ReviewCard board={board} onOpen={onOpen} />;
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
  row: { flexDirection: "row", alignItems: "center", gap: space(3) },
  head: { flexDirection: "row", alignItems: "center", gap: space(2) },
  title: { ...text.sm, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  count: { ...text.xs, color: color.quietForeground, flexShrink: 1 },
  open: { ...text.sm, color: color.link },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  tiles: { flexDirection: "row", gap: space(2) },
  tile: { flex: 1, gap: space(1), minWidth: 0 },
  pic: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control },
  stage: { backgroundColor: color.mockupStage },
  dim: { opacity: 0.35 },
  name: { flexDirection: "row", alignItems: "center", gap: space(1) },
  nameText: { ...text.xs, color: color.foreground, flexShrink: 1 },
  state: { ...text.xs, color: color.quietForeground },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotLg: { width: 8, height: 8, borderRadius: 4 },
  line: { ...text.xs, color: color.quietForeground },
  failed: { color: color.destructive },
});
