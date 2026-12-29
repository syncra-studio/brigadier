// A reply's markdown through the desktop's own pipeline (thread/markdown.tsx: react-markdown, remark-gfm, remark-breaks,
// its refs and callouts), each element drawn as thread/markdown.css draws it, each fence as the card it is [D98, D102].
import { Children, createContext, Fragment, memo, type ReactNode, useContext, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, type TextStyle, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { calloutLabel, callouts, calloutWarns, codeWord, definitionsOf, fenceMeta, fenceOf, linkPath, nestUnderItems, type Node, openFence, pathOf, remarkRefs, settle, textOf, VIDEO_FILE } from "../../../app/shared/markdown";
import { mathInText, mathOf, writtenMath } from "../../../app/shared/math";
import { designCommentAt } from "../../../app/shared/chips";
import { copyWords } from "../../../app/shared/code";
import { unmarked } from "../../../app/shared/find";
import { holdLink, openLink } from "../browser/links";
import { haptic } from "../haptics";
import { say } from "../lists/actions";
import { color, fontWeight, leading, mono, radius, space, spacing, text as type } from "../theme";
import { CodeBlock } from "./Code";
import { Diagram } from "./Diagram";
import { DisplayFormula, Formula, Words } from "./Formula";
import { Table } from "./Table";
import { Check, Eye, Info, Quote as QuoteMark, Warning } from "../../../app/ui/src/icons";
import { RowIcon } from "./rows/parts";
import { CommandIcon, MentionSymbol } from "../compose/KindIcons";
import { chipTone, type Command } from "../compose/Menus";
import type { Named } from "../compose/parts";
import type { Mention } from "../../../app/shared/menus";
import { RefWord } from "./Refs";
import { Inline, InlineImage, InlineImages } from "../powers/View";
import { pictureRows, rowPictures } from "../../../app/shared/picture-rows";
import { Draft, MessageCard, MessageFrame, WritingCard } from "./ReplyCards";

/** Shows an image a reply names by its path on the Mac; none where nothing can (the user's own bubble, a thought). */
import { ViewImage } from "./view-image";
import { type Hit, Mark, useWash, washEach, washHits } from "./Find";
import { asWhole, box, boxOf, collapse, Depth, elements, Look, markHits, nodeHits, partsOf, splitBlocks, tagOf } from "./markdown-tree";
const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?|svg)$/i;
/** Where a fence still being written ends inside the active chunk (-1: none), isolated so finished blocks never re-render on tokens. */
const OpenEnd = createContext(-1);
/** Chunk index in a split reply so code/card fold keys stay unique and stable from streaming through completion. */
const ChunkIndex = createContext(0);
/** The chunk's own Markdown, how far into its block it starts, and whether it's the end of a reply still being written. */
const Written = createContext({ source: "", from: 0, tail: false });
/** The marker of the item being drawn. */
const Marker = createContext("");
/** Inside a link: a tap there is the link's, so an inline code in it is the link's words, never a ref of its own. */
const InLink = createContext(false);

/**
 * A code span, markdown.css's rounded-sm box px-1.5 each side, as the desktop's [D140]. iOS fills a nested text's
 * background only as a square box, so the box is views in the text, one for each piece the line may break after (a
 * space, a `/`, or every 12 characters of an unbroken run, as markdown.css's wrap-break-word breaks one a line can't
 * hold; a piece wider than its line would wrap inside its own box): the first rounded at its start, the last at its
 * end, as a span the browser cuts over two lines. A tap on any piece copies `copies`, all of the code; in a link it's the link's.
 * Inline views drop from a text's long-press Copy.
 */
