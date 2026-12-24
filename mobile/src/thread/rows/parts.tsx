// The thread rows' shared pieces, after the desktop's activity-row, line, labeled-divider, tip, error-line and error-state.
import { useNavigation } from "@react-navigation/native";
import { type ComponentType, type ReactNode, useContext, useEffect, useState } from "react";
import { Pressable, type StyleProp, StyleSheet, Text, type TextStyle, View } from "react-native";
import type { StepKind } from "../../../../app/shared/thread";
import { ChevronRight, ChevronRightAlt, EditPencil, File, Folder, Globe, type IconProps, Info, MagnifyingGlassSmSearch, RobotHead, Terminal, Tools, ToolsSkills } from "../../../../app/ui/src/icons";
import { DialogButton } from "../../Button";
import { Shimmer } from "../../compose/motion";
import { haptic } from "../../haptics";
import { openThread } from "../../mac/mac";
import { FindMarks, type Wash, washed } from "../Find";
import { useThreadSession } from "../session-context";
import { color, mono, space, text } from "../../theme";

// What the user opened stays open while its row scrolls out of the list and back, as the desktop's useKept;
// keyed by the open session too, since row ids (i2) repeat from one session to the next.
const kept = new Map<string, boolean>();
export function useKept(key: string, initial = false): [boolean, (open: boolean) => void] {
  const at = `${useThreadSession().id}:${key}`;
  const [open, setOpen] = useState(() => kept.get(at) ?? initial);
  return [open, (next) => (kept.set(at, next), setOpen(next))];
}

/** Opens another session's thread over this one, as a ref to it does. */
export function useOpenSession() {
  const navigation = useNavigation<{ push: (screen: "thread", params: { id: string; title: string }) => void }>();
  return (id: string, title: string) => {
    openThread(id);
    navigation.push("thread", { id, title });
  };
}

/** Live words, as the desktop's `shimmer`: the live text's colour, a band of light crossing it. */
export const Live = ({ children, style, label }: { children: ReactNode; style?: StyleProp<TextStyle>; label?: string }) => <Shimmer label={label} style={[s.row, style, { color: color.liveText }]}>{children}</Shimmer>;

/** "Read" in the row's colour, then its object ("blocks.ts") quieter; one line, cut at the column's edge; a live one shimmers. `wash`: find's, on the object, or on the only words; `verbWash`: on the verb before an object. */
export function Words({ verb, object, live = false, wash, verbWash }: { verb: string; object?: string | null; live?: boolean; wash?: Wash | null; verbWash?: Wash | null }) {
  if (live) return <Live style={s.shrink}>{object ? `${verb} ${object}` : verb}</Live>;
  return (
    <Text style={[s.row, s.shrink]} numberOfLines={1}>
      {washed(verb, object ? verbWash : wash)}
      {object ? <Text style={s.object}> {washed(object, wash)}</Text> : null}
    </Text>
  );
}

/** A row's icon before its words, in a 20-wide box a line high. */
export function Glyph({ children }: { children: ReactNode }) {
  return <View style={s.glyph} accessible={false}>{children}</View>;
}

/** One of the desktop's icons. */
export type IconType = ComponentType<IconProps>;

/** A desktop icon at the rows' 15 pt, in their grey unless tinted. */
export const RowIcon = ({ icon: Icon, size = 15, tint = color.mutedForeground }: { icon: IconType; size?: number; tint?: string }) => <Icon width={size} height={size} color={tint} />;

const ICONS: Record<StepKind, IconType> = {
  read: File,
  edit: EditPencil,
  list: Folder,
  search: MagnifyingGlassSmSearch,
  run: Terminal,
  web: Globe,
  agent: RobotHead,
  skill: ToolsSkills,
  other: Tools,
};

/** A step's icon, by its kind (or any symbol), as the desktop's activity-row StepIcon. */
export function StepIcon({ kind, icon = ICONS[kind ?? "other"] ?? ICONS.other }: { kind?: StepKind; icon?: IconType }) {
  return <Glyph><RowIcon icon={icon} /></Glyph>;
}

/** Turned a quarter while open, as the desktop's chevrons. */
const turned = (open: boolean) => (open ? { transform: [{ rotate: "90deg" }] } : null);

/** One row that doesn't open: the desktop's ROW. */
export function Line({ children }: { children: ReactNode }) {
  return <View style={s.line}>{children}</View>;
}

/** The desktop's Chevron, in the row's colour; always shown here, the phone having no hover to show it on. */
export const Chevron = ({ open, faint = false }: { open: boolean; faint?: boolean }) => (
  <View style={[s.chevron, turned(open)]} accessible={false}>
    <RowIcon icon={ChevronRightAlt} size={11} tint={faint ? color.faintForeground : color.mutedForeground} />
  </View>
);

