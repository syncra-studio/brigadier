// A reply's table and what can be done with it, as the desktop's thread/table.tsx: seen whole, and copied there.
import { Children, isValidElement, type ReactNode, useContext, useMemo, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { copyWords } from "../../../app/shared/code";
import { textOf } from "../../../app/shared/markdown";
import { X } from "../../../app/ui/src/icons";
import { CopyButton } from "../Button";
import { color, fontWeight, space, touch } from "../theme";
import { LARGEST, Words } from "./Formula";
import { Cut, FullButton } from "./Full";
import { Round } from "./Image";
import { elements, Look, tagOf } from "./markdown-tree";

const said = (children: ReactNode): string =>
  Children.toArray(children)
    .map((part) => (isValidElement<{ node?: Parameters<typeof textOf>[0]; children?: ReactNode }>(part) ? (part.props.node ? textOf(part.props.node) : said(part.props.children)) : part))
    .join("");
/** The most a cell takes before the user's text size: enough for its longest word, at 10 a letter. */
const most = (children: ReactNode) => Math.max(CELL, Math.min(2 * CELL, 2 * space(3) + 10 * Math.max(...said(children).split(/\s+/).map((word) => word.length))));

/**
 * A table, sideways when wider than the screen: a column is as wide as its widest cell, and grows with it. `source`:
 * its Markdown, what Copy takes. A long one is cut; its full view holds Copy. While it's `live` its button's room is kept empty.
 * shortcut: a cell is at most 288 wide, 576 for a long word (the desktop's wraps to the chat's width), and a column never narrows while the reply streams.
 * shortcut: Copy gives Markdown, not cells, as the phone's clipboard takes one form at a time; both once expo-clipboard can.
 */
export function Table({ source, live, children }: { source: string; live: boolean; children: ReactNode }) {
  const look = useContext(Look);
  const [widths, setWidths] = useState<number[]>([]);
  const [big, setBig] = useState(false);
  const scale = Math.max(1, Math.min(useWindowDimensions().fontScale, LARGEST));
  const cells = useMemo(() => ({ ...look, base: { ...look.base, ...st.cellText }, room: CELL * scale - 2 * space(3) }), [look, scale]);
  const head = elements(children).some((part) => tagOf(part) === "thead");
  const rows = elements(children)
    .flatMap((part) => elements(part.props.children))
    .map((row, r) => (
      <View key={r} style={[st.row, r > 0 && { borderTopWidth: 1, borderTopColor: head && r === 1 ? color.border : color.tableRule }]}>
        {elements(row.props.children).map((cell, c) => (
          <View
            key={c}
            style={[st.cell, { maxWidth: Math.max(most(cell.props.children) * scale, widths[c] ?? 0) }, widths[c] ? { minWidth: widths[c] } : null]}
            onLayout={({ nativeEvent }) => {
              const width = Math.ceil(nativeEvent.layout.width);
              setWidths((now) => ((now[c] ?? 0) >= width ? now : Object.assign([...now], { [c]: width })));
            }}
          >
            <Words style={[tagOf(cell) === "th" && st.strong, { textAlign: cell.props.style?.textAlign }]}>{cell.props.children}</Words>
          </View>
        ))}
      </View>
    ));
  const copy = <CopyButton text={source} copied={copyWords(true)} size="bar" />;
  return (
    <Look.Provider value={cells}>
      <Cut
        foot={(cut) => (
          <View style={st.foot}>
            {cut ? <Text style={st.count}>{rows.length - (head ? 1 : 0)} rows</Text> : null}
            {live ? null : <View style={st.end}><FullButton onPress={() => setBig(true)} /></View>}
          </View>
        )}
      >
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View>{rows}</View>
        </ScrollView>
      </Cut>
      {big ? (
        <Modal visible animationType="fade" supportedOrientations={["portrait", "landscape"]} onRequestClose={() => setBig(false)}>
          <SafeAreaView edges={["top", "left", "right"]} style={st.whole}>
            <View style={st.bar}>
              <Round icon={X} label="Close" onPress={() => setBig(false)} />
              {copy}
            </View>
            <ScrollView horizontal contentContainerStyle={st.wide}>
              <ScrollView stickyHeaderIndices={head ? [0] : undefined} contentContainerStyle={st.tall}>
                {rows.map((row, r) => (r ? row : <View key="head" style={st.head}>{row}</View>))}
              </ScrollView>
            </ScrollView>
          </SafeAreaView>
        </Modal>
      ) : null}
    </Look.Provider>
  );
}

const CELL = space(72);
const st = StyleSheet.create({
  row: { flexDirection: "row" },
  cellText: { fontSize: 15, lineHeight: 20 },
  strong: { fontWeight: fontWeight.semibold },
  cell: { minWidth: space(24), paddingHorizontal: space(3), paddingVertical: space(2) },
  foot: { flexDirection: "row", alignItems: "center", height: touch, paddingStart: space(3) },
  count: { fontSize: 13, color: color.mutedForeground },
  end: { marginStart: "auto" },
  whole: { flex: 1, backgroundColor: color.background },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(4), paddingVertical: space(2) },
  wide: { minWidth: "100%", paddingHorizontal: space(1) },
  tall: { paddingBottom: space(10) },
  head: { backgroundColor: color.background },
});