function Code({ text, copies = text, hits }: { text: string; copies?: string; hits?: Hit[] }) {
  const inLink = useContext(InLink);
  const { bubble, base } = useContext(Look);
  const pieces = text.match(/[^\s/]{1,12}[\s/]*|[\s/]+/g) ?? [text];
  const copy = () => void Clipboard.setStringAsync(copies).then(() => (haptic.success(), say(copyWords(true))), () => {});
  let from = 0;
  return pieces.map((piece, at) => (
    // A long press is the words' own Copy: taken here, so letting go of it copies nothing.
    <Pressable key={at} accessible={false} disabled={inLink} onPress={copy} onLongPress={() => {}} style={[st.codeBox, bubble && st.bubbleCode, at === 0 && st.codeStart, at === pieces.length - 1 && st.codeEnd]}>
      <Text style={[st.inlineCode, { color: base.color }]}>{washHits(piece, hits, (from += piece.length) - piece.length)}</Text>
    </Pressable>
  ));
}

/** An inline code as its ref; inside a link the link's words; in the user's bubble, a chip typed between backticks shows as itself, as the desktop's. */
function InlineCode({ text, hits }: { text: string; hits?: Hit[] }) {
  const { chips } = useContext(Look);
  const inLink = useContext(InLink);
  if (chips && /\[@\]\(chip:\d+\)/.test(text)) {
    const whole = text.replace(/\[@\]\(chip:(\d+)\)/g, (_, at) => chips[Number(at)]?.label ?? "");
    return text.split(/\[@\]\(chip:(\d+)\)/).map((piece, at) => {
      const chip = at % 2 ? chips[Number(piece)] : undefined;
      return chip ? <ChipWord key={at} chip={chip} /> : at % 2 || !piece ? null : <Fragment key={at}><Code text={piece} copies={whole} /></Fragment>;
    });
  }
  const math = mathOf(text);
  const code = <Code text={math?.source ?? text} hits={math ? undefined : hits} />;
  if (math) return <Formula {...math} plain={code} />;
  return inLink ? code : <RefWord word={codeWord(text)} plain={code} />;
}

/** A sent command or mention, in place as the desktop's ComposerChip: its kind's icon and its name, in its tone. No line ends between the two (\u2060, \u202f with a hair's gap). */
function ChipWord({ chip }: { chip: Named }) {
  if (chip.kind === "element") return <Text style={{ color: chipTone(chip) }}>{chip.label}</Text>;
  // The user's own words: its place stands out, its words read on.
  if (chip.kind === "design") return <Text><Text style={{ color: color.link }}>{designCommentAt(chip)}</Text>{` ${chip.text}`}</Text>;
  if (chip.kind === "pick") return <Text><Text style={{ color: color.link }}>{`Pick · ${chip.name}`}</Text>{chip.note && ` ${chip.note}`}</Text>;
  if (chip.kind === "quote") return <Text style={{ color: color.link }}><QuoteMark className="size-icon-sm" color={color.link} />{`\u202f${chip.label.slice(1, -1)}`}</Text>;
  const command = chip.kind === "command";
  const name = command || ["note", "chat", "tab", "plugin"].includes(chip.type) ? chip.label : chip.label.slice(chip.label.lastIndexOf("/") + 1);
  return (
    <Text style={{ color: chipTone(chip) }}>
      {command ? <CommandIcon command={{ id: chip.id, kind: chip.type as Command["kind"], label: chip.label, instant: false }} sm /> : <MentionSymbol item={chip as Mention} size={spacing.iconSm} />}
      {`\u2060${name}`}
    </Text>
  );
}

/** A link that opens in Brigadier's browser (src/browser/links.ts), mail in Mail; an image's path shows it; a `#section` or any other path can't open on the phone, so it reads as text. */
function Link({ url, children }: { url: string; children: ReactNode }) {
  const view = useContext(ViewImage);
  const { onLink, chips } = useContext(Look);
  const chip = url.startsWith("chip:") ? chips?.[Number(url.slice(5))] : undefined;
  if (chip) return <ChipWord chip={chip} />;
  const web = /^(https?:|mailto:)/i.test(url);
  const path = web ? "" : pathOf(url);
  const video = VIDEO_FILE.test(path);
  // A video plays in iOS's own player (QuickLook), as the desktop's plays in place.
  if (view && (IMAGE.test(path) || video)) {
    return (
      <Text style={st.link} accessibilityRole="link" onPress={() => view(path)}>
        {children}
      </Text>
    );
  }
  if (url.startsWith("#")) return <Text style={st.link}>{children}</Text>;
  if (!web) return <Text style={[st.inlineCode, st.codeBox]}>{children}</Text>;
  return (
    <Text style={st.link} accessibilityRole="link" onPress={() => (onLink ? onLink(url) : openLink(url))} onLongPress={() => holdLink(url)}>
      {children}
    </Text>
  );
}

