// The drawer's computer rows, all one 58 pt height [D126 D135 V1]: art, name, live line and ⋯; the picked one ringed.
// The computer in front grows by one line, its Usage and Keep awake (`grown`). ⋯ or a touch and hold offers Try again
// and Forget.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Button as UIButton, ContextMenu, Host, Image as UIImage, Menu, RNHostView } from "../menu";
import Svg, { Path, Rect } from "react-native-svg";
import { DeskLabel } from "../desk";
import { haptic } from "../haptics";
import { color } from "../theme";

/** How far Larger Text grows a row's words: further, a 58 pt row's name and line shorten to a few letters. */
export const ROW_TEXT = 1.6;

type Kind = "laptop" | "box" | "desktop" | "all";
/** The computer's shape, from its name: a laptop, a Mac mini, or a desktop. */
// shortcut: guessed from the name (the pairing has no model); upgrade when the Mac's hello says its model.
const kindOf = (name: string): Kind => (/macbook|laptop/i.test(name) ? "laptop" : /mini|studio/i.test(name) ? "box" : "desktop");

/** The computer as line-art, the pairing art's stroke; `size` its width. All computers is screens stacked, back to front. */
export function ComputerArt({ name, size, kind = kindOf(name), tint = color.foreground }: { name: string; size: number; kind?: Kind; tint?: string }) {
  return (
    <Svg width={size} height={(size * 60) / 100} viewBox="0 0 100 60" fill="none" stroke={tint} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
      {kind === "laptop" && <><Rect x={14} y={4} width={72} height={46} rx={6} /><Path d="M2 55h96M10 55l3 4h74l3-4" /></>}
      {kind === "box" && <><Rect x={6} y={22} width={88} height={26} rx={8} /><Path d="M20 54h60" /><Path d="M80 35h.01" strokeWidth={4} stroke={color.success} /></>}
      {kind === "desktop" && <><Rect x={10} y={2} width={80} height={46} rx={5} /><Path d="M10 40h80M44 48l-3 9M56 48l3 9M36 57h28" /></>}
      {kind === "all" && <><Path d="M32 10V7a5 5 0 0 1 5-5h54a5 5 0 0 1 5 5v34a5 5 0 0 1-5 5h-5" opacity={0.45} /><Path d="M20 18v-3a5 5 0 0 1 5-5h54a5 5 0 0 1 5 5v34a5 5 0 0 1-5 5h-3" opacity={0.7} /><Rect x={4} y={18} width={68} height={40} rx={6} /></>}
    </Svg>
  );
}

/** How it stands: a live dot and its line (Connected · Wi-Fi, Offline · last online 2h ago); `lines` it may wrap to. */
export function RouteLine({ dot, line, lines = 1 }: { dot: string; line: string; lines?: number }) {
  return (
    <View style={c.standing}>
      <View style={[c.dot, { backgroundColor: dot }]} />
      <Text style={c.line} numberOfLines={lines} maxFontSizeMultiplier={ROW_TEXT}>{line}</Text>
    </View>
  );
}

/** A computer's row: a tap picks it (or tries it again). All computers has no `onForget`, so no menu. */
export function ComputerCard({ name, kind, line, dot, width, lit, again, onPress, onConnect, onRename, onForget, grown }: { name: string; kind?: Kind; line: string; dot: string; width: number; lit: boolean; again: boolean; onPress: () => void; onConnect?: () => void; onRename?: () => void; onForget?: () => void; grown?: ReactNode }) {
  const actions = onForget ? (
    <>
      {again && onConnect ? <UIButton onPress={onConnect}><DeskLabel title="Try again" icon="Reload" /></UIButton> : null}
      {onRename ? <UIButton onPress={onRename}><DeskLabel title="Rename" icon="Pencil" /></UIButton> : null}
      <UIButton role="destructive" onPress={onForget}><DeskLabel title="Forget this computer" icon="Trash" /></UIButton>
    </>
  ) : null;
  // ⋯ beside the row's tap, not in it, so opening the menu doesn't also pick or try again.
  // `width` fixed: the touch-and-hold menu's native host would size the row to its text.
  const row = (
    <View style={[c.top, { width: width - 3 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: lit }}
        accessibilityLabel={`${name}, ${line}`}
        accessibilityHint={again ? "Try again" : undefined}
        accessibilityActions={onForget ? [...(onRename ? [{ name: "rename", label: "Rename" }] : []), { name: "forget", label: "Forget this computer" }] : undefined}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === "rename" ? onRename : onForget)?.()}
        onPress={onPress}
        // No press highlight: the ring and the grown line change on the tap, and a dim would read as a flash [D135].
        style={c.row}
      >
        <ComputerArt name={name} kind={kind} size={44} />
        <View style={c.words}>
          {/* One line, so every row is one height [D134 D135]: shrinks a little, then shortens. */}
          <Text style={c.name} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text>
          {/* What went wrong may take two lines ("Your computer doesn't know this iPhone any more"): it isn't cut off, and a pick never changes it. */}
          <RouteLine dot={dot} line={line} lines={again ? 2 : 1} />
        </View>
      </Pressable>
      {actions ? (
        <View style={c.more}>
          <Host matchContents>
            <Menu label={<UIImage systemName="ellipsis" size={15} color={color.mutedForeground} />}>{actions}</Menu>
          </Host>
        </View>
      ) : null}
    </View>
  );
  // The grown line outside the menu's native host, so the host never resizes (a second, late step) as it comes and goes.
  return (
    <View style={[c.card, { width }, lit && c.lit, again && !lit && c.off]}>
      {actions ? (
        <Host matchContents={{ vertical: true }} style={{ width: width - 3 }}>
          <ContextMenu>
            <ContextMenu.Items>{actions}</ContextMenu.Items>
            <ContextMenu.Trigger>
              <RNHostView matchContents={{ vertical: true }}>{row}</RNHostView>
            </ContextMenu.Trigger>
          </ContextMenu>
        </Host>
      ) : row}
      <Grow>{grown ? <View style={c.grown}>{grown}</View> : null}</Grow>
    </View>
  );
}

