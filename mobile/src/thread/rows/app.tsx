// A tool's own page in the chat, as the desktop's thread/app-card.tsx, by its name and its result's words: the page
// itself runs on the computer alone.
import { StyleSheet, Text, View } from "react-native";
import { APP_WORDS as A, type AppCard } from "../../../../app/shared/app-card";
import { color, fontWeight, space } from "../../theme";
import { Live, s } from "./parts";

export function AppRow({ item }: { item: AppCard }) {
  if (item.failed) return <Text accessibilityLiveRegion="polite" style={s.row}>{A.failed(item.title)}</Text>;
  if (!item.shown) return <Live>{A.opening(item.title)}</Live>;
  return (
    <View style={a.box}>
      <Text accessibilityRole="header" style={a.title}>{item.title}</Text>
      {item.text ? <Text style={s.row} numberOfLines={8}>{item.text}</Text> : null}
      <Text style={s.small}>{A.onMac}</Text>
    </View>
  );
}

const a = StyleSheet.create({
  box: { paddingVertical: space(1.5), gap: space(2) },
  // As a reply's own third heading (Markdown.tsx).
  title: { fontSize: 17 * 1.125, lineHeight: 17 * 1.125 * 1.5556, fontWeight: fontWeight.semibold, color: color.chatForeground },
});
