import { createContext, type ReactNode, useContext, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { color, fontWeight, space, text } from "../../theme";
import { s } from "../rows/parts";

/** Where a widget's part is drawn, as the desktop's a2ui/block.tsx: on the page as the reply's own, under a title there, or in the box of one that asks something. */
export const Place = createContext<"reply" | "titled" | "box">("reply");

export function Heading({ title }: { title: string }) {
  return <Text accessibilityRole="header" style={useContext(Place) === "reply" ? b.reply : b.heading}>{title}</Text>;
}

/** A title and its muted line. */
export const Head = ({ title, subtitle }: { title?: string; subtitle?: string }) => title || subtitle ? (
  <View style={{ gap: space(0.5) }}>
    {title ? <Heading title={title} /> : null}
    {subtitle ? <Text style={s.small}>{subtitle}</Text> : null}
  </View>
) : null;

/** A widget that shows something: its title as the reply's own heading, a muted line, then what it holds, on the page itself. */
export function Block({ title, subtitle, children }: { title?: string; subtitle?: string; children: ReactNode }) {
  const place = useContext(Place);
  return (
    <View style={{ width: "100%", gap: space(place === "box" ? 3 : 4) }}>
      <Head title={title} subtitle={subtitle} />
      <Place value={title && place === "reply" ? "titled" : place}>{children}</Place>
    </View>
  );
}

/** The width a table or chart has, the thread's own until it's measured. */
export function useRoom(): [number, (event: LayoutChangeEvent) => void] {
  const { width } = useWindowDimensions();
  const [room, setRoom] = useState(width - space(8));
  return [room, (event) => setRoom(Math.floor(event.nativeEvent.layout.width))];
}

/** From this text size on, what stood side by side goes one under the other. */
export const LARGE = 1.3;

/** Full-width letters, about twice as wide as the rest. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/gu;

/** About how wide words are on one line; a little over, so what is given this much never wraps. */
export const textWidth = (words: string, size: number) => Math.ceil((words.length + (words.match(WIDE)?.length ?? 0)) * size * 0.62) + 2;

export const b = StyleSheet.create({
  // As a reply's own third heading (Markdown.tsx).
  reply: { fontSize: 17 * 1.125, lineHeight: 17 * 1.125 * 1.5556, fontWeight: fontWeight.semibold, color: color.chatForeground },
  heading: { ...text.base, fontWeight: fontWeight.medium, color: color.foreground },
  words: { fontSize: 15, lineHeight: 20, color: color.chatForeground },
  figures: { fontVariant: ["tabular-nums"] },
});
