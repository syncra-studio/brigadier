import * as Clipboard from "expo-clipboard";
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text } from "react-native";
import { copyWords } from "../../app/shared/code";
import { Check, Copy, type IconProps, Spinner } from "../../app/ui/src/icons";
import { Spin } from "./compose/motion";
import { useUnderSheet } from "./Glass";
import { haptic } from "./haptics";
import { color, fontWeight, opacity, radius, space, spacing, text, touch } from "./theme";

// The desktop's VARIANTS (components/button.tsx); `pressed` is its hover fill, for a finger.
const VARIANTS = {
  default: { backgroundColor: color.primary, color: color.primaryFg, pressed: color.primaryHover },
  secondary: { backgroundColor: color.muted, color: color.foreground, pressed: color.popover },
  ghost: { backgroundColor: undefined, color: color.foreground, pressed: color.fill },
  /** The way out beside an offer: a ghost in the quiet grey. */
  quiet: { backgroundColor: undefined, color: color.quietForeground, pressed: color.fill },
  // The phone's own white words on red: the desktop's foreground there reads under 4.5:1.
  destructive: { backgroundColor: color.destructiveFill, color: color.primary, pressed: color.destructiveFillHover },
  soft: { backgroundColor: color.fillSubtle, color: color.foreground, pressed: color.fillHover },
  "link-blue": { backgroundColor: undefined, color: color.link, pressed: undefined },
  // The phone's own: iOS's grey capsule with red words, for a sheet's action that ends or removes something.
  "secondary-destructive": { backgroundColor: color.muted, color: color.destructive, pressed: color.popover },
};

// The desktop's SIZES as minimums: capsules control-md and control-sm tall, inline words with no box; Larger Text grows them.
const SIZES = {
  md: { minHeight: spacing.controlMd, paddingHorizontal: space(3.5), paddingVertical: space(1.5), gap: space(1.5), borderRadius: radius.capsule },
  sm: { minHeight: spacing.controlSm, paddingHorizontal: space(2.5), paddingVertical: space(1), gap: space(1), borderRadius: radius.capsule },
  // h-auto: one line of its text-xs.
  inline: { minHeight: text.xs.lineHeight ?? text.xs.fontSize, gap: space(1) },
  // The phone's own, on a setup card's line: 36 tall.
  row: { minHeight: space(9), paddingHorizontal: space(4), paddingVertical: space(1.5), gap: space(1.5), borderRadius: radius.capsule },
  // The phone's own: a card action capsule (42 tall, 15 semibold) and an iOS sheet's capsule (44 tall, 17 semibold).
  card: { minHeight: 42, paddingHorizontal: space(4), paddingVertical: space(2), gap: space(1.5), borderRadius: radius.capsule },
  lg: { minHeight: touch, paddingHorizontal: space(5), paddingVertical: space(2.5), gap: space(2), borderRadius: radius.capsule },
};

/**
 * The desktop's Button (components/button.tsx) at its md, sm or inline size, its words as its typeClasses set them;
 * a finger's 44 round it. `busy`: the confirm's spinner before its words, and off.
 */
export function DialogButton({ title, variant = "default", size = "md", disabled = false, busy = false, silent = false, Icon, onPress }: { title: string; variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES; disabled?: boolean; busy?: boolean; silent?: boolean; /** Before the words, as the desktop's Check again has its Reload [D87]. */ Icon?: ComponentType<IconProps>; onPress?: () => void }) {
  const look = VARIANTS[variant];
  const box = SIZES[size];
  const off = disabled || busy;
  const under = useUnderSheet() && look.backgroundColor === color.primary;
  const type = size === "lg" ? styles.lg : size === "card" ? styles.card : size === "row" ? styles.row : size === "inline" ? styles.xs : variant === "soft" || variant === "quiet" ? styles.soft : styles.sm;
  const tap = () => {
    if (!onPress) return;
    if (!silent) (variant === "destructive" || variant === "secondary-destructive" ? haptic.rigid : variant === "ghost" || variant === "quiet" || variant === "link-blue" ? haptic.soft : haptic.light)();
    onPress();
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress ? tap : undefined}
      hitSlop={Math.max(0, (touch - box.minHeight) / 2)}
      style={({ pressed }) => [styles.button, box, { backgroundColor: (pressed && look.pressed) || look.backgroundColor }, off && { opacity: opacity.disabled }, under && { opacity: 0 }]}
    >
      {busy ? <Spin><Spinner className="size-icon-xs" color={look.color} /></Spin> : Icon ? <Icon width={15} height={15} color={look.color} /> : null}
      <Text style={[type, styles.words, { color: look.color }]}>{title}</Text>
    </Pressable>
  );
}

// The desktop's icon-code (a code card's head, 36) and icon-xs (a card's row, 20) icon buttons, and the phone's own for several in a row, a finger wide.
const ICON_SIZES = {
  bar: { box: { width: touch, height: touch, borderRadius: radius.iconButton }, icon: 17 },
  code: { box: { width: space(9), height: space(9), borderRadius: radius.iconButton }, icon: 15 },
  xs: { box: { width: space(5), height: space(5), borderRadius: radius.sm }, icon: 13 },
};

/**
 * The desktop's CopyButton (components/copy-button.tsx): copies `text`, then shows a check and says `copied` for 3 s
 * (the phone has no tooltip: VoiceOver hears it). A failed write leaves the copy icon.
 */
/** The desktop's TooltipIconButton with `pressed`, e.g. code's wrap: its label for the tooltip, bg-fill-subtle while on. */
export function ToggleIconButton({ label, on, size, disabled = false, onPress, children }: { label: string; on: boolean; size: keyof typeof ICON_SIZES; disabled?: boolean; onPress: () => void; children: ReactNode }) {
  const { box } = ICON_SIZES[size];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on, disabled }} disabled={disabled} onPress={() => (haptic.light(), onPress())} hitSlop={(touch - box.height) / 2} style={({ pressed }) => [styles.button, box, (on || pressed) && { backgroundColor: on ? color.fillSubtle : color.fill }, disabled && { opacity: opacity.disabled }]}>
      {children}
    </Pressable>
  );
}

export function CopyButton({ text: words, copied: said, size, tint = color.chatForeground }: { text: string; copied: string; size: keyof typeof ICON_SIZES; tint?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { box, icon } = ICON_SIZES[size];
  const copy = () =>
    Clipboard.setStringAsync(words).then(() => {
      clearTimeout(timer.current);
      haptic.success();
      setCopied(true);
      AccessibilityInfo.announceForAccessibility(said);
      timer.current = setTimeout(() => setCopied(false), 3000);
    }, () => {});
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? said : copyWords(false)} onPress={() => void copy()} hitSlop={(touch - box.height) / 2} style={({ pressed }) => [styles.button, box, pressed && { backgroundColor: color.fill }]}>
      {copied ? <Check width={icon} height={icon} color={tint} /> : <Copy width={icon} height={icon} color={tint} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  sm: { ...text.sm, fontWeight: fontWeight.medium },
  card: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.semibold },
  row: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium },
  lg: { fontSize: 17, fontWeight: fontWeight.semibold },
  soft: { ...text.label, fontWeight: fontWeight.normal },
  xs: { ...text.xs, fontWeight: fontWeight.medium },
  // Too long for one line at a large text size, the words wrap inside the capsule, which grows.
  words: { flexShrink: 1, textAlign: "center" },
});
