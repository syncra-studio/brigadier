// The list inside a sheet: rows on the kit's card, a quiet 13 pt heading over it,
// grey 15 pt details; the link-blue ‹ way back.
import { type ComponentType, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChevronRight, type IconProps } from "../../../app/ui/src/icons";
import { haptic } from "../haptics";
import { color, touch } from "../theme";
import { Card as KitCard } from "../kit";

/** A row's grey desktop icon; a list row's grey ›. */
export const icon = (Icon: ComponentType<IconProps>, tint: string = color.mutedForeground) => <Icon width={17} height={17} color={tint} />;
export const chevron = <ChevronRight width={13} height={13} color={color.mutedForeground} />;

export const group = StyleSheet.create({
  // The sheet's gap less, so the heading sits on its card.
  heading: { fontSize: 13, color: color.quietForeground, paddingHorizontal: 4, marginBottom: -10 },
  detail: { fontSize: 15, color: color.mutedForeground },
  empty: { fontSize: 15, color: color.mutedForeground, paddingVertical: 32, textAlign: "center" },
  back: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: touch, gap: 4, flexShrink: 1 },
  backText: { fontSize: 17, color: color.link, flexShrink: 1 },
});

/** A card of rows, an inset hairline between each clear of the icon's slot: the kit's card [D81 D85 D90]. */
export const Card = ({ children }: { children: ReactNode }) => <KitCard inset={52}>{children}</KitCard>;

/** One row: its icon in a fixed slot, its title over one grey line, what ends it (a value, ›, a switch, a check). */
export function ListRow({ icon, title, line, end, tone, label, disabled, tap = "soft", onPress }: { icon?: ReactNode; title: string; line?: string; end?: ReactNode; tone?: string; label?: string; disabled?: boolean; tap?: "soft" | "light" | "select" | false; onPress?: () => void }) {
  const body = (
    <>
      {icon !== undefined ? <View style={list.icon}>{icon}</View> : null}
      <View style={list.words}>
        <Text style={[list.title, tone !== undefined && { color: tone }]} numberOfLines={1}>{title}</Text>
        {line ? <Text style={[list.line, tone !== undefined && { color: tone }]} numberOfLines={2}>{line}</Text> : null}
      </View>
      {end}
    </>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={label ?? title} accessibilityState={{ disabled }} disabled={disabled} onPress={() => (tap !== false && haptic[tap](), onPress())} style={({ pressed }) => [list.row, pressed && { backgroundColor: color.fill }, disabled && { opacity: 0.4 }]}>{body}</Pressable>
  ) : (
    <View accessibilityLabel={label ?? title} style={list.row}>{body}</View>
  );
}

const list = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10 },
  icon: { width: 24, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 17, color: color.foreground },
  line: { fontSize: 13, color: color.mutedForeground },
});
