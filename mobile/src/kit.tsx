// The desktop's kit (app/ui/src/components: switch.tsx, select.tsx with menu.tsx's surface, segmented.tsx, input.tsx) for
// the phone, its shapes, colours and states at a touch size, one place every page takes them from [phone-polish D62 D89 D90].
import React, { Children, createContext, Fragment, isValidElement, type ReactNode, type Ref, type RefObject, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { Animated, Dimensions, Easing, type FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputProps, type TextStyle, useWindowDimensions, View, type ViewStyle } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Host, Slider as BaseSlider } from "@expo/ui/swift-ui";
import { disabled as off, tint } from "@expo/ui/swift-ui/modifiers";
import { haptic } from "./haptics";
import { ArrowDown, ArrowDownUp, ArrowUp, Check, ChevronDown } from "../../app/ui/src/icons";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { sliderText, snapSlider, stepSlider, type SliderRange } from "../../app/shared/a2ui/slider";
import { useTable, type TableProps } from "../../app/shared/a2ui/table";
import { TABLE_WORDS } from "../../app/shared/words";
import { MarkdownLink } from "./thread/Markdown";
import { StateDot } from "./StateDot";
import { color, container, fontWeight, mono, opacity, radius, shadow, space, text, touch } from "./theme";

const EASE = Easing.bezier(0, 0, 0.2, 1);

/** switch.tsx: a capsule track, fill-hover off and toggle-on on, its foreground thumb sliding across. */
export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const at = useRef(new Animated.Value(on ? 1 : 0)).current;
  useEffect(() => Animated.timing(at, { toValue: on ? 1 : 0, duration: 150, easing: EASE, useNativeDriver: false }).start(), [on]);
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: on, disabled }} disabled={disabled} hitSlop={8} onPress={() => (haptic.select(), onChange(!on))} style={disabled && { opacity: opacity.switchDisabled }}>
      <Animated.View style={[k.track, { backgroundColor: at.interpolate({ inputRange: [0, 1], outputRange: [color.fillHover, color.toggleOn] }) }]}>
        <Animated.View style={[k.thumb, { transform: [{ translateX: at.interpolate({ inputRange: [0, 1], outputRange: [THUMB_GAP, TRACK.width - THUMB - THUMB_GAP] }) }] }]} />
      </Animated.View>
    </Pressable>
  );
}

/** The phone's native range control, with the same label and current value as the desktop. */
export function Slider({ label, unit, range, disabled, onChange }: {
  label: string; unit?: string; range: SliderRange; disabled?: boolean; onChange: (value: number) => void;
}) {
  return (
    <View style={{ gap: space(1) }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(2) }}>
        <Text style={[text.sm, { color: color.foreground, flexShrink: 1 }]}>{label}</Text>
        <Text style={[text.sm, { color: color.mutedForeground }]}>{sliderText(range, unit)}</Text>
      </View>
      {/* SwiftUI's own, as @expo/ui's community slider is. SwiftUI reads its value out as a 0–1 fraction whatever
          accessibilityValue says, so VoiceOver gets this wrapper instead: the snapped value with its unit, a step a swipe. */}
      <View accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ text: sliderText(range, unit) }} accessibilityState={{ disabled }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) => !disabled && (haptic.select(), onChange(stepSlider(range, nativeEvent.actionName === "increment" ? 1 : -1)))}>
        <Host matchContents={{ vertical: true }} ignoreSafeArea="all">
          <BaseSlider min={range.min} max={range.max} step={range.step} value={range.value} onValueChange={(value) => { const next = snapSlider(range, value); if (next !== range.value) haptic.select(); onChange(next); }}
            modifiers={[tint(color.link), off(disabled === true)]} />
        </Host>
      </View>
    </View>
  );
}

type Option<V> = { value: V; label: string; hint?: string };