/** A row that opens and shuts, its chevron after its words, then `trail`; `empty` while it has nothing to open to. */
export function Toggle({ open, label, onPress, children, trail, empty = false }: { open: boolean; label: string; onPress: () => void; children: ReactNode; trail?: ReactNode; empty?: boolean }) {
  return (
    <Pressable accessibilityRole="button" disabled={empty} accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onPress())} hitSlop={6} style={({ pressed }) => [s.line, pressed && { opacity: 0.6 }]}>
      {children}
      {!empty && <Chevron open={open} />}
      {trail ? <View style={s.trail}>{trail}</View> : null}
    </Pressable>
  );
}

/** A row that opens to its detail under it, the desktop's OpeningRow; `trail` shows after its chevron while it's shut; `wash`: find's, on the detail. */
export function Opening({ keep, label, children, detail, trail, initial, wash }: { keep: string; label: string; children: ReactNode | ((open: boolean) => ReactNode); detail: ReactNode; trail?: ReactNode; initial?: boolean; wash?: Wash | null }) {
  const [open, setOpen] = useKept(keep, initial);
  // A step of find to a match in its detail opens it.
  const at = useContext(FindMarks)?.at;
  const opens = goesIn(wash) ? at : undefined;
  useEffect(() => void (opens && setOpen(true)), [opens]);
  return (
    <View>
      <Toggle open={open} label={label} onPress={() => setOpen(!open)} trail={open ? undefined : trail}>
        {typeof children === "function" ? children(open) : children}
      </Toggle>
      {open && <View style={s.detail}>{detail}</View>}
    </View>
  );
}

/** The desktop's InfoTip: an ⓘ held to the line, 6 after the words; a tap shows its words (the phone has no hover). */
function Tip({ tip, shown, onPress }: { tip: string; shown: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tip} accessibilityState={{ expanded: shown }} onPress={() => (haptic.soft(), onPress())} hitSlop={8} style={[s.glyphSm, { marginLeft: space(1.5) }]}>
      <RowIcon icon={Info} size={13} />
    </Pressable>
  );
}

/**
 * A line across the thread between two hairlines, the desktop's ThreadLine (or InlineStatus, `inline`): its icon held to
 * the first line, the words, an ⓘ showing the rest under it; `live` shimmers.
 */
export function Divider({ icon, children, tip, live = false, inline = false, after, iconGap = space(2), label }: { icon?: IconType; children: ReactNode; tip?: string | null; live?: boolean; inline?: boolean; after?: ReactNode; /** After the icon: a ThreadLine's 8, a compaction's 12, a switch's 6. */ iconGap?: number; /** What VoiceOver reads where the words hold a logo. */ label?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <View>
      <View style={s.divider}>
        <View style={s.hair} />
        <View style={[s.middle, inline && { maxWidth: "80%" }]}>
          {icon && <View style={[s.glyphSm, { marginRight: iconGap }]}><RowIcon icon={icon} size={13} /></View>}
          {live ? <Live style={[s.label, s.center]} label={label}>{children}</Live> : <Text style={[s.row, s.label, s.center]} accessibilityLabel={label}>{children}</Text>}
          {tip ? <Tip tip={tip} shown={shown} onPress={() => setShown(!shown)} /> : null}
          {after}
        </View>
        <View style={s.hair} />
      </View>
      {shown && tip ? <Text style={[s.small, s.center]}>{tip}</Text> : null}
    </View>
  );
}

/** Whether a step of find went to a match in these words, so they show whole. */
export const goesIn = (wash: Wash | null | undefined) => Boolean(wash?.opens && wash.back >= 0);
/** `wash` for a row's line: the current match is its detail's alone (`inside`) once that shows, or a step opens it. */
export const lineWash = (wash: Wash | null, inside: Wash | null | undefined, open: boolean) => (wash && inside && inside.back >= 0 && (open || inside.opens) ? { ...wash, back: -1 } : wash);

/** Something that failed, said calmly: one red line, Try again where it can be, and Details opening the error's own words. */
export function ErrorState({ summary, details, wash, onRetry, actions }: { summary: string; details?: string | null; /** Find's, on the details. */ wash?: Wash | null; onRetry?: () => void; /** Before Try again: what its reason offers. */ actions?: ReactNode }) {
  const [opened, setOpen] = useState(false);
  const open = opened || goesIn(wash);
  const words = details?.trim() ?? "";
  return (
    <View style={{ gap: space(1) }}>
      <View style={s.wrap}>
        <ErrorLine error={summary} />
        {actions}
        {onRetry && (
          <DialogButton title="Try again" variant="link-blue" size="inline" onPress={onRetry} />
        )}
        {words ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Details" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), setOpen(!open))} hitSlop={6} style={s.with}>
            <Text style={[s.row, { color: color.mutedForeground }]}>Details</Text>
            <View style={turned(open)}><RowIcon icon={ChevronRight} size={11} /></View>
          </Pressable>
        ) : null}
      </View>
      {open && words ? <Text style={[s.code, text.xs, { color: color.liveTextQuiet }]} selectable>{washed(words, wash)}</Text> : null}
    </View>
  );
}

