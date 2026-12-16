// The sessions list's fold motion: rows slide and fade as a folder or section opens and shuts, its chevron turns and its
// icon lifts, all on one native spring and still under Reduce Motion. RN's LayoutAnimation does nothing on iOS here
// (Fabric), so the list's cells carry Reanimated layout transitions instead, as Reanimated's own FlatList does.
import { createElement, type ReactNode, useEffect } from "react";
import type { StyleProp, ViewStyle, LayoutChangeEvent } from "react-native";
import Reanimated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useStill } from "../compose/motion";

const SPRING = { duration: 280, dampingRatio: 0.84 };
const SLIDE = LinearTransition.springify().duration(SPRING.duration).dampingRatio(SPRING.dampingRatio);
const SHOW = FadeIn.duration(180);
const HIDE = FadeOut.duration(140);

/** A list cell that slides to its new place, and fades in and out, as the rows above it fold. */
export const FoldCell = ({ children, style, onLayout }: { children: ReactNode; style?: StyleProp<ViewStyle>; onLayout?: (event: LayoutChangeEvent) => void }) =>
  createElement(Reanimated.View, { layout: SLIDE, entering: SHOW, exiting: HIDE, style, onLayout }, children);

/** 1 while open, 0 while shut, sprung between them, or at once under Reduce Motion. */
function useOpen(open: boolean) {
  const still = useStill();
  const at = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    at.value = still ? (open ? 1 : 0) : withSpring(open ? 1 : 0, SPRING);
  }, [open, still]);
  return at;
}

/** A chevron pointing down, turned a quarter to the right while shut. */
export function Turn({ open, children }: { open: boolean; children: ReactNode }) {
  const at = useOpen(open);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${(at.value - 1) * 90}deg` }] }));
  return createElement(Reanimated.View, { style }, children);
}

/** A folder's icon, lifted and tilted a little while open. */
export function Tilt({ open, children }: { open: boolean; children: ReactNode }) {
  const at = useOpen(open);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 + at.value * 0.08 }, { rotate: `${at.value * -6}deg` }] }));
  return createElement(Reanimated.View, { style }, children);
}