/** select.tsx: a capsule trigger (the value and a ⌄) opening menu.tsx's surface under it, the picked row checked. */
export function Select<V extends string>({ label, value, options, disabled, onChange }: { label: string; value: V; options: readonly Option<V>[]; disabled?: boolean; onChange: (value: V) => void }) {
  const trigger = useRef<React.ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const open = () => (haptic.soft(), trigger.current?.measureInWindow((x, y, w, h) => setAt({ x, y, w, h })));
  const shown = options.find((each) => each.value === value)?.label ?? value;
  return (
    <>
      <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={label} accessibilityValue={{ text: shown }} disabled={disabled} onPress={open} style={({ pressed }) => [k.trigger, (pressed || at) && k.triggerOpen, disabled && { opacity: opacity.disabled }]}>
        <Text style={k.value} numberOfLines={1}>{shown}</Text>
        <ChevronDown width={14} height={14} color={color.mutedForeground} />
      </Pressable>
      {at ? <Menu anchor={at} options={options} value={value} onClose={() => setAt(null)} onPick={(picked) => (setAt(null), picked !== value && (haptic.select(), onChange(picked)))} /> : null}
    </>
  );
}

/** menu.tsx's surface: rounded, the menu colour, its rows a radio group; under its trigger, or over it near the foot. */
export function Menu<V extends string>({ anchor, options, value, onClose, onPick }: { anchor: { x: number; y: number; w: number; h: number }; options: readonly Option<V>[]; value: V; onClose: () => void; onPick: (value: V) => void }) {
  const { width, height } = useWindowDimensions();
  const w = Math.min(width - 2 * space(4), Math.max(anchor.w, 220));
  const left = Math.min(Math.max(space(4), anchor.x + anchor.w - w), width - space(4) - w);
  const below = anchor.y + anchor.h + space(1.5);
  const up = below > height * 0.6;
  const shown = useRef(new Animated.Value(0)).current;
  useEffect(() => Animated.timing(shown, { toValue: 1, duration: 140, easing: EASE, useNativeDriver: true }).start(), []);
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
      <Animated.View accessibilityRole="menu" style={[k.surface, { left, opacity: shown, transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }, up ? { bottom: height - anchor.y + space(1.5) } : { top: below }, { width: w }]}>
        {options.map((each) => (
          <Pressable key={each.value} accessibilityRole="menuitem" accessibilityState={{ checked: each.value === value }} onPress={() => onPick(each.value)} style={({ pressed }) => [k.item, pressed && k.itemOn]}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={k.itemText}>{each.label}</Text>
              {each.hint ? <Text style={k.hint}>{each.hint}</Text> : null}
            </View>
            <View style={k.mark}>{each.value === value ? <Check width={16} height={16} color={color.foreground} /> : null}</View>
          </Pressable>
        ))}
      </Animated.View>
    </Modal>
  );
}