/** A red line, the desktop's ErrorLine at size sm; `xs` its default size. */
export const ErrorLine = ({ error, xs = false }: { error: string | null | undefined; xs?: boolean }) =>
  error ? <Text style={[xs ? text.xs : s.row, { color: color.destructive }]} accessibilityRole="alert">{error}</Text> : null;

/** What the phone can't draw yet: one quiet row. */
export const OnMac = () => <Text style={[s.row, s.object]}>Shown on your computer</Text>;

/** Lines shown before "Show all" on a long output. */
const CAP = 12;

/**
 * Long text in at most 12 lines (the newest with `tail`), a tap (or find, `wash`) showing all of it; `paint` colours a line. The phone's
 * stand-in for the desktop's boxes that scroll past 240: a scroll inside the thread's own scroll doesn't work by touch.
 */
export function Capped({ keep, text: words, tail = false, paint, wash, style }: { keep: string; text: string; tail?: boolean; wash?: Wash | null; paint?: (line: string) => TextStyle | undefined; style?: TextStyle }) {
  const [all, setAll] = useKept(`${keep}:all`);
  const lines = words.split("\n");
  const cut = !all && !goesIn(wash) && lines.length > CAP;
  const shown = cut ? (tail ? lines.slice(-CAP) : lines.slice(0, CAP)) : lines;
  const more = cut && (
    <DialogButton title={`Show all ${lines.length.toLocaleString()} lines`} variant="link-blue" size="inline" onPress={() => setAll(true)} />
  );
  return (
    <View style={{ gap: space(1) }}>
      {tail && more}
      <Text style={[s.code, style]} selectable>
        {paint ? shown.map((line, at) => <Text key={at} style={paint(line)}>{at ? `\n${line}` : line}</Text>) : washed(shown.join("\n"), wash)}
      </Text>
      {!tail && more}
    </View>
  );
}

/** A code box, titled or not, the desktop's ToolBox: a tool's input or output, what an approval asked. */
export function Box({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={s.box}>
      {title ? <Text style={[text.xs, { color: color.mutedForeground }]}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** A row's line: iOS's 15 on 20, its secondary grey. */
const LINE = 20;

export const s = StyleSheet.create({
  row: { fontSize: 15, lineHeight: LINE, color: color.mutedForeground },
  // A section's or date's label across the thread.
  label: { fontSize: 13, lineHeight: 18 },
  object: { color: color.rowObject },
  small: { fontSize: 13, lineHeight: 18, color: color.mutedForeground },
  code: { fontFamily: mono, ...text.code, color: color.foreground },
  shrink: { flexShrink: 1 },
  center: { flexShrink: 1, textAlign: "center" },
  line: { flexDirection: "row", alignItems: "flex-start", gap: space(2), minHeight: LINE },
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space(2.5) },
  glyph: { width: space(5), height: LINE, alignItems: "center", justifyContent: "center" },
  glyphSm: { width: space(3.5), height: LINE, alignItems: "center", justifyContent: "center" },
  chevron: { height: LINE, justifyContent: "center", marginLeft: -space(0.5) },
  trail: { flexDirection: "row", alignItems: "center", gap: space(1.5), height: LINE, marginLeft: space(1) },
  // Details and its chevron.
  with: { flexDirection: "row", alignItems: "center", gap: space(1) },
  detail: { gap: space(1), paddingVertical: space(1) },
  divider: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2) },
  middle: { flexDirection: "row", alignItems: "flex-start", flexShrink: 1 },
  hair: { height: 1, flex: 1, backgroundColor: color.border },
  box: { borderRadius: 14, backgroundColor: color.codeSurface, paddingHorizontal: space(3), paddingVertical: space(2) },
  // An opened group's steps: 12 apart on a rule under the row's icon, each at its words' start [D95].
  steps: { marginLeft: space(2), marginTop: space(3), gap: space(3), borderLeftWidth: 1, borderLeftColor: color.divider, paddingLeft: space(3.75) },
  // A line's own words under it, on the same rule (a handoff's note).
  note: { marginLeft: space(2), marginTop: space(1.5), borderLeftWidth: 1, borderLeftColor: color.divider, paddingLeft: space(3) },
});
