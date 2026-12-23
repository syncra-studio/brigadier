import { useContext, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { type Cell, type TableProps, useTable } from "../../../../app/shared/a2ui/table";
import { WIDGET_WORDS as W } from "../../../../app/shared/a2ui/words";
import { TABLE_WORDS } from "../../../../app/shared/words";
import { ArrowDown, ArrowDownUp, ArrowUp } from "../../../../app/ui/src/icons";
import { DialogButton } from "../../Button";
import { haptic } from "../../haptics";
import { Badge, Input } from "../../kit";
import { color, container, space, touch } from "../../theme";
import { MarkdownLink } from "../Markdown";
import { s, useKept } from "../rows/parts";
import { b, Place, textWidth, useRoom } from "./block";

const GAP = space(3);
/** A column of words is no narrower than this before the table scrolls sideways. */
const LEAST = 88;

type Need = { least: number; want: number; words: boolean };

/** What a column needs: its longest word (a number, whole) and, given room, its longest line. */
function needOf(cells: Cell[], head: { label: string; sortable: boolean }, { numeric, narrow, room, scale }: { numeric: boolean; narrow: boolean; room: number; scale: number }): Need {
  const lines = cells.flatMap((cell) => [
    { words: cell.text || cell.href || "", size: 15, more: cell.tone ? space(4) : 0, whole: numeric },
    { words: cell.detail ?? "", size: 13, more: 0, whole: false },
    { words: (narrow && cell.narrow) || "", size: 13, more: 0, whole: false },
  ]).concat({ words: head.label, size: 13, more: head.sortable ? space(4) : 0, whole: false });
  const wide = (words: string, { size, more }: { size: number; more: number }) => textWidth(words, size) * scale + more;
  const cap = room * 0.6;
  const line = Math.max(...lines.map((each) => wide(each.words, each)));
  const word = Math.max(...lines.flatMap((each) => (each.whole ? [each.words] : each.words.split(/\s+/)).map((piece) => wide(piece, each))));
  const least = numeric ? word : Math.max(word, Math.min(line, LEAST * scale));
  return { least: Math.min(cap, least), want: Math.min(cap, line), words: !numeric };
}

/** Each column's width: what it wants, or less where that makes them all fit; past the least of each, the table scrolls sideways. */
function widthsOf(needs: Need[], room: number) {
  const sum = (of: (need: Need) => number) => needs.reduce((all, need) => all + of(need), 0);
  const [least, want] = [sum((need) => need.least), sum((need) => need.want)];
  if (least > room) return needs.map((need) => need.want);
  if (want > room) return needs.map((need) => need.least + ((need.want - need.least) * (room - least)) / (want - least));
  const takers = needs.some((need) => need.words) ? needs.filter((need) => need.words) : needs;
  const taken = takers.reduce((all, need) => all + need.want, 0);
  return needs.map((need) => need.want + (takers.includes(need) ? ((room - want) * need.want) / taken : 0));
}

function Shown({ cell, column, narrow, end }: { cell: Cell; column: string; narrow: boolean; end: boolean }) {
  const words = cell.text || cell.href || "";
  const under = [cell.detail, narrow && cell.narrow].filter((each) => typeof each === "string");
  const align = end && t.end;
  return (
    <View accessible={!cell.href} accessibilityLabel={cell.href ? undefined : `${column}: ${[words, ...under].filter(Boolean).join(", ")}`} style={end && { alignItems: "flex-end" }}>
      {cell.href ? <Text style={[b.words, align]}><MarkdownLink url={cell.href}>{words}</MarkdownLink></Text>
        : cell.tone && words ? <Badge label={words} tone={cell.tone === "secondary" ? undefined : cell.tone} /> : <Text style={[b.words, align]}>{words}</Text>}
      {under.map((line, index) => <Text key={index} style={[s.small, align]}>{line}</Text>)}
    </View>
  );
}

/** A table on the page itself, as the desktop's components/table.tsx: a few rows, then the rest on request. */
export function Table({ keep, ...props }: TableProps & { /** What its "Show all" is kept under. */ keep: string }) {
  const { label, columns, cells } = props;
  const [all, setAll] = useKept(`${keep}:all`);
  const table = useTable({ ...props, all });
  const { fontScale: scale } = useWindowDimensions();
  const [room, measure] = useRoom();
  const place = useContext(Place);
  // Columns past the right edge: the edge fades, so the table reads as one that scrolls sideways.
  const [more, setMore] = useState(false);
  const size = useRef({ view: 0, content: 0, x: 0 }).current;
  const edge = (change: Partial<typeof size>) => (Object.assign(size, change), setMore(size.content - size.view - size.x > 1));
  if (!columns.length) return null;
  const { rows, waiting, numeric } = table;
  const narrow = room < container.cardNarrow && columns.some((column) => column.wide);
  const shown = columns.map((column, at) => ({ ...column, at })).filter((column) => !narrow || !column.wide);
  // Every column a wide one: none can be left out.
  if (!shown.length) shown.push(...columns.map((column, at) => ({ ...column, at })));
  const inner = room - GAP * (shown.length - 1);
  // From every row, not the shown ones alone, so Show all moves no column.
  const widths = widthsOf(shown.map(({ at, width, ...head }) => {
    const need = needOf(cells.map((row) => row[at]!), head, { numeric: numeric[at]!, narrow, room, scale });
    return width ? { ...need, want: Math.max(need.least, (inner * width) / 100) } : need;
  }), inner);
  const fits = widths.reduce((sum, width) => sum + width, 0) <= inner + 1;
  const sorts = shown.some((column) => column.sortable);
  const search = label ? W.search(label) : TABLE_WORDS.search;
  const fade = place === "box" ? color.card : color.background;
  return (
    <View onLayout={measure} style={{ width: "100%", gap: space(2) }}>
      {table.find ? <Input label={search} placeholder={search} value={table.query} onChange={table.search} autoCapitalize="none" autoCorrect={false} /> : null}
      <View style={sorts && !table.find && { marginTop: -space(3) }}>
        <ScrollView horizontal scrollEnabled={!fits} showsHorizontalScrollIndicator={!fits} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
          onLayout={(event) => edge({ view: event.nativeEvent.layout.width })} onContentSizeChange={(content) => edge({ content })} onScroll={(event) => edge({ x: event.nativeEvent.contentOffset.x })}>
          <View accessibilityLabel={label || undefined}>
            <View style={[t.row, t.head]}>
              {shown.map(({ key, label: name, sortable, at }, index) => {
                const direction = table.sort?.key === key ? table.sort.direction : undefined;
                const Icon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowDownUp;
                const words = <Text accessibilityRole={sortable ? undefined : "header"} style={[s.small, s.shrink, numeric[at] && t.end, direction && { color: color.foreground }]}>{name}</Text>;
                const box = [t.name, { width: widths[index] }, numeric[at] && { justifyContent: "flex-end" as const }];
                return sortable ? (
                  <Pressable key={at} accessibilityRole="button" accessibilityLabel={direction ? `${W.sortBy(name)}, sorted ${direction}` : W.sortBy(name)}
                    onPress={() => (haptic.select(), table.order(at))} style={({ pressed }) => [box, { minHeight: touch }, pressed && { opacity: 0.6 }]}>
                    {words}
                    <View style={{ height: 18 * scale, justifyContent: "center" }}><Icon width={12} height={12} color={direction ? color.foreground : color.rowChevron} /></View>
                  </Pressable>
                ) : <View key={at} style={box}>{words}</View>;
              })}
            </View>
            {rows.map((row, index) => (
              <View key={index} style={[t.row, t.cells, index > 0 && t.rule]}>
                {shown.map(({ at, label: name }, place) => <View key={at} style={{ width: widths[place] }}><Shown cell={row[at]!} column={name} narrow={narrow} end={numeric[at]!} /></View>)}
              </View>
            ))}
            {Array.from({ length: waiting }, (_, index) => (
              <View key={`waiting-${index}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[t.row, t.cells, rows.length + index > 0 && t.rule]}>
                {shown.map(({ at }, place) => (
                  <View key={at} style={[{ width: widths[place] }, numeric[at] && { alignItems: "flex-end" }]}>
                    <View style={{ height: 20 * scale, justifyContent: "center" }}><View style={[t.bar, { width: space(14) }]} /></View>
                    {cells.some((row) => row[at]!.detail) ? <View style={{ height: 18 * scale, justifyContent: "center" }}><View style={[t.bar, { width: space(24) }]} /></View> : null}
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
        {more && !fits ? (
          <Svg pointerEvents="none" width={space(8)} height="100%" style={t.edge}>
            <Defs>
              <LinearGradient id="edge" x1="0" y1="0" x2="1" y2="0">
                <Stop offset={0} stopColor={fade} stopOpacity={0} />
                <Stop offset={1} stopColor={fade} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#edge)" />
          </Svg>
        ) : null}
      </View>
      {!rows.length && !waiting && table.query ? <Text accessibilityLiveRegion="polite" style={s.row}>{TABLE_WORDS.empty}</Text> : null}
      {table.more ? <View style={{ alignSelf: "flex-start" }}><DialogButton title={all ? W.showFewer : W.showAll(table.count)} variant="link-blue" size="inline" onPress={() => setAll(!all)} /></View> : null}
    </View>
  );
}

const t = StyleSheet.create({
  row: { flexDirection: "row", gap: GAP },
  head: { alignItems: "flex-end", borderBottomWidth: 1, borderBottomColor: color.border },
  name: { flexDirection: "row", alignItems: "flex-end", gap: space(1), paddingBottom: space(2) },
  cells: { alignItems: "flex-start", paddingVertical: space(2.5) },
  rule: { borderTopWidth: 1, borderTopColor: color.tableRule },
  end: { textAlign: "right", ...b.figures },
  bar: { height: space(3), maxWidth: "100%", borderRadius: space(1), backgroundColor: color.fillHover },
  edge: { position: "absolute", top: 0, right: 0, bottom: 0 },
});