// markdown.css's margins, top and bottom, by block: a paragraph's gap, a heading's own, a table's, a code card's.
const PARAGRAPH: [number, number] = [space(3.5), space(3.5)];
const MARGINS: Record<string, [number, number]> = {
  p: PARAGRAPH,
  ul: PARAGRAPH,
  ol: PARAGRAPH,
  blockquote: PARAGRAPH,
  hr: PARAGRAPH,
  section: PARAGRAPH,
  h1: [space(3.5), space(2)],
  h2: [space(3.5), space(2)],
  h3: [space(3.5), space(2)],
  h4: [space(3.5), space(1)],
  h5: [space(3), space(1)],
  h6: [space(3), space(1)],
  table: [space(3), space(3)],
  figure: [space(3), space(3)],
  pre: [space(4.5), space(4.5)],
  math: [space(3.5), space(3.5)],
  // A reply's card, the code card's frame (reply-cards.tsx FRAME).
  card: [space(3), space(3)],
};
const LIST = /^[uo]l$/;
/** The gap between two blocks, as CSS collapses their margins, with markdown.css's exceptions. */
function gap(before: string, after: string, inItem: boolean): number {
  // What follows a heading sits its gap under it.
  if (/^h[1-4]$/.test(before)) return MARGINS[before]![1];
  // A child list sits as close to its item as the next item does; a lead-in line sits on its list.
  const top = inItem && LIST.test(after) ? space(0.5) : before === "p" && LIST.test(after) ? space(1) : (MARGINS[after]?.[0] ?? 0);
  const bottom = before === "p" && LIST.test(after) ? space(1) : (MARGINS[before]?.[1] ?? 0);
  return Math.max(top, bottom);
}

/** Blocks one under another at markdown.css's gaps; the words between them (a tight list item's) are one text. */
function Flow({ children, inItem = false, style }: { children: ReactNode; inItem?: boolean; style?: object }) {
  const openEnd = useContext(OpenEnd);
  const out: { tag: string; node: ReactNode }[] = [];
  let run: ReactNode[] = [];
  const flush = () => {
    if (run.some((child) => typeof child !== "string" || child.trim())) out.push({ tag: "", node: <Words>{run}</Words> });
    run = [];
  };
  for (const child of Children.toArray(children)) {
    const tag = tagOf(child);
    if (tag && (tag in MARGINS || tag === "div")) {
      flush();
      const [{ props }] = elements(child) as [ReturnType<typeof elements>[number]];
      const { node } = props;
      const kind = tag === "pre" && node ? fenceIn(node, openEnd).fence.kind : "code";
      // GFM's footnotes heading is never shown.
      if (!props.className?.includes("sr-only")) out.push({ tag: kind === "code" || kind === "diagram" ? tag : kind === "math" ? kind : "card", node: child });
    } else run.push(child);
  }
  flush();
  return (
    <View style={style}>
      {out.map((block, at) => (
        <View key={at} style={at ? { marginTop: gap(out[at - 1]!.tag, block.tag, inItem) } : null}>
          {block.node}
        </View>
      ))}
    </View>
  );
}