/** segmented.tsx with `fill`: a capsule of choices, the picked one raised on fill-hover. */
export function Segmented<V extends string>({ label, value, options, disabled, onChange }: { label: string; value: V; options: readonly Option<V>[]; disabled?: boolean; onChange: (value: V) => void }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[k.segments, disabled && { opacity: opacity.disabled }]}>
      {options.map((each) => {
        const on = each.value === value;
        return (
          <Pressable
            key={each.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => !on && (haptic.select(), onChange(each.value))}
            style={({ pressed }) => [k.segment, on ? k.segmentOn : pressed && k.segmentPressed]}
          >
            <Text style={[k.segmentText, on && k.segmentTextOn]} numberOfLines={1}>{each.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

type Field = React.ComponentRef<typeof View>;
type Placed = Pick<Field, "measureInWindow">;
/** Where a focused field is brought up over the keyboard and the composer: the thread's list, for its rows' fields. */
export const Reveal = createContext<((field: Placed) => void) | undefined>(undefined);

/**
 * The thread's `Reveal`: once the keyboard is in, the list scrolls a field it covers, or the composer does, up over
 * them, and one the keyboard's lift took out over the top back under the bar there (`head`). `inset` is the list's at its newest end; `from`, its offset as the thread keeps it (inverted, past the inset).
 */
export function useReveal<T>(list: RefObject<FlatList<T> | null>, flat: boolean, inset: RefObject<number>, from: RefObject<number>, follow: RefObject<boolean>, pad: SharedValue<number>, head: number) {
  return useCallback((field: Placed) => void setTimeout(() => field.measureInWindow((_x, y, _w, h) => {
    const under = y + h + space(4) - (Dimensions.get("window").height - inset.current - pad.value);
    const by = under > 0 ? under : Math.min(0, y - head);
    if (by === 0) return;
    follow.current = false;
    const offset = flat ? Math.max(0, from.current + by) : Math.max(-inset.current, from.current - inset.current - by);
    list.current?.scrollToOffset({ offset, animated: true });
  }), 350), [flat, pad, head]);
}

/**
 * The one text field [D89]: input.tsx's filled capsule (a rounded box when `multiline`), the ring colour round it while
 * focused, the invalid one and its words under it on `error`; iOS's own clear button while editing. `bare`: inside a
 * Card's row, the row itself is the field, as iOS's grouped lists have it. `label` names it, and is its placeholder
 * when it has none. `secure` hides what's typed. `textStyle`: the words' own look (mono, bold, a taller box).
 */
export function Input({ label, value, onChange, error, secure, bare, multiline, placeholder, icon, ref, style, textStyle, ...rest }: Omit<TextInputProps, "onChange" | "onChangeText" | "secureTextEntry" | "value" | "style"> & { label: string; /** Left out, the field keeps its own text from `defaultValue`. */ value?: string; onChange: (text: string) => void; error?: string | null; secure?: boolean; bare?: boolean; icon?: ReactNode; ref?: Ref<React.ComponentRef<typeof TextInput>>; style?: ViewStyle; textStyle?: TextStyle }) {
  const [focused, setFocused] = useState(false);
  const reveal = useContext(Reveal);
  const box = useRef<Field>(null);
  return (
    <View ref={box} style={[{ gap: space(1.5) }, style]}>
      <View style={[k.field, multiline && (bare ? { alignItems: "flex-start" } : k.fieldTall), bare ? null : [k.box, multiline && { borderRadius: 16 }, focused && { borderColor: color.ring }, error ? { borderColor: color.invalid } : null], rest.editable === false && { opacity: opacity.disabled }]}>
        {icon}
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          placeholder={placeholder ?? label}
          placeholderTextColor={color.placeholder}
          value={value}
          onChangeText={onChange}
          secureTextEntry={secure}
          multiline={multiline}
          clearButtonMode={multiline ? "never" : "while-editing"}
          selectionColor={color.link}
          keyboardAppearance="dark"
          {...rest}
          onFocus={(e) => (setFocused(true), box.current && reveal?.(box.current), rest.onFocus?.(e))}
          onBlur={(e) => (setFocused(false), rest.onBlur?.(e))}
          style={[k.text, multiline && k.textTall, textStyle]}
        />
      </View>
      {error ? <Text accessibilityRole="alert" style={[k.error, bare && { paddingHorizontal: 0 }]}>{error}</Text> : null}
    </View>
  );
}

/**
 * The one card [D90]: Add project's look, iOS's inset-grouped list on the desktop palette: borderless, rounded 26, the
 * card fill on the page, an inset hairline between its rows. `inset`: where the hairline starts (52 clears a row's icon).
 */
export function Card({ children, inset = 16, style }: { children: ReactNode; inset?: number; style?: ViewStyle }) {
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <View style={[k.card, style]}>
      {rows.map((row, at) => (
        <Fragment key={isValidElement(row) ? row.key ?? at : at}>
          {at > 0 ? <View style={[k.hair, { marginLeft: inset }]} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

/** A labeled check or radio choice with a full touch target. */
export function Choice({ label, checked, disabled, radio, onPress }: {
  label: string; checked: boolean; disabled?: boolean; radio?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole={radio ? "radio" : "checkbox"} accessibilityState={{ checked, disabled }}
      disabled={disabled} onPress={() => (haptic.select(), onPress())} style={{ minHeight: touch, flexDirection: "row", alignItems: "center", gap: space(2), opacity: disabled ? opacity.disabled : 1 }}>
      <View style={{
        width: space(4.5), height: space(4.5), borderRadius: radio ? radius.capsule : radius.checkbox,
        borderWidth: 1, borderColor: checked ? color.toggleOn : color.input,
        backgroundColor: checked ? color.toggleOn : undefined, alignItems: "center", justifyContent: "center",
      }}>
        {checked ? radio ? <View style={{ width: space(1.5), height: space(1.5), borderRadius: radius.capsule, backgroundColor: color.foreground }} />
          : <Check width={12} height={12} color={color.foreground} /> : null}
      </View>
      <Text style={[text.sm, { color: color.foreground, flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  );
}

/** One column, two from the desktop's card-narrow width (grid.tsx): a phone's thread is narrower, so its cards stack. */
export function Grid({ children }: { children: ReactNode }) {
  const [wide, setWide] = useState(false);
  return (
    <View onLayout={event => setWide(event.nativeEvent.layout.width >= container.cardNarrow)} style={{ flexDirection: "row", flexWrap: "wrap", gap: space(3) }}>
      {Children.map(children, child => <View style={{ flexBasis: wide ? "45%" : "100%", flexGrow: 1, maxWidth: "100%" }}>{child}</View>)}
    </View>
  );
}

export function Table({ title, columns, cells, searchable }: TableProps) {
  const table = useTable({ columns, cells, searchable });
  // Columns past the right edge: the edge fades, so the table reads as one that scrolls sideways.
  const [more, setMore] = useState(false);
  const size = useRef({ view: 0, content: 0, x: 0 }).current;
  const edge = (change: Partial<typeof size>) => (Object.assign(size, change), setMore(size.content - size.view - size.x > 1));
  if (!columns.length) return null;
  const cell = { width: space(28), paddingHorizontal: space(2), paddingVertical: space(2) };
  return (
    <Card style={{ overflow: "hidden" }}>
      <View>
        {title ? <Text accessibilityRole="header" style={[text.sm, { color: color.foreground, padding: space(3) }]}>{title}</Text> : null}
        {searchable ? (
          <Input label={title ? `Search ${title}` : TABLE_WORDS.search} placeholder={TABLE_WORDS.search} value={table.query} onChange={table.search}
            autoCapitalize="none" style={{ paddingHorizontal: space(3), paddingBottom: space(2) }} />
        ) : null}
        <View>
          <ScrollView horizontal keyboardShouldPersistTaps="handled" scrollEventThrottle={32} onLayout={(e) => edge({ view: e.nativeEvent.layout.width })}
            onContentSizeChange={(content) => edge({ content })} onScroll={(e) => edge({ x: e.nativeEvent.contentOffset.x })}>
            <View>
              <View style={{ flexDirection: "row", backgroundColor: color.fillSubtle }}>
                {columns.map(({ key, label, sortable }, column) => {
                  const direction = table.sort?.key === key ? table.sort.direction : undefined;
                  const Icon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowDownUp;
                  return sortable ? (
                    <Pressable key={column} accessibilityRole="button"
                      accessibilityLabel={direction ? `Sort by ${label}, sorted ${direction}` : `Sort by ${label}`}
                      onPress={() => (haptic.select(), table.order(key))} style={[cell, { minHeight: touch, flexDirection: "row", alignItems: "center", gap: space(1) }]}>
                      <Text style={[text.xs, { flexShrink: 1, color: color.foreground }]}>{label}</Text>
                      <Icon width={14} height={14} color={color.mutedForeground} />
                    </Pressable>
                  ) : (
                    <View key={column} style={[cell, { minHeight: touch, justifyContent: "center" }]}>
                      <Text accessibilityRole="header" style={[text.xs, { color: color.mutedForeground }]}>{label}</Text>
                    </View>
                  );
                })}
              </View>
              {table.rows.map((row, index) => (
                <View key={index} style={{ flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.divider }}>
                  {row.map((value, column) => (
                    <View key={column} style={cell}>
                      {value.href ? <MarkdownLink url={value.href}>{value.text || value.href}</MarkdownLink> : (
                        <Text accessibilityLabel={`${columns[column]?.label}: ${value.text}`} style={[text.sm, { color: color.foreground }]}>{value.text}</Text>
                      )}
                    </View>
                  ))}
                </View>
              ))}
              {searchable && !table.rows.length ? <Text accessibilityLiveRegion="polite" style={[text.sm, { padding: space(3), color: color.mutedForeground }]}>{TABLE_WORDS.empty}</Text> : null}
            </View>
          </ScrollView>
          {more ? (
            <Svg pointerEvents="none" width={space(8)} height="100%" style={k.edge}>
              <Defs>
                <LinearGradient id="edge" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset={0} stopColor={color.card} stopOpacity={0} />
                  <Stop offset={1} stopColor={color.card} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#edge)" />
            </Svg>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

export function Stat({ label, value, delta }: { label: string; value: string; delta?: string }) {
  return (
    <View style={{ flexGrow: 1, minWidth: space(24), maxWidth: "100%" }}>
      <Card>
        <View style={{ padding: space(3), gap: space(1) }}>
          <Text style={[text.xs, dataStyles.quiet]}>{label}</Text>
          <Text style={[text.lg, dataStyles.ink, { fontVariant: ["tabular-nums"] }]}>{value}</Text>
          {delta ? <Text style={[text.xs, dataStyles.quiet]}>{delta}</Text> : null}
        </View>
      </Card>
    </View>
  );
}

export function KeyValueList({ title, items }: { title?: string; items: readonly { label: string; value: string }[] }) {
  return (
    <View style={{ gap: space(2) }}>
      {title ? <Heading title={title} /> : null}
      <Card>
        {items.map((item, index) => (
          <View key={index} style={{ flexDirection: "row", justifyContent: "space-between", gap: space(2), padding: space(3) }}>
            <Text style={[text.sm, dataStyles.quiet, { flexShrink: 1 }]}>{item.label}</Text>
            <Text style={[text.sm, dataStyles.ink, { flexShrink: 1, textAlign: "right" }]}>{item.value}</Text>
          </View>
        ))}
      </Card>
    </View>
  );
}

export function Badge({ label, tone }: { label: string; tone?: "success" | "warning" | "destructive" }) {
  const fill = tone === "success" ? color.successWash : tone === "warning" ? color.warningWash : tone === "destructive" ? color.destructiveWash : color.muted;
  const ink = tone === "success" ? color.success : tone === "warning" ? color.warning : tone === "destructive" ? color.destructive : color.foreground;
  return <Text style={[text.xs, { alignSelf: "flex-start", overflow: "hidden", borderRadius: radius.capsule, backgroundColor: fill, color: ink, paddingHorizontal: space(2), paddingVertical: space(0.5) }]}>{label}</Text>;
}

export function Kbd({ label }: { label: string }) {
  return <Text style={[text.xs, dataStyles.quiet, { alignSelf: "flex-start", fontFamily: mono, backgroundColor: color.fill, borderColor: color.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sm, paddingHorizontal: space(1) }]}>{label}</Text>;
}

export function Progress({ label, value }: { label: string; value: number }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: value }} style={{ gap: space(1.5) }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space(2) }}>
        <Text style={[text.sm, dataStyles.ink, { flexShrink: 1 }]}>{label}</Text>
        <Text style={[text.xs, dataStyles.quiet, { fontFamily: mono, fontVariant: ["tabular-nums"] }]}>{`${value}%`}</Text>
      </View>
      <View style={{ height: space(1), borderRadius: radius.capsule, backgroundColor: color.fillHover, overflow: "hidden" }}>
        <View style={{ height: "100%", width: `${value}%`, backgroundColor: color.progress }} />
      </View>
    </View>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <View style={{ gap: space(1), paddingVertical: space(3) }}>
      <Text style={[text.sm, dataStyles.ink]}>{title}</Text>
      {detail ? <Text style={[text.xs, dataStyles.quiet]}>{detail}</Text> : null}
    </View>
  );
}

export function Timeline({ events }: { events: readonly { title: string; time: string; detail?: string; current?: boolean }[] }) {
  return (
    <View>
      {events.map((event, index) => {
        const last = index === events.length - 1;
        return (
          <View key={index} style={dataStyles.event}>
            <Text style={dataStyles.time}>{event.time}</Text>
            <View style={dataStyles.rail} accessible={false}>
              <View style={[dataStyles.dot, event.current && dataStyles.now]} />
              {!last && <View style={dataStyles.join} />}
            </View>
            <View style={[dataStyles.what, !last && { paddingBottom: space(3) }]}>
              <Text style={[dataStyles.title, event.current && { fontWeight: fontWeight.medium }]}>{event.title}</Text>
              {event.detail ? <Text style={dataStyles.detail}>{event.detail}</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const dataStyles = StyleSheet.create({
  ink: { color: color.foreground },
  quiet: { color: color.mutedForeground },
  event: { flexDirection: "row", gap: space(2) },
  time: { width: space(11), paddingTop: 3, textAlign: "right", fontFamily: mono, fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  rail: { width: space(3), alignItems: "center" },
  dot: { marginTop: 7, width: space(2), height: space(2), borderRadius: radius.capsule, backgroundColor: color.timelinePast },
  now: { backgroundColor: color.foreground, boxShadow: `0 0 0 4px ${color.input}` },
  join: { width: 1, flex: 1, backgroundColor: color.scrim },
  what: { flex: 1, gap: space(0.5) },
  title: { fontSize: 17, color: color.timelineTitle },
  detail: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
});

/**
 * The pairing stills' look for a page's top [D105 D122]: a card with the thing's line-art, its name, how it stands now
 * (`live`), what the page is for (`line`) and its buttons (`children`), all centred.
 */
export function Hero({ art, title, live, line, children }: { art?: ReactNode; title?: string; live?: ReactNode; line?: string | null; children?: ReactNode }) {
  return (
    <View style={k.hero}>
      {art ? <View style={k.heroArt}>{art}</View> : null}
      {title ? <Text accessibilityRole="header" style={k.heroTitle} numberOfLines={2}>{title}</Text> : null}
      {live}
      {line ? <Text style={k.heroLine}>{line}</Text> : null}
      {children ? <View style={k.heroActs}>{children}</View> : null}
    </View>
  );
}

/** How something stands now, live: its state's dot before the words [D122]. */
export const Live = ({ tone, words, center }: { tone: "ready" | "needs" | "off"; words: string; center?: boolean }) => (
  <View style={[k.live, center && { justifyContent: "center" }]}>
    <StateDot tone={tone} />
    <Text style={[k.liveWords, center && { flexShrink: 1, flexGrow: 0 }]}>{words}</Text>
  </View>
);

/** The pairing pages' small heading over a card [D105 D122]. */
export const Heading = ({ title }: { title: string }) => <Text accessibilityRole="header" style={k.heading}>{title}</Text>;

// The desktop's 32×20 track and 16 thumb, at 1.375 for a finger.
const TRACK = { width: 44, height: 28 };
const THUMB = 22;
const THUMB_GAP = 3;

const k = StyleSheet.create({
  fade: { position: "absolute", top: 0, left: 0, right: 0 },
  edge: { position: "absolute", top: 0, right: 0, bottom: 0 },
  track: { ...TRACK, borderRadius: radius.capsule, justifyContent: "center" },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.capsule, backgroundColor: color.foreground, boxShadow: shadow.thumb },
  trigger: { flexDirection: "row", alignItems: "center", gap: space(1.5), height: 34, maxWidth: 200, paddingHorizontal: space(3.5), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.divider, backgroundColor: color.fillFaint },
  triggerOpen: { backgroundColor: color.fillSubtle },
  value: { flexShrink: 1, fontSize: 15, color: color.foreground },
  surface: { position: "absolute", padding: space(1), borderRadius: radius.menu, backgroundColor: color.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: color.popoverEdge, boxShadow: shadow.overlay },
  item: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44, paddingLeft: space(3), paddingVertical: space(2), borderRadius: radius.menuItem },
  itemOn: { backgroundColor: color.fill },
  itemText: { fontSize: 16, color: color.foreground },
  hint: { fontSize: 13, color: color.mutedForeground },
  mark: { width: 36, alignItems: "center" },
  segments: { flexDirection: "row", alignSelf: "stretch", gap: 2, padding: 3, borderRadius: radius.capsule, backgroundColor: color.fillSubtle },
  segment: { flex: 1, height: 34, alignItems: "center", justifyContent: "center", paddingHorizontal: space(2.5), borderRadius: radius.capsule },
  segmentOn: { backgroundColor: color.fillHover },
  segmentPressed: { backgroundColor: color.fill },
  segmentText: { fontSize: 14, fontWeight: fontWeight.medium, color: color.mutedForeground },
  segmentTextOn: { color: color.foreground },
  field: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44 },
  fieldTall: { alignItems: "flex-start", minHeight: 100 },
  box: { paddingHorizontal: 16, borderRadius: radius.capsule, borderWidth: 1, borderColor: "transparent", backgroundColor: color.fill },
  text: { flex: 1, alignSelf: "stretch", fontSize: 17, color: color.foreground, paddingVertical: 10 },
  textTall: { textAlignVertical: "top", paddingTop: 12 },
  error: { fontSize: 13, color: color.destructive, paddingHorizontal: 16 },
  card: { borderRadius: 22, backgroundColor: color.fillSubtle, overflow: "hidden" },
  hair: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  hero: { borderRadius: 22, backgroundColor: color.fillSubtle, paddingHorizontal: 18, paddingTop: 22, paddingBottom: 18, alignItems: "center", gap: 6 },
  heroArt: { marginBottom: 6 },
  heroTitle: { fontSize: 22, lineHeight: 27, fontWeight: "700", color: color.foreground, textAlign: "center" },
  heroLine: { fontSize: 15, lineHeight: 20, color: color.mutedForeground, textAlign: "center" },
  heroActs: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space(2), marginTop: 8 },
  live: { flexDirection: "row", alignItems: "center", gap: space(2) },
  liveWords: { flexGrow: 1, flexShrink: 1, fontSize: 14, lineHeight: 19, color: color.mutedForeground },
  heading: { fontSize: 15, fontWeight: "500", color: color.mutedForeground, paddingHorizontal: 4 },
});

/**
 * The rows fading out under the status bar and the floating bar, so none shows sharp behind the clock or the glass
 * buttons [D143]: the page's colour, whole behind the clock, gone a little under the bar. It takes no touches.
 */
export function TopFade({ top, head, bg = color.background }: { top: number; head: number; bg?: string }) {
  const id = useId();
  const fade = Math.max(16, head + 16 - top);
  return (
    <View pointerEvents="none" style={[k.fade, { height: top + fade }]}>
      {top > 0 ? <View style={{ height: top, backgroundColor: bg }} /> : null}
      <Svg width="100%" height={fade}>
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset={0} stopColor={bg} stopOpacity={1} />
            <Stop offset={0.25} stopColor={bg} stopOpacity={0.92} />
            <Stop offset={1} stopColor={bg} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height={fade} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
