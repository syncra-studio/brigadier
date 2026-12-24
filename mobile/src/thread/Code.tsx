import { Directory, File, Paths } from "expo-file-system";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Pressable, ScrollView, type ScrollViewInstance, Share, StyleSheet, Text, type TextStyle, View } from "react-native";
import { codeFileName, copyWords, FOLDED_LINES, foldWords, isPage, isProse, languageName, LONG_LINES, linesWords, previewWords, wrapWords } from "../../../app/shared/code";
import { useHighlight } from "../../../app/shared/highlight";
import { foldedCode } from "../../../app/shared/markdown";
import { InView } from "../sheets/Sheet";
import { CopyButton, ToggleIconButton } from "../Button";
import { color, fontWeight, mono, space, syntax, touch } from "../theme";
import { ArrowCurvedLeft, ArrowUpRight, ChevronDown, ChevronUp, Code, Eye, FENCE_ICONS } from "../../../app/ui/src/icons";
import { Reveal } from "../kit";
import { CodePage } from "./CodePage";
import { FindMarks, type Hit, washHits } from "./Find";
import { Full, FullButton } from "./Full";
import { RowIcon, useKept } from "./rows/parts";

/** Code as a file in iOS's share sheet, the phone's Download; in a folder of its own, gone once the sheet closes. */
async function shareCode(code: string, name: string) {
  const folder = new Directory(Paths.cache, "share-code");
  try {
    folder.create({ idempotent: true });
    const file = new File(folder, name);
    file.write(code);
    await Share.share({ url: file.uri });
  } finally {
    if (folder.exists) folder.delete();
  }
}

/**
 * A reply's code block, as the desktop's thread/code.tsx draws it: its language (or `title`, the words after it, by
 * its kind's icon) and Copy over the code, coloured once it settles, folded when long; `keep` keeps the fold.
 * `live`: still being written, so no copy of half its text, and folded it shows its last lines as they come. Code
 * wraps when asked, prose always. `line`: a file opened at that line (from 1): unfolded, its lines whole, the line
 * marked and its sheet scrolled to it. `reply`: a reply's, with one button, Copy, or for a long one or a page its full
 * view, where a press on it leads too; `hits`: find's in `code`, which unfolds for the one stepped to; `full`: that view's, whole, which can be shared, and an HTML or SVG one seen as its page.
 */
