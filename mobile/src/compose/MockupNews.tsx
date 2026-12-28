// On the composer's rail, what the user would miss of the newest round of designs, or of a build, while its cards are out
// of view, as the desktop's mockup/news.tsx.
import { useMemo, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { featureId } from "../../../app/shared/board";
import type { Board } from "../../../app/shared/mockup";
import { hasLook, type News, newsOfAll, newsWords, works } from "../../../app/shared/rounds";
import { ExclamationMarkCircle, SidebarSpinner } from "../../../app/ui/src/icons";
import { Stop } from "../../../app/ui/src/icons/thread";
import { DialogButton } from "../Button";
import { ROW_TEXT } from "../mac/Computer";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { useSight } from "../thread/design";
import { openRound, Since, Still, useCapped, useRoundDesigns } from "../thread/rows/board";
import { useWorkers } from "../workers/Workers";
import { Shimmer, Spin } from "./motion";

type Shown = { board: Board; news: News; /** The chat has other sets. */ several: boolean };

/** Session `id`'s news of its designs, each set's own, what's made now before what's done; none of a set whose cards are in view. */
export function useMockupNews(id: string): Shown[] {
  const board = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session?.board : undefined));
  const workers = useWorkers(id);
  const all = useMemo(() => newsOfAll(board, workers), [board, workers]);
  const sight = useSight(id);
  return sight ? all.flatMap(({ board, news }) => (news && !sight.has(`${featureId(board)}:${news.round}`) ? [{ board, news, several: all.length > 1 }] : [])) : [];
}

export function MockupNews({ id, board, news, several }: Shown & { id: string }) {
  const { round, now } = news;
  const designs = useRoundDesigns(board, round);
  const capped = useCapped();
  const seen = designs.filter(({ frame }) => hasLook(frame));
  const working = works(news);
  const doing = designs.find(({ is }) => is === "building");
  const at = doing?.at ?? board.rounds?.find((each) => each.round === round)?.at;
  const { title, rest } = newsWords(board, news, designs, several);
  return (
    <View accessibilityLabel={several ? `Mockups, ${board.title}` : "Mockups"} style={s.row}>
      {working ? <Spin><SidebarSpinner width={14} height={14} color={color.foreground} /></Spin> : seen.length > 0 ? (
        <View style={s.looks}>{seen.slice(0, 3).map((design, at) => <View key={design.frame.id} style={[s.look, at > 0 && s.behind]}><Still small design={design} /></View>)}</View>
      ) : now === "failed" ? <ExclamationMarkCircle width={16} height={16} color={color.destructive} /> : <Stop width={16} height={16} color={color.mutedForeground} />}
      <View style={s.said}>
        <View style={s.phrase}>
          {working ? <Shimmer style={[s.words, capped(text.label)]}>{title}</Shimmer> : <Text style={[s.words, now === "ready" && s.ready]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{title}</Text>}
          {rest ? <Text style={working ? s.count : [s.words, s.whole, now === "ready" && s.ready]} maxFontSizeMultiplier={ROW_TEXT}>{rest}</Text> : null}
        </View>
        {now === "ready" ? <View style={s.new} /> : null}
        {now === "drawing" && designs.length > 1 ? <Text style={s.count} maxFontSizeMultiplier={ROW_TEXT}>{`${seen.length} of ${designs.length}`}</Text> : null}
        {working && at ? <Since at={at} /> : null}
      </View>
      <DialogButton size="sm" variant={now === "ready" ? "default" : "ghost"} silent title={now === "ready" ? (designs.length === 1 ? "See it" : "See them") : "Open"} onPress={() => openRound(id, board, round, doing?.frame.id)} />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(2), paddingLeft: space(3), paddingRight: space(2), paddingVertical: space(1.5), minHeight: 38 },
  looks: { flexDirection: "row" },
  look: { width: 44, height: 28, overflow: "hidden", borderRadius: radius.sm, backgroundColor: color.card, boxShadow: `0 0 0 2px ${color.card}` },
  behind: { marginLeft: -20 },
  said: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1.5) },
  phrase: { flexShrink: 1, flexDirection: "row", gap: space(1) },
  whole: { flexShrink: 0 },
  words: { ...text.label, color: color.foreground, flexShrink: 1 },
  ready: { fontWeight: fontWeight.medium },
  new: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.link },
  count: { ...text.label, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
});
