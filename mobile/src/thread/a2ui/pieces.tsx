import { type ReactNode, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import type { Fact, Figure, Moment } from "../../../../app/shared/a2ui/parts";
import { WIDGET_WORDS as W } from "../../../../app/shared/a2ui/words";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CheckCircle, ExclamationMarkCircle, Info, Warning } from "../../../../app/ui/src/icons";
import { haptic } from "../../haptics";
import { color, fontWeight, mono, opacity, radius, space, text, touch } from "../../theme";
import { ThreadImage } from "../Image";
import { type IconType, RowIcon, s } from "../rows/parts";
import { b, LARGE, textWidth, useRoom } from "./block";

/** Figures in a row. The arrow says which way each went; the colour, whether that's good. */
export function Stats({ figures }: { figures: readonly Figure[] }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={p.stats}>
      {figures.map(({ label, value, delta, trend, tone }, index) => {
        const Icon = trend === "up" ? ArrowUp : trend === "down" ? ArrowDown : undefined;
        const tint = tone ? color[tone] : color.mutedForeground;
        return (
          <View key={index} accessible accessibilityLabel={[label, value, delta && [trend, delta].filter(Boolean).join(" ")].filter(Boolean).join(", ")} style={{ flexGrow: 1, flexBasis: space(24) * fontScale, maxWidth: "100%" }}>
            <Text style={s.small}>{label}</Text>
            <Text style={[text.xl, b.figures, p.figure]}>{value}</Text>
            {delta ? (
              <View style={p.delta}>
                {Icon ? <View style={{ height: 18 * fontScale, justifyContent: "center" }}><Icon width={12} height={12} color={tint} /></View> : null}
                <Text style={[s.small, s.shrink, { color: tint }]}>{delta}</Text>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** Facts read across: names in one column, values right beside them; one under the other at a large text size. */
export function Facts({ items }: { items: readonly Fact[] }) {
  const { fontScale } = useWindowDimensions();
  const [room, measure] = useRoom();
  const stack = fontScale >= LARGE;
  const names = Math.min(room * 0.4, Math.max(0, ...items.map((item) => textWidth(item.label, 15) * fontScale)));
  return (
    <View onLayout={measure} style={{ width: "100%", gap: space(2) }}>
      {items.map((item, index) => (
        <View key={index} style={stack ? undefined : p.fact}>
          <Text style={[s.row, !stack && { width: names }]}>{item.label}</Text>
          <Text selectable accessibilityLabel={`${item.label}: ${item.value}`} style={[b.words, b.figures, s.shrink, item.code && p.code]}>{item.value}</Text>
        </View>
      ))}
    </View>
  );
}

const SAID = { done: W.done, current: W.current, upcoming: W.upcoming };

/** What happened and what comes next, one under the other. */
export function Moments({ moments }: { moments: readonly Moment[] }) {
  const { fontScale } = useWindowDimensions();
  const stack = fontScale >= LARGE;
  return (
    <View>
      {moments.map(({ title, detail, time, when }, at) => {
        const last = at === moments.length - 1;
        const clock = time ? <Text style={[s.small, b.figures, !stack && p.time]}>{time}</Text> : null;
        return (
          <View key={at} accessible accessibilityLabel={[SAID[when], title, detail, time].filter(Boolean).join(", ")} style={{ flexDirection: "row", gap: space(3) }}>
            <View style={p.rail}>
              <View style={[p.mark, { height: 20 * fontScale }]}>
                {when === "done" ? <RowIcon icon={CheckCircle} size={16} tint={color.success} /> : <View style={when === "current" ? p.now : p.later} />}
              </View>
              {!last && <View style={[p.join, { backgroundColor: when === "done" ? color.scrim : color.divider }]} />}
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : space(4) }}>
              <Text style={[b.words, when === "upcoming" && { color: color.mutedForeground }, when === "current" && { fontWeight: fontWeight.medium }]}>{title}</Text>
              {detail ? <Text style={s.small}>{detail}</Text> : null}
              {stack && clock}
            </View>
            {!stack && clock}
          </View>
        );
      })}
    </View>
  );
}

const LEVELS: Record<"info" | "success" | "warning" | "error", { icon: IconType; tint: string; said?: string }> = {
  error: { icon: ExclamationMarkCircle, tint: color.destructive, said: W.error },
  warning: { icon: Warning, tint: color.warning, said: W.warning },
  success: { icon: CheckCircle, tint: color.success },
  info: { icon: Info, tint: color.mutedForeground },
};

/** One line, its icon the only colour; `link`: what it offers, under it. */
export function AlertLine({ level, title, text: words, announce, link }: { level: keyof typeof LEVELS; title: string; text: string; announce?: boolean; link?: ReactNode }) {
  const { fontScale } = useWindowDimensions();
  const { icon, tint, said } = LEVELS[level];
  return (
    <View style={{ flexDirection: "row", gap: space(3) }}>
      <View style={[p.mark, { height: 20 * fontScale }]}><RowIcon icon={icon} size={16} tint={tint} /></View>
      <View style={{ flex: 1, gap: space(2) }}>
        <Text accessibilityRole={announce || level === "error" ? "alert" : undefined} accessibilityLabel={[said, title, words].filter(Boolean).join(". ")} style={[b.words, { color: color.foreground }]}>
          {title ? <Text style={{ fontWeight: fontWeight.medium }}>{title}{words ? " " : ""}</Text> : null}{words}
        </Text>
        {link}
      </View>
    </View>
  );
}

function Arrow({ icon, label, disabled, onPress }: { icon: IconType; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={() => (haptic.select(), onPress())}
      style={({ pressed }) => [p.arrow, pressed && { backgroundColor: color.fill }, disabled && { opacity: opacity.disabled }]}>
      <RowIcon icon={icon} size={18} tint={color.foreground} />
    </Pressable>
  );
}

export type Step = { title: string; picture?: { attachment: string; name: string }; words: ReactNode };

/** One picture, a heading and a few lines that change in place. Every step's words hold their room, so what follows never moves. */
export function Steps({ label, owner, steps }: { label: string; owner?: string; steps: readonly Step[] }) {
  const { fontScale } = useWindowDimensions();
  const [chosen, choose] = useState(0);
  const at = Math.min(chosen, steps.length - 1);
  const step = steps[at];
  if (!step) return null;
  const go = (to: number) => {
    choose(to);
    AccessibilityInfo.announceForAccessibility(`${steps[to]!.title}, ${to + 1} / ${steps.length}`);
  };
  const { picture } = step;
  return (
    <View accessibilityLabel={label || W.steps} style={{ width: "100%", gap: space(2) }}>
      {picture && owner ? (
        <View style={p.picture}>
          <ThreadImage key={picture.attachment} owner={owner} attachment={picture.attachment} label={picture.name || step.title} sentRaster style={{ width: "100%", height: "100%" }} />
        </View>
      ) : null}
      {/* The arrows over a heading in large text, which may take more lines on one step than on the next. */}
      <View style={fontScale >= LARGE ? { flexDirection: "column-reverse" } : p.head}>
        <Text accessibilityRole="header" style={[b.reply, s.shrink]}>{step.title}</Text>
        <View style={p.arrows}>
          <Arrow icon={ArrowLeft} label={W.previous} disabled={at === 0} onPress={() => go(at - 1)} />
          <Text style={[s.small, b.figures]}>{at + 1} / {steps.length}</Text>
          <Arrow icon={ArrowRight} label={W.next} disabled={at === steps.length - 1} onPress={() => go(at + 1)} />
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
        {steps.map((each, index) => (
          <View key={index} pointerEvents={index === at ? "auto" : "none"} accessibilityElementsHidden={index !== at} importantForAccessibility={index === at ? "auto" : "no-hide-descendants"}
            style={[p.words, index > 0 && { marginLeft: "-100%" }, index !== at && { opacity: 0 }]}>{each.words}</View>
        ))}
      </View>
    </View>
  );
}

const p = StyleSheet.create({
  stats: { width: "100%", flexDirection: "row", flexWrap: "wrap", columnGap: space(4), rowGap: space(3) },
  figure: { fontWeight: fontWeight.semibold, color: color.chatForeground },
  delta: { flexDirection: "row", gap: space(1) },
  fact: { flexDirection: "row", gap: space(4) },
  code: { alignSelf: "flex-start", overflow: "hidden", borderRadius: radius.sm, paddingHorizontal: space(1.5), backgroundColor: color.codeCard, fontFamily: mono, fontSize: text.codeInline.fontSize },
  time: { maxWidth: "40%", lineHeight: 20, textAlign: "right" },
  rail: { width: space(4), alignItems: "center", gap: space(1) },
  mark: { width: space(4), alignItems: "center", justifyContent: "center" },
  now: { width: space(2), height: space(2), borderRadius: radius.capsule, backgroundColor: color.toggleOn, boxShadow: `0 0 0 4px ${color.picked}` },
  later: { width: space(2.5), height: space(2.5), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.timelinePast },
  join: { width: 1, flex: 1, marginBottom: space(1) },
  arrow: { width: touch, height: touch, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  arrows: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
  picture: { width: "100%", aspectRatio: 2, borderRadius: radius.image, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: color.fill },
  words: { width: "100%", flexShrink: 0, gap: space(1.5) },
});
