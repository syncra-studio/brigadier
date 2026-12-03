// The phone's loader [phone-polish D39]: the Brigadier mark on the app background where the launch screen leaves off, moving gently
// until the list has something to show; small beside "Connecting…" while a computer comes back. Two looks: Breathe
// (the mark swells and fades a little) and Ring (a thin arc turns around it). In a debug build a tap on the big one
// switches them. With Reduce Motion on, it stays still.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, ActivityIndicator, type ActivityIndicatorProps, Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { store } from "../../app/shared/store";
import { BrigadierMark } from "../../app/ui/src/onboarding/mark";
import { color, space } from "./theme";
import { Shimmer } from "./compose/motion";

export const loaderLook = store<"breathe" | "ring">("breathe");
/** Home waits on its computer: the big loader covers the whole app, as the launch screen left it [D20]. */
export const covering = store(false);

function useStill() {
  const [still, setStill] = useState(true);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setStill);
    const changed = AccessibilityInfo.addEventListener("reduceMotionChanged", setStill);
    return () => changed.remove();
  }, []);
  return still;
}

/** The mark, moving in the picked look; `size` its side. */
export function Mark({ size }: { size: number }) {
  const look = useSyncExternalStore(loaderLook.subscribe, loaderLook.get);
  const still = useStill();
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    t.setValue(0);
    const loop = look === "ring"
      ? Animated.loop(Animated.timing(t, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }))
      : Animated.loop(Animated.sequence([Animated.timing(t, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true }), Animated.timing(t, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true })]));
    loop.start();
    return () => loop.stop();
  }, [look, still]);
  const ring = size * 1.6;
  const mark = <BrigadierMark width={size} height={size} color={color.foreground} />;
  if (look === "breathe")
    return <Animated.View style={{ opacity: still ? 1 : t.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] }), transform: [{ scale: still ? 1 : t.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] }) }] }}>{mark}</Animated.View>;
  return (
    <View style={{ width: ring, height: ring, alignItems: "center", justifyContent: "center" }}>
      {mark}
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: t.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }]}>
        <Svg width={ring} height={ring}>
          {/* A quarter of a thin circle, faint, as iOS's own spinners are calm. */}
          <Circle cx={ring / 2} cy={ring / 2} r={ring / 2 - 2} stroke={color.mutedForeground} strokeWidth={2} strokeLinecap="round" fill="none" strokeDasharray={`${(Math.PI * (ring - 4)) / 4} ${Math.PI * (ring - 4)}`} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** The big loader, filling what it is in: the mark, and what it waits for under it. */
export function Loader({ words }: { words?: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={words ?? "Loading"} style={st.fill}>
      <Pressable disabled={!__DEV__} onPress={() => loaderLook.set(loaderLook.get() === "breathe" ? "ring" : "breathe")} style={st.markBox}>
        <Mark size={56} />
      </Pressable>
      {words && <Shimmer style={st.words}>{words}</Shimmer>}
    </View>
  );
}

/** The small one, beside its words, while a computer comes back. */
export const Connecting = ({ words }: { words: string }) => (
  <View style={st.small}>
    <Mark size={14} />
    <Text style={st.smallWords}>{words}</Text>
  </View>
);

/** One in-place wait, with a still indicator under Reduce Motion. */
export function Spinning({ words, style, ...props }: ActivityIndicatorProps & { words?: string }) {
  const still = useStill();
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={words ?? props.accessibilityLabel ?? "Loading"} style={[st.spinning, style]}>
      <ActivityIndicator color={color.mutedForeground} {...props} animating={!still} hidesWhenStopped={false} />
      {words && <Text style={st.smallWords}>{words}</Text>}
    </View>
  );
}

/** Quiet placeholder rows; no shimmer, including under Reduce Motion. */
export function Skeleton({ rows = 4, words = "Loading" }: { rows?: number; words?: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={words} pointerEvents="none" style={st.skeleton}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={st.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[st.bar, { width: i % 2 ? "55%" : "70%" }]} />
          <View style={[st.bar, st.short]} />
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  // The same background as the native splash, even before navigation mounts.
  fill: { backgroundColor: color.background, flex: 1, alignItems: "center", justifyContent: "center" },
  markBox: { height: 100, alignItems: "center", justifyContent: "center" },
  skeleton: { alignSelf: "stretch", padding: space(4), gap: space(6) },
  bars: { gap: space(2) },
  bar: { height: space(3), borderRadius: space(1), backgroundColor: color.fillHover },
  short: { width: "35%", height: space(2), backgroundColor: color.fill },
  words: { position: "absolute", top: "50%", marginTop: 70, fontSize: 15, color: color.mutedForeground },
  spinning: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(2) },
  small: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 6 },
  smallWords: { fontSize: 13, color: color.mutedForeground },
});