export function CodeBlock({ code, language, title, keep, live, line, hits, reply = false, full = false }: { code: string; language: string; title?: string; keep: string; live: boolean; line?: number; hits?: Hit[]; reply?: boolean; full?: boolean }) {
  const [unfolded, setOpen] = useKept(line ? `${keep}:${line}` : keep, !!line);
  const goes = (useContext(FindMarks)?.opens && hits?.some((hit) => hit.current)) ?? false;
  const open = unfolded || goes;
  // Where it can be folded again, it stays open once find closes, so the place isn't lost.
  useEffect(() => void (goes && !reply && setOpen(true)), [goes]);
  const [wrap, setWrap] = useKept(`${keep}:wrap`);
  const [asked, setPaged] = useKept(`${keep}:page`);
  const [big, setBig] = useState(false);
  const page = !live && isPage(language, code);
  const paged = full && page && asked;
  const prose = isProse(language);
  const count = code.split("\n").length;
  // Folded sooner while it's written, or it would grow past the fold and drop back.
  const long = !full && count > (live ? FOLDED_LINES : LONG_LINES);
  // While it streams, the fold keeps to its newest lines so the writing stays in view; settled, to its first.
  const tail = long && !open && live;
  const shown = long && !open ? foldedCode(code, FOLDED_LINES, tail) : code;
  const { html, prefix } = useHighlight(shown, language, live);
  const drawn = useMemo(() => {
    const from = tail ? code.length - shown.length : 0;
    if (html === null || !shown.startsWith(prefix)) return washHits(shown, hits, from);
    return [...draw(runs(html), { hits, from }), washHits(shown.slice(prefix.length), hits, from + prefix.length)];
  }, [html, prefix, shown, hits]);
  const at = line && line <= count && open ? line : 0;
  // Inside what scrolls sideways, or a drag there would end as a press.
  const body = (
    <Pressable disabled={!reply} accessible={false} onPress={() => setBig(true)} style={st.pre}>
      {at ? <View pointerEvents="none" style={[st.mark, { top: (at - 1) * LINE_HEIGHT }]}><InView>{null}</InView></View> : null}
      <Text style={st.code} selectable>{drawn}</Text>
    </Pressable>
  );
  const icon = (title && FENCE_ICONS[language]) || Code;
  const name = title ?? languageName(language);
  const pre = (prose || wrap) && !at ? body : <Across>{body}</Across>;
  const tools = (
    <>
      {!prose && !at && !paged ? (
        <ToggleIconButton label={wrapWords(wrap)} on={wrap} size="bar" onPress={() => setWrap(!wrap)}>
          <RowIcon icon={ArrowCurvedLeft} tint={wrap ? color.foreground : color.chatForeground} />
        </ToggleIconButton>
      ) : null}
      {full && page ? (
        <ToggleIconButton label={previewWords(paged)} on={paged} size="bar" onPress={() => setPaged(!paged)}>
          <RowIcon icon={Eye} tint={paged ? color.foreground : color.chatForeground} />
        </ToggleIconButton>
      ) : null}
      {full && !live ? (
        <ToggleIconButton label="Share" on={false} size="bar" onPress={() => void shareCode(code, codeFileName(language, title)).catch(() => undefined)}>
          <RowIcon icon={ArrowUpRight} tint={color.chatForeground} />
        </ToggleIconButton>
      ) : null}
      {!live ? <CopyButton text={code} copied={copyWords(true, count > LONG_LINES ? count : undefined)} size="bar" /> : null}
    </>
  );
  if (full)
    return (
      <>
        <View style={[st.buttons, { justifyContent: "flex-end" }]}>{tools}</View>
        {paged ? <CodePage code={code} onSilent={() => setPaged(false)} /> : <View style={[st.card, { paddingTop: space(3) }]}>{pre}</View>}
      </>
    );
  const opens = long || page;
  return (
    <View style={st.card}>
      <View style={st.head}>
        <RowIcon icon={icon} tint={color.chatForeground} />
        <Text style={[st.name, title ? { color: color.foreground } : null]} numberOfLines={1}>{name}</Text>
        {long ? <Text style={st.lines}>{linesWords(count)}</Text> : null}
        <View style={[st.end, st.buttons]}>
          {!reply ? tools : opens ? <FullButton onPress={() => setBig(true)} /> : !live ? <CopyButton text={code} copied={copyWords(true)} size="bar" /> : null}
        </View>
      </View>
      <View>
        {pre}
        {long && !open ? <View pointerEvents="none" style={[st.fade, tail && st.fadeTop]} /> : null}
      </View>
      {long && !reply ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={st.fold}>
          <RowIcon icon={open ? ChevronUp : ChevronDown} size={13} />
          <Text style={st.foldWords}>{foldWords(open, count)}</Text>
        </Pressable>
      ) : null}
      {big ? <Full title={name} onClose={() => setBig(false)}><CodeBlock code={code} language={language} title={title} keep={keep} live={live} full /></Full> : null}
    </View>
  );
}

/** Long lines, scrolled sideways, to a word find goes to out of their sight too. */
function Across({ children }: { children: ReactNode }) {
  const reveal = useContext(Reveal);
  const scroll = useRef<ScrollViewInstance>(null);
  const from = useRef(0);
  const bring = useCallback<NonNullable<typeof reveal>>((field) => {
    field.measureInWindow((x) => {
      const { width } = Dimensions.get("window");
      if (x < space(8) || x > width * 0.75) scroll.current?.scrollTo({ x: Math.max(0, from.current + x - width / 2), animated: true });
    });
    reveal?.(field);
  }, [reveal]);
  return (
    <Reveal.Provider value={bring}>
      <ScrollView ref={scroll} horizontal onScroll={(e) => void (from.current = e.nativeEvent.contentOffset.x)} scrollEventThrottle={100} contentContainerStyle={st.wide}>{children}</ScrollView>
    </Reveal.Provider>
  );
}

