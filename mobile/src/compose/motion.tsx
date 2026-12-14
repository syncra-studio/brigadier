// The desktop's motion classes the phone draws: animate-spin, shimmer and animate-pulse, animate-fade-in.
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing, type StyleProp, type TextStyle } from "react-native";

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

/** An opacity that pulses while it's in use, as the desktop's `shimmer` and `animate-pulse`, respecting Reduce Motion. */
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

/** Words that pulse while something is under way ("Optimizing context…"). */
export function Shimmer({ style, children, label }: { style?: StyleProp<TextStyle>; children: ReactNode; label?: string }) {
  return <Animated.Text numberOfLines={1} accessibilityLabel={label} style={[style, { opacity: usePulse() }]}>{children}</Animated.Text>;
}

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
