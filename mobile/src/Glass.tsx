// A floating surface: iOS 26's Liquid Glass; before iOS 26 the blur the sheets use (expo-blur, D109); with Reduce
// Transparency on, solid (D114). expo-glass-effect doesn't fall back by itself under Reduce Transparency.
import { BlurView } from "expo-blur";
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useReduceTransparency } from "./sheets/Sheet";
export { useUnderSheet } from "./sheets/Sheet";
import { color, space, touch } from "./theme";

export const glass = isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/** Below the floating header, clear of search, the keyboard and the composer. */
export function ToastLayer({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView edges={["top", "left", "right"]} pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: space(4), paddingTop: touch + space(4), gap: space(2) }}>
      {children}
    </SafeAreaView>
  );
}

export function Glass({ style, interactive, children }: { style?: StyleProp<ViewStyle>; interactive?: boolean; children?: ReactNode }) {
  if (useReduceTransparency()) return <View style={[style, { backgroundColor: color.composer }]}>{children}</View>;
  if (glass) return <GlassView style={style} glassEffectStyle="regular" isInteractive={interactive}>{children}</GlassView>;
  return <BlurView intensity={100} tint="systemThinMaterialDark" style={[style, { overflow: "hidden" }]}>{children}</BlurView>;
}