/** A piece of the highlighter's HTML: text, or a span in its classes' colour. */
type Run = string | { style: TextStyle; runs: Run[] };
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'" };
const looks = new Map<string, TextStyle>();
/** A span's colour and fill as code.css gives its classes: every rule they match, the more specific over the rest. */
function lookOf(classes: string): TextStyle {
  const mine = new Set(classes.split(" "));
  const hits = Object.keys(syntax).filter((selector) => selector.split(".").every((name) => mine.has(name)));
  hits.sort((a, b) => a.split(".").length - b.split(".").length);
  return Object.assign({}, ...hits.map((selector) => syntax[selector]));
}
function runs(html: string): Run[] {
  const root: Run[] = [];
  const open = [root];
  for (const [, classes, words] of html.matchAll(/<span class="([^"]*)">|<\/span>|([^<]+)/g)) {
    if (words !== undefined) open.at(-1)!.push(words.replace(/&(amp|lt|gt|quot|#x27);/g, (_, name: string) => ENTITIES[name]!));
    else if (classes !== undefined) {
      if (!looks.has(classes)) looks.set(classes, lookOf(classes));
      const span = { style: looks.get(classes)!, runs: [] };
      open.at(-1)!.push(span);
      open.push(span.runs);
    } else if (open.length > 1) open.pop();
  }
  return root;
}
/** The runs with find's words washed; `at.from` moves on over `hits`' text as they're drawn. */
const draw = (list: Run[], at: { hits?: Hit[]; from: number }): ReactNode[] =>
  list.map((run, index) => {
    if (typeof run !== "string") return <Text key={index} style={run.style}>{draw(run.runs, at)}</Text>;
    const from = at.from;
    at.from += run.length;
    // Those behind are done with, so a long file's every run doesn't go through them all.
    while (at.hits?.length && at.hits[0]!.to <= from) at.hits = at.hits.slice(1);
    return washHits(run, at.hits, from);
  });

const LINE_HEIGHT = 20;
const st = StyleSheet.create({
  card: { overflow: "hidden", borderRadius: 14, backgroundColor: color.codeCard },
  head: { flexDirection: "row", alignItems: "center", height: 44, gap: space(2), paddingStart: space(4), paddingEnd: space(1) },
  name: { fontSize: 15, flexShrink: 1, fontWeight: fontWeight.medium, color: color.chatForeground },
  lines: { fontSize: 13, color: color.mutedForeground },
  end: { marginStart: "auto" },
  buttons: { flexDirection: "row", alignItems: "center", gap: space(2) },
  wide: { minWidth: "100%" },
  pre: { flexGrow: 1, paddingHorizontal: space(4), paddingBottom: space(3) },
  code: { fontSize: 13, lineHeight: LINE_HEIGHT, fontFamily: mono, color: color.chatForeground },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: space(11.5), experimental_backgroundImage: `linear-gradient(to top, ${color.codeCard}, transparent)` },
  fadeTop: { top: 0, bottom: undefined, experimental_backgroundImage: `linear-gradient(to bottom, ${color.codeCard}, transparent)` },
  mark: { position: "absolute", start: 0, end: 0, height: LINE_HEIGHT, backgroundColor: color.fillHover },
  fold: { flexDirection: "row", alignItems: "center", height: touch, gap: space(1.5), paddingHorizontal: space(3), borderTopWidth: 1, borderTopColor: color.divider },
  foldWords: { fontSize: 13, color: color.mutedForeground },
});
