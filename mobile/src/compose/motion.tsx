// The desktop's motion classes the phone draws: animate-spin, shimmer and animate-pulse, animate-fade-in.
import Masked from "@react-native-masked-view/masked-view";
import { type ComponentType, type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewProps } from "react-native";
import Reanimated, { cancelAnimation, Easing as Ease, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { color } from "../theme";

// Shared Reduce Motion store (one native bridge query + listener for the app lifetime).
let stillNow = false;
let stillWatching = false;
const stillListeners = new Set<() => void>();
const setStillNow = (v: boolean) => {
  if (v === stillNow) return;
  stillNow = v;
  stillListeners.forEach((fn) => fn());
};
void AccessibilityInfo.isReduceMotionEnabled().then(setStillNow).catch(() => {});
function subscribeStill(cb: () => void) {
  stillListeners.add(cb);
  if (!stillWatching) {
    stillWatching = true;
    AccessibilityInfo.addEventListener("reduceMotionChanged", setStillNow);
  }
  return () => void stillListeners.delete(cb);
}
export function useStill() {
  return useSyncExternalStore(subscribeStill, () => stillNow);
}

/** Turns its icon once a second, as the desktop's `animate-spin` (a Spinner's), respecting Reduce Motion. */
export function Spin({ children }: { children: ReactNode }) {
  const still = useStill();
  const turn = useRef(new Animated.Value(0)).current;
  const rotate = useMemo(() => turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }), [turn]);
  useEffect(() => {
    if (still) {
      turn.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [still, turn]);
  return <Animated.View style={still ? undefined : { transform: [{ rotate }] }}>{children}</Animated.View>;
}

/** An opacity that pulses while it's in use, as the desktop's `animate-pulse`, respecting Reduce Motion. */
export function usePulse() {
  const still = useStill();
  const glow = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) {
      glow.setValue(1);
      return;
    }
    const loop = Animated.loop(Animated.sequence([Animated.timing(glow, { toValue: 0.4, duration: 700, useNativeDriver: true }), Animated.timing(glow, { toValue: 1, duration: 700, useNativeDriver: true })]));
    loop.start();
    return () => loop.stop();
  }, [still, glow]);
  return glow;
}

// Its own types don't fit this React Native's.
export const MaskedView = Masked as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

/**
 * Words something is under way behind ("Optimizing context…"), as the desktop's `shimmer`: a band of light crosses them
 * in a second as they come and again every four. Still under Reduce Motion.
 */
export function Shimmer({ style, children, label }: { style?: StyleProp<TextStyle>; children: ReactNode; label?: string }) {
  const still = useStill();
  const [width, setWidth] = useState(0);
  const at = useSharedValue(0);
  const sweeps = !still && width > 0;
  useEffect(() => {
    if (!sweeps) return;
    at.value = 0;
    at.value = withRepeat(withSequence(withTiming(1, { duration: 1000, easing: Ease.linear }), withDelay(3000, withTiming(0, { duration: 0 }))), -1);
    return () => cancelAnimation(at);
  }, [sweeps, at]);
  // Half as wide as the words, from just before them to past their end.
  const band = useAnimatedStyle(() => ({ transform: [{ translateX: (at.value * 1.75 - 0.5) * width }] }));
  return (
    <View style={sh.box} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Text numberOfLines={1} accessibilityLabel={label} style={style}>{children}</Text>
      {sweeps ? (
        <MaskedView pointerEvents="none" accessibilityElementsHidden style={StyleSheet.absoluteFill} maskElement={<Text numberOfLines={1} style={style}><Text style={sh.mask}>{children}</Text></Text>}>
          <Reanimated.View style={[sh.band, band]} />
        </MaskedView>
      ) : null}
    </View>
  );
}
const sh = StyleSheet.create({
  box: { flexShrink: 1 },
  mask: { color: color.foreground },
  band: { width: "50%", height: "100%", experimental_backgroundImage: `linear-gradient(to right, transparent, ${color.foreground} 40%, ${color.foreground} 60%, transparent)` },
});

/** Fades in once as it comes, as the desktop's `animate-fade-in`, instant under Reduce Motion. */
export function FadeIn({ children }: { children: ReactNode }) {
  const still = useStill();
  const shown = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    if (still) shown.setValue(1);
    else Animated.timing(shown, { toValue: 1, duration: 150, useNativeDriver: true }).start();
  }, [still, shown]);
  return <Animated.View style={{ opacity: shown }}>{children}</Animated.View>;
}