/** A heading in the text's own face, 1.5, 1.25 and 1.125 of its size, at the desktop's line heights [D88]. */
const HEADINGS: Record<number, [number, number]> = { 1: [1.5, 1.3333], 2: [1.25, 1.4], 3: [1.125, 1.5556], 4: [1, leading.normal] };
function Heading({ level, children }: { level: number; children: ReactNode }) {
  const look = useContext(Look);
  const { base } = look;
  const [scale, line] = HEADINGS[level] ?? [0, 0];
  const em = (base.fontSize ?? 17) * scale;
  const size = scale ? { fontSize: em, lineHeight: em * line } : { fontSize: 15, lineHeight: 20 };
  return (
    <Look.Provider value={{ ...look, base: { ...base, ...size, fontWeight: level === 6 ? fontWeight.medium : fontWeight.semibold } }}>
      <Words accessibilityRole="header">{children}</Words>
    </Look.Provider>
  );
}

function List({ ordered, start, children }: { ordered: boolean; start?: number; children: ReactNode }) {
  const depth = useContext(Depth);
  return (
    <Depth.Provider value={depth + 1}>
      <View style={st.list}>
        {elements(children).map((item, at) => (
          <Marker.Provider key={at} value={ordered ? `${(start ?? 1) + at}.` : depth ? "circle" : "disc"}>
            {item}
          </Marker.Provider>
        ))}
      </View>
    </Depth.Provider>
  );
}

/** A check list item's words, without the box GFM puts before them: Item draws it where the dot was. */
const unboxed = (children: ReactNode): ReactNode => {
  const all = Children.toArray(children);
  return tagOf(all[0]) === "input" ? all.slice(all[1] === " " ? 2 : 1) : children;
};

function Item({ node, children }: { node?: Node; children: ReactNode }) {
  const { base } = useContext(Look);
  const marker = useContext(Marker);
  const task = boxOf(node);
  const done = Boolean(task?.properties?.checked);
  return (
    <View style={st.item}>
      {task ? (
        <View accessible accessibilityRole="image" accessibilityLabel={done ? "Done" : "Not done"} style={[st.marker, st.dotBox, { height: base.lineHeight }]}>
          <View style={[st.check, done && st.checked]}>{done ? <RowIcon icon={Check} size={10} tint={color.background} /> : null}</View>
        </View>
      ) : marker === "disc" || marker === "circle" ? (
        <View style={[st.marker, st.dotBox, { height: base.lineHeight }]}>
          <View style={[st.dot, marker === "circle" ? st.circle : { backgroundColor: base.color }]} />
        </View>
      ) : (
        <Text style={[base, st.marker, st.strong]}>{marker} </Text>
      )}
      <Flow inItem>{unboxed(children)}</Flow>
    </View>
  );
}

/** Someone's words, set off by a rounded bar; a GitHub alert is a callout, the bar and its icon on the first line [D477]. */
function Quote({ node, children }: { node?: Node; children: ReactNode }) {
  const look = useContext(Look);
  const kind = node?.properties?.dataCallout;
  const bar = <View style={st.bar} />;
  if (!kind) {
    return (
      <Look.Provider value={{ ...look, base: { ...look.base, color: color.mutedForeground } }}>
        <View style={st.quote}>
          {bar}
          <Flow>{children}</Flow>
        </View>
      </Look.Provider>
    );
  }
  const warn = calloutWarns(kind);
  return (
    <View style={[st.quote, st.callout]}>
      {bar}
      <View style={{ height: look.base.lineHeight, justifyContent: "center" }} accessible accessibilityLabel={calloutLabel(warn)}>
        <RowIcon icon={warn ? Warning : Info} size={17} tint={warn ? color.warning : color.mutedForeground} />
      </View>
      <Flow style={st.grow}>{children}</Flow>
    </View>
  );
}

/** A fence's language, code and what it draws; past `openEnd`, the text ends inside it: it's still being written [D520]. */
function fenceIn(pre: Node, openEnd: number) {
  const live = openEnd >= 0 && (pre.position?.end.offset ?? 0) >= openEnd;
  const { language, meta, text } = fenceMeta(pre) ?? { language: "", meta: undefined, text: "" };
  return { language, live, said: text.replace(/\n$/, ""), fence: fenceOf(language, meta, text, live) };
}

