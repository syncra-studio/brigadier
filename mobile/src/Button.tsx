import * as Clipboard from "expo-clipboard";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text } from "react-native";
import { copyWords } from "../../app/shared/code";
import { Check, Copy, Spinner } from "../../app/ui/src/icons";
import { Spin } from "./compose/motion";
import { color, fontWeight, opacity, radius, space, spacing, text, touch } from "./theme";

// The desktop's VARIANTS (components/button.tsx); `pressed` is its hover fill, for a finger.
const VARIANTS = {
  default: { backgroundColor: color.primary, color: color.primaryFg, pressed: color.primaryHover },
  secondary: { backgroundColor: color.muted, color: color.foreground, pressed: color.popover },
  ghost: { backgroundColor: undefined, color: color.foreground, pressed: color.fill },
  // The phone's own white words on red: the desktop's foreground there reads under 4.5:1.
  destructive: { backgroundColor: color.destructiveFill, color: color.primary, pressed: color.destructiveFillHover },
  soft: { backgroundColor: color.fillSubtle, color: color.foreground, pressed: color.fillHover },
  "link-blue": { backgroundColor: undefined, color: color.link, pressed: undefined },
};

// The desktop's SIZES as minimums: capsules control-md and control-sm tall, inline words with no box; Larger Text grows them.
const SIZES = {
  md: { minHeight: spacing.controlMd, paddingHorizontal: space(3.5), gap: space(1.5), borderRadius: radius.capsule },
  sm: { minHeight: spacing.controlSm, paddingHorizontal: space(2.5), gap: space(1), borderRadius: radius.capsule },
  // h-auto: one line of its text-xs.
  inline: { minHeight: text.xs.lineHeight ?? text.xs.fontSize, gap: space(1) },
};

/**
 * The desktop's Button (components/button.tsx) at its md, sm or inline size, its words as its typeClasses set them;
 * a finger's 44 round it. `busy`: the confirm's spinner before its words, and off.
 */
export function DialogButton({ title, variant = "default", size = "md", disabled = false, busy = false, onPress }: { title: string; variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES; disabled?: boolean; busy?: boolean; onPress?: () => void }) {
  const look = VARIANTS[variant];
  const box = SIZES[size];
  const off = disabled || busy;
  const type = size === "inline" ? styles.xs : variant === "soft" ? styles.soft : styles.sm;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      hitSlop={(touch - box.minHeight) / 2}
      style={({ pressed }) => [styles.button, box, { backgroundColor: (pressed && look.pressed) || look.backgroundColor }, off && { opacity: opacity.disabled }]}
    >
      {busy ? <Spin><Spinner className="size-icon-xs" color={look.color} /></Spin> : null}
      <Text style={[type, { color: look.color }]}>{title}</Text>
    </Pressable>
  );
}

// The desktop's icon-code (a code card's head, 36) and icon-xs (a card's row, 20) icon buttons.
const ICON_SIZES = {
  code: { box: { width: space(9), height: space(9), borderRadius: radius.iconButton }, icon: "size-icon-sm text-chat-foreground" },
  xs: { box: { width: space(5), height: space(5), borderRadius: radius.sm }, icon: "size-icon-xs text-chat-foreground" },
};

/**
 * The desktop's CopyButton (components/copy-button.tsx): copies `text`, then shows a check and says `copied` for 3 s
 * (the phone has no tooltip: VoiceOver hears it). A failed write leaves the copy icon.
 */
/** The desktop's TooltipIconButton with `pressed`, e.g. code's wrap: its label for the tooltip, bg-fill-subtle while on. */
export function ToggleIconButton({ label, on, size, onPress, children }: { label: string; on: boolean; size: keyof typeof ICON_SIZES; onPress: () => void; children: ReactNode }) {
  const { box } = ICON_SIZES[size];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={onPress} hitSlop={(touch - box.height) / 2} style={({ pressed }) => [styles.button, box, (on || pressed) && { backgroundColor: on ? color.fillSubtle : color.fill }]}>
      {children}
    </Pressable>
  );
}

export function CopyButton({ text: words, copied: said, size }: { text: string; copied: string; size: keyof typeof ICON_SIZES }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { box, icon } = ICON_SIZES[size];
  const copy = () =>
    Clipboard.setStringAsync(words).then(() => {
      clearTimeout(timer.current);
      setCopied(true);
      AccessibilityInfo.announceForAccessibility(said);
      timer.current = setTimeout(() => setCopied(false), 3000);
    }, () => {});
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? said : copyWords(false)} onPress={() => void copy()} hitSlop={(touch - box.height) / 2} style={({ pressed }) => [styles.button, box, pressed && { backgroundColor: color.fill }]}>
      {copied ? <Check className={icon} /> : <Copy className={icon} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  sm: { ...text.sm, fontWeight: fontWeight.medium },
  soft: { ...text.label, fontWeight: fontWeight.normal },
  xs: { ...text.xs, fontWeight: fontWeight.medium },
});
