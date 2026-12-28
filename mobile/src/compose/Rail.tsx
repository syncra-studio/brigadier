// The composer rail's items in the desktop's order (session/composer.tsx): Live work, news of the mockups, the night, the queue,
// then that the night starts once its questions are answered; the question and the approval waiting take the composer
// card's place, so nothing covers them [D104 D109 D133]; a collapsed card stays within reach above it.
import type { ReactNode } from "react";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { featureId } from "../../../app/shared/board";
import { NIGHT_WORDS } from "../../../app/shared/session/composer";
import type { PendingApproval, PendingQuestion } from "../../../app/shared/cards";
import { Glass } from "../Glass";
import { type Night, OvernightStrip } from "../powers/Overnight";
import { color, space } from "../theme";
import { CardSurface, useWaiting } from "../thread/Cards";
import { LiveWork, useLiveWork } from "./Live";
import { MockupNews, useMockupNews } from "./MockupNews";
import { st } from "./parts";

type Waits = { approvals?: PendingApproval[]; questions?: PendingQuestion[] } | null | undefined;

/**
 * `queue`: the queue card, when it has anything. `cards`: the question or approval waiting, for
 * the composer card's place; `cap`, the column's most height then, so a card never runs under the bar or the keyboard:
 * past the room between them it scrolls inside [D133].
 */
export function useRail({ id, session, night, connected, queue, bar = 52 }: { id: string; bar?: number; session: Waits; night: Night; connected: boolean; queue: ReactNode }) {
  const { question, approval, bars, asking } = useWaiting(id, session?.approvals, session?.questions);
  const workers = useLiveWork(id);
  const news = useMockupNews(id);
  const rail = [
    ...bars,
    workers.length > 0 ? <LiveWork key="workers" id={id} workers={workers} /> : null,
    ...news.map((each) => <MockupNews key={`mockups${featureId(each.board)}`} id={id} {...each} />),
    night.now?.state === "night" ? <OvernightStrip key="night" night={night} connected={connected} /> : null,
    queue,
    night.now?.state === "asking" && asking ? <Text key="starts" style={{ fontSize: 13, color: color.mutedForeground, paddingHorizontal: space(4), paddingVertical: space(2) }}>{NIGHT_WORDS.starts}</Text> : null,
  ].filter(Boolean);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The keyboard lifts the composer by its height less Thread's useLift; the bar is below the inset.
  const keyboard = useKeyboardState((now) => (now.isVisible ? now.height - Math.max(0, insets.bottom - 8) : 0));
  const available = Math.max(0, height - insets.top - bar - keyboard - 12);
  const cardCap = keyboard ? available : Math.min(available, Math.round(height * 0.72));
  const cards = question || approval ? <CardSurface maxHeight={cardCap}>{question ?? approval}</CardSurface> : null;
  return { rail, cards, cap: cards ? { maxHeight: available } : undefined };
}

/** The rail above the composer. With a card in its place, it takes a quarter of the room and scrolls. */
export function RailCard({ items, cap }: { items: ReactNode[]; cap?: { maxHeight: number } }) {
  const rows = items.map((item, at) => <View key={at} style={at > 0 && st.ruled}>{item}</View>);
  return (
    <Glass style={st.rail}>
      {cap ? <ScrollView style={{ maxHeight: cap.maxHeight * 0.25 }} keyboardShouldPersistTaps="handled" alwaysBounceVertical={false}>{rows}</ScrollView> : rows}
    </Glass>
  );
}