const GROW = { duration: 250, easing: Easing.inOut(Easing.quad) };

/**
 * The grown line opening and shutting on the UI thread: the row's height and its words move together, clipped, and
 * what it held stays till it has shut. RN's LayoutAnimation does nothing on iOS here (Fabric), so the line came and
 * went on one frame and the rows under it jumped.
 */
function Grow({ children }: { children: ReactNode }) {
  const last = useRef(children);
  if (children) last.current = children;
  const [shown, setShown] = useState(!!children);
  const open = useSharedValue(children ? 1 : 0);
  const height = useSharedValue(0);
  const opens = !!children;
  // Each open or shut its own: a shut that ends after the row opened again hides nothing.
  const turn = useRef(0);
  const hide = (at: number) => at === turn.current && setShown(false);
  useEffect(() => {
    const at = ++turn.current;
    if (opens) setShown(true);
    // Not measured yet: it opens once its height is known (onLayout), from nothing.
    if (opens && !height.value) return;
    open.value = withTiming(opens ? 1 : 0, GROW, (done) => done && !opens && scheduleOnRN(hide, at));
  }, [opens]); // eslint-disable-line react-hooks/exhaustive-deps
  const style = useAnimatedStyle(() => ({ height: height.value * open.value, opacity: open.value }));
  return (
    <Reanimated.View style={[c.grow, style]}>
      {/* Laid out at its own height, so it is measured whole while the row around it is still short. Shutting, its
          controls take no touch: they belong to the computer no longer in front. */}
      {shown ? <View style={c.grownAt} pointerEvents={opens ? "auto" : "none"} accessibilityElementsHidden={!opens} onLayout={(e) => {
        const to = e.nativeEvent.layout.height;
        if (height.value) return void (height.value = withTiming(to, GROW));
        height.value = to;
        if (opens) open.value = withTiming(1, GROW);
      }}>{last.current}</View> : null}
    </Reanimated.View>
  );
}

/** One of the grown line's two controls: its whole face a tap (`label` what VoiceOver reads). */
export function Chip({ label, minWidth, onPress, children }: { label: string; minWidth?: number; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [c.chip, { minWidth }, pressed && c.pressed]}>
      {children}
    </Pressable>
  );
}

const c = StyleSheet.create({
  card: { borderRadius: 22, backgroundColor: color.fillSubtle, borderWidth: 1.5, borderColor: "transparent" },
  lit: { borderColor: color.mutedForeground },
  pressed: { opacity: 0.6 },
  off: { opacity: 0.55 },
  top: { minHeight: 55, flexDirection: "row", alignItems: "center" },
  row: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 7, paddingLeft: 13, paddingRight: 4 },
  words: { flex: 1, gap: 2 },
  more: { width: 36, height: 44, marginRight: 6, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 16, fontWeight: "600", color: color.foreground },
  standing: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  line: { flexShrink: 1, fontSize: 13, color: color.mutedForeground },
  grow: { overflow: "hidden" },
  grownAt: { position: "absolute", top: 0, left: 0, right: 0 },
  grown: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 7, paddingBottom: 7 },
  chip: { flexGrow: 1, flexBasis: "40%", minHeight: 40, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 14, backgroundColor: color.fill },
});