/** A fence as the card it is, or a code block; its fold kept by where it starts, as the desktop's. */
function Pre({ node }: { node?: Node }) {
  const { base, keep } = useContext(Look);
  const openEnd = useContext(OpenEnd);
  const chunk = useContext(ChunkIndex);
  const { from } = useContext(Written);
  if (node?.children?.[0]?.tagName !== "code") return null;
  const { language, live, said, fence } = fenceIn(node, openEnd);
  const at = `${keep}:${chunk}:${from + (node.position?.start.offset ?? 0)}`;
  if (fence.kind === "preview") {
    return (
      <Draft icon={<RowIcon icon={Eye} />} title={fence.title} text={said} live={live}>
        <View style={st.preview}>
          <Markdown text={said} style={base} keep={at} streaming={live} />
        </View>
      </Draft>
    );
  }
  if (fence.kind === "message") return fence.message ? <MessageCard {...fence.message} base={base} /> : <MessageFrame />;
  if (fence.kind === "writing") return <WritingCard title={fence.title} text={said} base={base} live={live} />;
  if (fence.kind === "diagram") return <Diagram code={said} keep={at} live={live} />;
  if (fence.kind === "math") return <DisplayFormula tex={said} live={live} />;
  return <CodeBlock code={said} language={language} title={fence.title} keep={at} live={live} hits={nodeHits.get(node)} reply />;
}

/** A table with its Markdown as it was written, and whether it's still being written. */
function Sheet({ node, children }: { node?: Node; children: ReactNode }) {
  const { source, tail } = useContext(Written);
  const { start, end } = node?.position ?? {};
  const written = writtenMath(source.slice(start?.offset ?? 0, end?.offset)).replace(/^[ \t>]+/gm, "");
  return <Table source={written} live={tail && (end?.offset ?? 0) >= source.trimEnd().length}>{children}</Table>;
}

