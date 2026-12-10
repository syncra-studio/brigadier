// The composer footer's pills, as the desktop's composer.tsx ComposerPill: muted words and an icon on a
// capsule that fills only while pressed or open, 28 tall with a reach a finger can hit.
import type { ReactNode } from "react";
import { Pressable, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import { haptic } from "../haptics";
import { color, spacing, opacity, touch } from "../theme";

export function Pill({ label, open, disabled, selected, style, onPress, children }: { label: string; open?: boolean; disabled?: boolean; selected?: boolean; style?: StyleProp<ViewStyle>; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected, expanded: open }}
      disabled={disabled}
      onPress={() => (haptic.soft(), onPress())}
      hitSlop={{ top: (touch - spacing.controlSm) / 2, bottom: (touch - spacing.controlSm) / 2, left: 2, right: 2 }}
      style={({ pressed }) => [st.pill, (pressed || open) && { backgroundColor: color.fill }, style, disabled && { opacity: opacity.disabled }]}
    >
      {children}
    </Pressable>
  );
}

/** A pill filled and round as + and the mic beside it: the model's [D76]. */
export const filled = { height: 36, paddingHorizontal: 12, backgroundColor: color.fill } as const;

const st = StyleSheet.create({
  pill: { height: spacing.controlSm, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 999, paddingHorizontal: 6, flexShrink: 1, minWidth: 0 },
});
