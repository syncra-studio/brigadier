// Several pictures as the desktop's grid (components/thread/pictures.tsx): a turn's own, and those that follow each other in a reply.
import { type ReactNode, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { color, fontWeight, opacity, radius, space, text } from "../theme";
import { type Picture, ThreadImage } from "./Image";

/** Narrower than this, the grid is three across. */
const NARROW = 400;

/** Equal tiles, two rows at most, the last saying how many more; a tap opens the viewer, which steps through them all. `pictures`: null for one that can't be drawn (yet), whose tile holds `other`'s. */
export function PictureGrid({ pictures, other }: { pictures: readonly (Picture | null)[]; other: (at: number) => ReactNode }) {
  const window = useWindowDimensions().width;
  const [width, setWidth] = useState(window - space(8));
  const columns = width < NARROW ? 3 : 4;
  const set = pictures.filter((each) => each !== null);
  const more = pictures.length > columns * 2 ? pictures.length - columns * 2 + 1 : 0;
  const tile = (at: number) => {
    if (at >= pictures.length) return <View key={at} style={st.place} />;
    const rest = more > 0 && at === columns * 2 - 1;
    // With its own picture missing, the next there is stands for the rest, so they still open.
    const picture = pictures[at] ?? (rest ? pictures.slice(at).find(Boolean) : null);
    return (
      <View key={at} style={[st.place, st.tile]}>
        {picture ? (
          <View style={[st.fill, rest && { opacity: opacity.pickerDim }]}>
            <ThreadImage {...picture} label={rest ? `${more} more images` : picture.label} set={set} style={st.image} />
          </View>
        ) : (
          <View style={st.other}>{other(at)}</View>
        )}
        {rest && picture ? (
          <View style={[StyleSheet.absoluteFill, st.more]} pointerEvents="none">
            <Text style={st.count}>+{more} more</Text>
          </View>
        ) : null}
      </View>
    );
  };
  return (
    <View style={st.grid} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      {[0, columns].filter((from) => from < pictures.length).map((from) => (
        <View key={from} style={st.row}>{Array.from({ length: columns }, (_, at) => tile(from + at))}</View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  grid: { width: "100%", maxWidth: space(120), gap: space(2) },
  row: { flexDirection: "row", gap: space(2) },
  place: { flex: 1, aspectRatio: 1 },
  tile: { borderRadius: radius.surface, overflow: "hidden", backgroundColor: color.fill },
  fill: { flex: 1 },
  image: { width: "100%", height: "100%" },
  other: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(2), gap: space(1) },
  more: { alignItems: "center", justifyContent: "center" },
  count: { ...text.sm, fontWeight: fontWeight.medium, color: color.chatForeground },
});