const components: Components = {
  div: ({ children }) => <Flow>{children}</Flow>,
  section: ({ children }) => <Flow>{children}</Flow>,
  // A paragraph that is only an image draws it in place, as the desktop's ReplyImage [D140].
  p: ({ node, children }) => {
    const parts = ((node as Node | undefined)?.children ?? []).filter((each) => !(each.type === "text" && !each.value?.trim()));
    const image = parts.length === 1 && parts[0]!.tagName === "img" ? (parts[0]!.properties as { src?: unknown; alt?: unknown }) : undefined;
    // A web image stays a link to the browser: only a path is the Mac's to read.
    const local = image && !/^([a-z][a-z0-9+.-]+:(?!\/\/\/)|\/\/)/i.test(String(image.src ?? "")) && IMAGE.test(pathOf(String(image.src ?? "")));
    const words = <Words>{unboxed(children)}</Words>;
    return local ? <InlineImage src={String(image!.src ?? "")} alt={String(image!.alt ?? "")} fallback={words} /> : words;
  },
  // Only a row of pictures (pictureRows).
  figure: ({ node }) => <InlineImages pictures={rowPictures(node as Node | undefined)} />,
  h1: ({ children }) => <Heading level={1}>{children}</Heading>,
  h2: ({ children }) => <Heading level={2}>{children}</Heading>,
  h3: ({ children }) => <Heading level={3}>{children}</Heading>,
  h4: ({ children }) => <Heading level={4}>{children}</Heading>,
  h5: ({ children }) => <Heading level={5}>{children}</Heading>,
  h6: ({ children }) => <Heading level={6}>{children}</Heading>,
  ul: ({ children }) => <List ordered={false}>{children}</List>,
  ol: ({ children, start }) => <List ordered start={start}>{children}</List>,
  li: ({ node, children }) => <Item node={node as Node | undefined}>{children}</Item>,
  blockquote: ({ node, children }) => <Quote node={node as Node | undefined}>{children}</Quote>,
  hr: () => <View style={st.rule} />,
  table: ({ node, children }) => <Sheet node={node as Node | undefined}>{children}</Sheet>,
  pre: ({ node }) => <Pre node={node as Node | undefined} />,
  // A word or whole inline code the session knows is its ref (Refs.tsx).
  span: ({ node, children }) => {
    const word = (node as Node | undefined)?.properties?.dataRef;
    return word === undefined ? children : <RefWord word={word} plain={children} />;
  },
  code: ({ node }) => <InlineCode text={textOf(node as Node | undefined)} hits={node && nodeHits.get(node)} />,
  // A link to a file or session the answer's refs know is its ref, as the desktop's; a web, mail or anchor link stays a link.
  a: ({ href, children }) => {
    const link = <Link url={href ?? ""}>{children}</Link>;
    return <InLink.Provider value>{!href || /^(https?:|mailto:|#|chip:)/i.test(href) ? link : <RefWord word={linkPath(href)} label={children} plain={link} />}</InLink.Provider>;
  },
  img: ({ src, alt }) => <Link url={String(src ?? "")}>{alt || String(src ?? "").split("/").pop()}</Link>,
  strong: ({ children }) => <Text style={st.strong}>{children}</Text>,
  em: ({ children }) => <Text style={st.em}>{children}</Text>,
  del: ({ children }) => <Text style={st.del}>{children}</Text>,
  sup: ({ children }) => <Text style={st.sup}>{children}</Text>,
  br: () => "\n",
  // A word find found.
  mark: ({ node, children }) => <Mark current={Boolean(node && nodeHits.get(node)?.[0]?.current)}>{children}</Mark>,
  // Item draws the box; it stays allowed so its item can find it.
  input: () => null,
};
const allowed = [...Object.keys(components), "thead", "tbody", "tr", "th", "td"];
// Links keep any target: Link opens only web ones and shows a Mac path's image.
const keepUrl = (url: string) => url;
const REMARK_PLUGINS = [remarkGfm, remarkBreaks, remarkRefs];
const REHYPE_PLUGINS = [callouts, collapse, box];
/** A reply's: its pictures that follow each other in a row; `true`, its end while it's written. */
const [ROWS, OPEN_ROWS] = [false, true].map((open) => [callouts, collapse, pictureRows(open), box]);

const MarkdownChunk = memo(function MarkdownChunk({ source, index, from, openEnd, tail, start, loose, needle, back = -1 }: { source: string; index: number; from: number; openEnd: number; tail: boolean; /** The whole list's, for a part of one. */ start?: number; loose?: boolean; /** Find's, when it finds words here. */ needle?: string; back?: number }) {
  const rows = (useContext(Inline) && (tail ? OPEN_ROWS : ROWS)) || REHYPE_PLUGINS;
  const written = useMemo(() => ({ source, from, tail }), [source, from, tail]);
  return (
    <ChunkIndex.Provider value={index}>
      <OpenEnd.Provider value={openEnd}>
        <Written.Provider value={written}>
        <ReactMarkdown remarkPlugins={start !== undefined || loose ? [...REMARK_PLUGINS, [asWhole, { start, loose }]] : REMARK_PLUGINS} rehypePlugins={needle ? [...rows, markHits(needle, back)] : rows} components={components} allowedElements={allowed} unwrapDisallowed urlTransform={keepUrl}>
          {source}
        </ReactMarkdown>
        </Written.Provider>
      </OpenEnd.Provider>
    </ChunkIndex.Provider>
  );
});

/** Markdown drawn in `style`'s text: an answer's, or (with `bubble`) the user's bubble's; `keep` keys its cards' folds. */
/** `onLink`: where a web link opens, outside a thread (a PR's description); else Brigadier's browser over the thread. */
export const Markdown = memo(function Markdown({ text, keep, style, bubble = false, streaming = false, onLink, chips }: { text: string; keep: string; style?: TextStyle; bubble?: boolean; streaming?: boolean; onLink?: (url: string) => void; /** The user's bubble's chips, its `chip:n` links. */ chips?: readonly Named[] }) {
  const base: TextStyle = useMemo(() => StyleSheet.flatten([st.text, style]) ?? st.text, [style]);
  const source = useMemo(() => nestUnderItems(bubble ? text : mathInText(text, streaming)), [text, bubble, streaming]);
  // Long lists are split only in a reply seen being written: one opened finished draws faster whole.
  const [grows] = useState(streaming);
  // Always split consistently so finishing a stream never unmounts/remounts code blocks, tables, diagrams, or inline images.
  // A block alone can't see the link definitions in the others, so each gets the ones it names; while the reply streams,
  // a fence still being written is left as it is (closing marks inside it would show as its text), else its last block settles.
  const { blocks, openEnd } = useMemo(() => {
    const split = splitBlocks(source);
    const last = split.length - 1;
    const open = streaming && openFence(split[last]!);
    // One ending on a fence's closing line is left as written, as the desktop leaves a code block.
    const fenced = /(^|\n)[ \t>]*(`{3,}|~{3,})[ \t]*$/.test(split[last]!.trimEnd());
    if (streaming && !open && !fenced) split[last] = settle(split[last]!);
    const parts = partsOf(split, definitionsOf(source), grows);
    return { blocks: parts, openEnd: open ? parts.at(-1)!.text.replace(/[\s>]+$/, "").length : -1 };
  }, [source, streaming, grows]);
  const wash = useWash(keep);
  const washes = washEach(wash ? blocks.map((block) => unmarked(block.text)) : [], wash);
  const look = useMemo(() => ({ base, bubble, keep, onLink, chips }), [base, bubble, keep, onLink, chips]);
  return (
    <Look.Provider value={look}>
      <View style={{ gap: space(3.5) }}>
        {blocks.map(({ text: written, block, from, joined, start, loose }, i) => {
          const chunk = <MarkdownChunk key={i} source={written} index={block} from={from} openEnd={i === blocks.length - 1 ? openEnd : -1} tail={streaming && i === blocks.length - 1} start={start} loose={loose} needle={washes[i]?.needle} back={washes[i]?.back} />;
          // A list's part sits right on the one before it, as its items do.
          return joined ? <View key={i} style={{ marginTop: -space(3.5) }}>{chunk}</View> : chunk;
        })}
      </View>
    </Look.Provider>
  );
});

const st = StyleSheet.create({
  // iOS body text, full width, with room between its lines.
  text: { fontSize: 17, lineHeight: 24, fontWeight: fontWeight.normal, color: color.chatForeground },
  strong: { fontWeight: fontWeight.semibold },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  sup: { fontSize: type.xs.fontSize },
  link: { color: color.chatLink },
  inlineCode: { fontFamily: mono, fontSize: 15 },
  codeBox: { backgroundColor: color.codeCard },
  codeStart: { paddingStart: space(1.5), borderTopLeftRadius: radius.sm, borderBottomLeftRadius: radius.sm },
  codeEnd: { paddingEnd: space(1.5), borderTopRightRadius: radius.sm, borderBottomRightRadius: radius.sm },
  bubbleCode: { backgroundColor: color.fillHover },
  list: { marginStart: space(6) },
  item: { paddingStart: space(1) },
  marker: { position: "absolute", right: "100%" },
  // CSS's disc and circle markers: a third of the text's size, a little before the item's words.
  dotBox: { justifyContent: "center", paddingEnd: space(1.5) },
  dot: { width: space(1.25), height: space(1.25), borderRadius: radius.capsule },
  circle: { borderWidth: 1, borderColor: color.chatForeground },
  quote: { paddingStart: space(4) },
  callout: { flexDirection: "row", gap: space(2) },
  bar: { position: "absolute", top: 0, bottom: 0, start: 0, width: space(1), borderRadius: radius.capsule, backgroundColor: color.quoteEdge },
  rule: { borderTopWidth: 1, borderTopColor: color.proseRule },
  check: { width: space(3.5), height: space(3.5), borderRadius: radius.xs, borderWidth: 1, borderColor: color.border, alignItems: "center", justifyContent: "center" },
  checked: { backgroundColor: color.foreground, borderColor: color.foreground },
  grow: { flex: 1 },
  preview: { paddingHorizontal: space(4), paddingTop: space(1), paddingBottom: space(3) },
});
