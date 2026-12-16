// Shared primitives for mobile waiting cards (ApprovalCard, QuestionCard): dark-tinted glass surface, pinned
// header, styled multiline input, option marker, step pager, close button, and error strip.
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { GlassView } from "expo-glass-effect";
import { Pressable, ScrollView, type ScrollViewInstance, type StyleProp, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { Check, ChevronRight, ChevronUp, Pencil, X } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { glass } from "../Glass";
import { haptic } from "../haptics";
import { Input } from "../kit";
import { useReduceTransparency } from "../sheets/Sheet";
import { color, fontWeight, opacity, radius, shadow, space, text, touch } from "../theme";
import { CodeSpans } from "./rows/asks";
import { type IconType, RowIcon } from "./rows/parts";

/**
 * A waiting card's floating surface: dark-tinted liquid glass so text reads clearly over any thread behind it, or
 * opaque popover fill when Reduce Transparency is enabled or liquid glass is unavailable.
 */
export function CardSurface({ style, maxHeight, children }: { style?: StyleProp<ViewStyle>; maxHeight?: number; children: ReactNode }) {
  const flat = useReduceTransparency() || !glass;
  if (flat) return <View style={[st.surface, st.solid, maxHeight !== undefined && { maxHeight }, style]}>{children}</View>;
  return (
    <GlassView style={[st.surface, maxHeight !== undefined && { maxHeight }, style]} glassEffectStyle="regular" tintColor={color.railGlass} colorScheme="dark">
      {children}
    </GlassView>
  );
}

/** Keep only the single row of controls fixed, even for a long question. */
export function CardHeader({ icon, kind, agent, trailing }: {
  icon: IconType;
  kind: ReactNode;
  agent?: string;
  trailing?: ReactNode;
}) {
  return (
    <View style={st.header}>
      <RowIcon icon={icon} size={14} tint={color.cardKind} />
      <Text style={[st.kind, st.shrink]} numberOfLines={1}>{kind}</Text>
      {agent ? <Text style={[st.kind, st.shrink]} numberOfLines={1}>· {agent}</Text> : null}
      {trailing ? <View style={st.trailing}>{trailing}</View> : null}
    </View>
  );
}

const Editing = createContext<(on: boolean) => void>(() => {});

/** The prompt, choices and actions share one scroll area. Keep the answer in view as the keyboard or field grows. */
export function CardBody({ title, detail, hint, children }: { title: ReactNode; detail?: string; hint?: string; children: ReactNode }) {
  const scroll = useRef<ScrollViewInstance>(null);
  const editing = useRef(false);
  const reveal = () => {
    if (editing.current) scroll.current?.scrollToEnd({ animated: false });
  };
  return (
    <ScrollView ref={scroll} style={st.shrink} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"
      onLayout={reveal} onContentSizeChange={reveal}>
      <View style={st.titleGroup} accessibilityLiveRegion="polite">
        <Text style={st.title} accessibilityRole="header" selectable>{title}</Text>
        {detail ? <Text style={st.detail} selectable><CodeSpans text={detail} /></Text> : null}
        {hint ? <Text style={st.hint}>{hint}</Text> : null}
      </View>
      <Editing value={(on) => { editing.current = on; if (on) reveal(); }}>{children}</Editing>
    </ScrollView>
  );
}

/** Styled multiline input box inside a card, scaling up cleanly with Larger Text and highlighting its border on focus. */
export function CardInput({ label, placeholder, value, onChange, marker = true, autoFocus, style }: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (next: string) => void;
  marker?: boolean;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { fontScale } = useWindowDimensions();
  const [focused, setFocused] = useState(false);
  const editing = useContext(Editing);
  return (
    <View style={[st.inputBox, focused && st.inputFocused, style]}>
      {marker ? <View style={st.pencil} accessible={false}><RowIcon icon={Pencil} size={14} tint={color.mutedForeground} /></View> : null}
      <Input
        bare
        label={label}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        multiline
        autoFocus={autoFocus}
        onFocus={() => (setFocused(true), editing(true))}
        onBlur={() => (setFocused(false), editing(false))}
        style={st.inputWrap}
        textStyle={{ fontSize: 15, lineHeight: 20, paddingTop: 11, paddingBottom: 11, maxHeight: space(28) * fontScale }}
      />
    </View>
  );
}

/** Compact pill pager ("‹ 1 of 3 ›") for multi-question rounds and stacked waiting cards. */
export function StepCounter({ noun, at, count, canBack, canForward, onStep }: {
  noun: string;
  at: number;
  count: number;
  canBack: boolean;
  canForward: boolean;
  onStep: (step: -1 | 1) => void;
}) {
  const arrow = (step: -1 | 1, can: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${step < 0 ? "Previous" : "Next"} ${noun}`}
      accessibilityState={{ disabled: !can }}
      disabled={!can}
      onPress={() => (haptic.select(), onStep(step))}
      hitSlop={space(2.5)}
      style={[st.arrow, !can && { opacity: opacity.disabled }, step < 0 && { transform: [{ rotate: "180deg" }] }]}
    >
      <RowIcon icon={ChevronRight} size={12} tint={color.foreground} />
    </Pressable>
  );
  return (
    <View style={st.counter}>
      {arrow(-1, canBack)}
      <Text style={st.counterText}>{at + 1} of {count}</Text>
      {arrow(1, canForward)}
    </View>
  );
}

/** Subtle circular close/skip button aligned in the card header's trailing slot; with ChevronDown, the card's Hide. */
export function CloseButton({ label, onPress, icon = X }: { label: string; onPress: () => void; icon?: IconType }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => (haptic.soft(), onPress())}
      hitSlop={(touch - 28) / 2}
      style={({ pressed }) => [st.close, pressed && { backgroundColor: color.fillHover }]}
    >
      <RowIcon icon={icon} size={14} tint={color.mutedForeground} />
    </Pressable>
  );
}

/** A hidden card's one-line bar on the rail: tapping it shows the card again, its answers and words as they were. */
export function HiddenCard({ icon, label, onPress }: { icon: IconType; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => (haptic.select(), onPress())}
      style={({ pressed }) => [st.bar, pressed && { backgroundColor: color.fillHover }]}
    >
      <RowIcon icon={icon} size={15} tint={color.cardKind} />
      <Text style={st.barText} numberOfLines={1}>{label}</Text>
      <RowIcon icon={ChevronUp} size={15} tint={color.mutedForeground} />
    </Pressable>
  );
}

/** Answer marker: numbered square/rounded box at rest, filled with a crisp checkmark once picked or checked. */
export function Marker({ chosen, multi = false, children }: { chosen: boolean; multi?: boolean; children: number }) {
  return (
    <View accessible={false} style={[st.marker, multi && st.markerMulti, chosen && (multi ? st.markerMultiOn : st.markerOn)]}>
      {chosen ? <Check width={12} height={12} color={multi ? color.chatTitle : color.primaryFg} /> : <Text style={st.markerText}>{children}</Text>}
    </View>
  );
}

/** Error callout strip inside a card, with optional Dismiss action once the request is no longer pending. */
export function Problem({ error, onDismiss, style }: { error?: string | null; onDismiss?: () => void; style?: StyleProp<ViewStyle> }) {
  if (!error) return null;
  return (
    <View style={[st.problem, style]}>
      <Text style={st.problemText} accessibilityRole="alert">{error}</Text>
      {onDismiss && <DialogButton title="Dismiss" variant="link-blue" size="inline" onPress={onDismiss} />}
    </View>
  );
}

const st = StyleSheet.create({
  surface: { flexShrink: 1, borderRadius: 24, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: color.popoverEdge, boxShadow: shadow.overlay },
  solid: { backgroundColor: color.popover },
  header: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(4), paddingTop: space(3), paddingBottom: space(2) },
  kind: { fontSize: 13, lineHeight: 18, fontWeight: fontWeight.medium, color: color.cardKind },
  shrink: { flexShrink: 1, minWidth: 0 },
  trailing: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: space(2), flexShrink: 0 },
  titleGroup: { gap: space(1), paddingHorizontal: space(4), paddingBottom: space(3) },
  title: { fontSize: 16, lineHeight: 22, fontWeight: fontWeight.semibold, color: color.chatTitle },
  detail: { fontSize: 14, lineHeight: 20, color: color.mutedForeground },
  hint: { fontSize: 13, lineHeight: 18, color: color.mutedForeground },
  inputBox: { flexDirection: "row", alignItems: "flex-start", gap: space(2), borderRadius: 14, backgroundColor: color.fill, borderWidth: StyleSheet.hairlineWidth, borderColor: color.border, paddingHorizontal: space(3) },
  inputFocused: { borderColor: color.ring },
  pencil: { height: touch, justifyContent: "center", alignItems: "center" },
  inputWrap: { flex: 1, minWidth: 0 },
  counter: { flexDirection: "row", alignItems: "center", gap: space(0.5), height: 28, paddingHorizontal: space(1.5), borderRadius: radius.capsule, backgroundColor: color.fillSubtle },
  counterText: { fontSize: 12, fontWeight: fontWeight.medium, fontVariant: ["tabular-nums"], color: color.foreground, paddingHorizontal: space(0.5) },
  arrow: { padding: space(0.5), borderRadius: radius.control },
  close: { width: 28, height: 28, borderRadius: radius.capsule, backgroundColor: color.fillSubtle, alignItems: "center", justifyContent: "center" },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3.5), paddingVertical: space(2), minHeight: touch },
  barText: { flex: 1, fontSize: 15, fontWeight: fontWeight.medium, color: color.foreground },
  marker: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: color.marker, backgroundColor: color.fillSubtle, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  markerMulti: { borderRadius: 6 },
  markerOn: { borderColor: color.primary, backgroundColor: color.primary },
  markerMultiOn: { borderColor: color.toggleOn, backgroundColor: color.toggleOn },
  markerText: { fontSize: 12, fontWeight: fontWeight.semibold, color: color.markerForeground },
  problem: { backgroundColor: color.destructiveWash, borderWidth: StyleSheet.hairlineWidth, borderColor: color.destructiveBorder, borderRadius: 12, paddingHorizontal: space(3), paddingVertical: space(2), flexDirection: "row", alignItems: "center", gap: space(2) },
  problemText: { ...text.xs, color: color.destructive, flex: 1 },
});
