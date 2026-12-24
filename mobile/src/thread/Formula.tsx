// A reply's formulas, as the desktop's thread/math.tsx: drawn, in the text's colour and at KaTeX's size next to it, or
// as they were written when they can't be.
import { type ReactNode, useContext, useMemo, useState } from "react";
import { ScrollView, type StyleProp, StyleSheet, Text, type TextProps, type TextStyle, useWindowDimensions, View } from "react-native";
import { SvgAst } from "react-native-svg";
import { copyWords } from "../../../app/shared/code";
import { textOf } from "../../../app/shared/markdown";
import { displaySource, mathOf } from "../../../app/shared/math";
import { CopyButton } from "../Button";
import { color, mono, space, touch } from "../theme";
import { Cut, Full, FullButton, HIGH } from "./Full";
import { Depth, elements, holdsLink, Look, tagOf } from "./markdown-tree";
import { drawTex, type Drawn } from "./tex";

const SIZE = 1.21;
/** The app's largest text (modules/link/ios/TextCap.swift). */
export const LARGEST = 1.353;

/** The system font's height over and under its baseline, in ems. */
const [OVER, UNDER] = [0.952, 0.241];
/** How far iOS raises words in a line taller than their own; a view among them it leaves. */
const raised = ({ fontSize = 17, lineHeight = 0 }: TextStyle) => Math.max(0, (lineHeight - (OVER + UNDER) * fontSize) / 2);

/** A formula's em before the user's text size, less where it would be wider than its line, and that size. */
function useEm() {
  const { base, room } = useContext(Look);
  const depth = useContext(Depth);
  const { width, fontScale } = useWindowDimensions();
  const scale = Math.min(fontScale, LARGEST);
  const line = (room ?? width - space(4) * (3 + 2 * depth)) / scale;
  const em = (base.fontSize ?? 17) * SIZE;
  return { scale, emOf: (drawn: Drawn, fit: boolean) => (fit ? Math.min(em, line / drawn.width) : em) };
}

/** The formulas in a run of words, in its bold and links too. */
const formulasIn = (children: ReactNode): Drawn[] =>
  elements(children).flatMap((child) => {
    const math = tagOf(child) === "code" ? mathOf(textOf(child.props.node)) : null;
    const drawn = math && drawTex(math.tex, false);
    return drawn ? [drawn] : math ? [] : formulasIn(child.props.children);
  });

/** A run of a reply's words. iOS gives every line the height it's told, so one holding a tall formula has them all taller. */
export function Words({ children, style, ...rest }: { children?: ReactNode; style?: StyleProp<TextStyle> } & Pick<TextProps, "accessibilityRole">) {
  const look = useContext(Look);
  const { emOf } = useEm();
  const { fontSize = 17, lineHeight = 0 } = look.base;
  const more = formulasIn(children).map((each) => {
    const em = emOf(each, true);
    return Math.max(each.depth * em - UNDER * fontSize, (each.height - each.depth) * em - OVER * fontSize);
  });
  const needed = more.length ? (OVER + UNDER) * fontSize + 2 * Math.max(...more) : 0;
  const base = needed > lineHeight ? { ...look.base, lineHeight: needed } : look.base;
  const words = <Text {...rest} style={[base, style]} selectable={!holdsLink(children)}>{children}</Text>;
  return base === look.base ? words : <Look.Provider value={{ ...look, base }}>{words}</Look.Provider>;
}

function Picture({ drawn, em }: { drawn: Drawn; em: number }) {
  const { base } = useContext(Look);
  return <SvgAst ast={drawn.ast} override={{ width: drawn.width * em, height: drawn.height * em, color: base.color }} />;
}

/** One in a line of text; `plain` where it can't be drawn. */
export function Formula({ tex, source, plain }: { tex: string; source: string; plain: ReactNode }) {
  const { base } = useContext(Look);
  const { scale, emOf } = useEm();
  const drawn = drawTex(tex, false);
  if (!drawn) return plain;
  const em = emOf(drawn, true) * scale;
  // iOS stands a view on the line, so it's moved to the words' baseline and down by what hangs under it. The unseen
  // space keeps the line's height where the formula is alone on it.
  return (
    <>
      {"\u200b"}
      <View accessible accessibilityRole="image" accessibilityLabel={source} style={{ width: drawn.width * em, height: drawn.height * em, transform: [{ translateY: drawn.depth * em - raised(base) * scale }] }}>
        <Picture drawn={drawn} em={em} />
      </View>
    </>
  );
}

/** One on a line of its own, sideways when wider than the screen, a tall one cut. */
export function DisplayFormula({ tex, live }: { tex: string; live: boolean }) {
  const { scale, emOf } = useEm();
  const [big, setBig] = useState(false);
  const drawn = useMemo(() => (live ? null : drawTex(tex, true)), [tex, live]);
  if (live) return <View style={st.display}><Text style={st.coming}>Writing the formula</Text></View>;
  if (!drawn) return <Text style={st.source} selectable>{displaySource(tex)}</Text>;
  const em = emOf(drawn, false) * scale;
  const formula = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.display}>
      <View accessible accessibilityRole="image" accessibilityLabel={displaySource(tex)}>
        <Picture drawn={drawn} em={em} />
      </View>
    </ScrollView>
  );
  return (
    <>
      <Cut tall={drawn.height * em > HIGH} foot={(cut) => cut && <View style={st.foot}><FullButton onPress={() => setBig(true)} /></View>}>{formula}</Cut>
      {big ? <Full title="Formula" tools={<CopyButton text={displaySource(tex)} copied={copyWords(true)} size="bar" />} onClose={() => setBig(false)}>{formula}</Full> : null}
    </>
  );
}

const st = StyleSheet.create({
  // The room a short one takes, the same while it's written.
  display: { minWidth: "100%", minHeight: space(12), paddingVertical: space(1), alignItems: "center", justifyContent: "center" },
  foot: { alignItems: "flex-end", justifyContent: "center", height: touch },
  coming: { fontSize: 13, color: color.mutedForeground },
  source: { fontSize: 15, lineHeight: 20, fontFamily: mono, color: color.chatForeground },
});
