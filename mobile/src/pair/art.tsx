import { createContext, type ComponentType, type ReactNode, useContext, useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Reanimated, { Easing, useAnimatedProps, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Circle, G, Path, Rect } from "react-native-svg";
import type { IconProps } from "../../../app/ui/src/icons";
import { Glass } from "../Glass";
import { color, space } from "../theme";

/** The pairing steps shown in a sheet over the paired computers (its own top), or as the whole screen. */
export const Sheeted = createContext(false);

/** Space the steps keep clear at the top and bottom: the status bar's, or a sheet's few points. */
export function useEdges() {
  const insets = useSafeAreaInsets();
  return { top: useContext(Sheeted) ? space(3) : insets.top, bottom: Math.max(insets.bottom, space(4)) };
}

const INK = color.foreground;
const DrawnCircle = Reanimated.createAnimatedComponent(Circle);
const DrawnPath = Reanimated.createAnimatedComponent(Path);
// The ring's and the tick's lengths, drawn in one after the other.
const RING = 2 * Math.PI * 14;
const TICK = 19;

/** Paired's check on the phone, drawing itself in (still with Reduce Motion: Reanimated skips to the end). */
function Check() {
  const drawn = useSharedValue(0);
  useEffect(() => void (drawn.value = withTiming(1, { duration: 700, easing: Easing.out(Easing.cubic) })), []);
  const ring = useAnimatedProps(() => ({ strokeDashoffset: RING * (1 - Math.min(1, drawn.value * 1.6)) }));
  const tick = useAnimatedProps(() => ({ strokeDashoffset: TICK * (1 - Math.max(0, drawn.value * 2.5 - 1.5)) }));
  return (
    <>
      <DrawnCircle cx={45} cy={74} r={14} stroke={color.success} strokeDasharray={RING} animatedProps={ring} />
      <DrawnPath d="M39 74l4.5 4.5L52 70" stroke={color.success} strokeDasharray={TICK} animatedProps={tick} />
    </>
  );
}

/** The line-art of this iPhone and the computer: remote ("remote"), the code between them ("qr"), or paired ("ok") [D105]. */
export function Art({ mode = "qr", width = 250 }: { mode?: "remote" | "qr" | "ok"; width?: number }) {
  return (
    <Svg width={width} height={(width * 140) / 250} viewBox="0 0 250 140" fill="none" stroke={INK} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
      <Rect x={14} y={18} width={62} height={112} rx={14} />
      <Rect x={34} y={24} width={22} height={6} rx={3} fill={INK} stroke="none" />
      {mode === "remote" ? (
        <>
          <Rect x={26} y={48} width={38} height={14} rx={7} />
          <Rect x={26} y={70} width={28} height={10} rx={5} fill={INK} stroke="none" />
          <Path d="M28 96h24" />
          <Path d="M142 16v84M116 34h14M116 46h12M116 58h14M158 36h56M158 50h44M158 64h50" />
        </>
      ) : mode === "qr" ? (
        <>
          <Rect x={27} y={56} width={36} height={36} rx={6} strokeDasharray="9 18" strokeDashoffset={4} />
          <Circle cx={45} cy={74} r={5} fill={INK} stroke="none" />
          <G transform="translate(150 32)" stroke="none" fill={INK}>
            <Rect width={14} height={14} rx={3} />
            <Rect x={26} width={14} height={14} rx={3} />
            <Rect y={26} width={14} height={14} rx={3} />
            <Rect x={20} y={20} width={6} height={6} />
            <Rect x={30} y={28} width={8} height={6} />
            <Rect x={18} y={32} width={6} height={8} />
          </G>
        </>
      ) : (
        <>
          <Check />
          <Circle cx={170} cy={58} r={12} fill={INK} stroke="none" />
        </>
      )}
      <Rect x={104} y={14} width={132} height={88} rx={10} />
      <Path d="M152 102v16M188 102v16M140 120h60" />
      <Path d="M84 74h12" strokeDasharray="2 7" />
    </Svg>
  );
}

/** A round glass button over the step, as iOS 26's bar buttons: an icon or a "?". */
export function Round({ Icon, label, onPress }: { Icon?: ComponentType<IconProps>; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress}>
      <Glass interactive style={s.round}>
        {Icon ? <Icon width={18} height={18} color={color.foreground} /> : <Text style={s.mark}>?</Text>}
      </Glass>
    </Pressable>
  );
}

/** The step's top: a button each side and the title between, over the page. */
export function Bar({ left, title, right }: { left?: ReactNode; title?: string; right?: ReactNode }) {
  const { top } = useEdges();
  return (
    <View style={[s.bar, { top: top + space(2) }]} pointerEvents="box-none">
      <View style={s.side}>{left}</View>
      <Text accessibilityRole="header" numberOfLines={1} style={s.title}>{title}</Text>
      <View style={[s.side, { alignItems: "flex-end" }]}>{right}</View>
    </View>
  );
}

export const BAR = 44;

const s = StyleSheet.create({
  round: { width: BAR, height: BAR, borderRadius: BAR / 2, alignItems: "center", justifyContent: "center" },
  mark: { fontSize: 19, fontWeight: "600", color: color.foreground },
  bar: { position: "absolute", left: space(4), right: space(4), zIndex: 2, height: BAR, flexDirection: "row", alignItems: "center" },
  side: { width: BAR + space(2) },
  title: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: "600", color: color.foreground },
});
