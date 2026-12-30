import { type ComponentProps, createContext, Fragment, memo, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { marked, type TokensList } from "marked";

import { calloutLabel, callouts, calloutWarns, codeWord, fenceMeta, fenceOf, nestUnderItems, type Node, openFence, remarkRefs, settle, textOf, VIDEO_FILE, withDefinitions } from "../../../shared/markdown";
import { mathInText, mathOf, writtenMath } from "../../../shared/math";
import { SessionOfThread } from "../accounts/limit";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { drawable, ImageWords, InLink, ReplyImage, ReplyVideo, Streaming } from "../components/thread/image";
import { Check, Code, Eye, FENCE_ICONS, Info, Warning } from "../icons";
import { CodeBlock } from "./code";
import { Diagram } from "./diagram";
import { LinkCard } from "./link-card";
import { Formula, FormulaComing } from "./math";
import { Draft, MessageCard, MessageFrame, WritingCard } from "./reply-cards";
import { FILE_ADDRESS, linkPath, pathOf } from "../../../shared/markdown";
import { ReplyPictures } from "../components/thread/pictures";
import { picturesMeet, pictureRows, rowPictures } from "../../../shared/picture-rows";
import { RefWord } from "./refs";
import { Table } from "./table";
import { titledBlocks, titledPictures } from "./titled-pictures";
import { PrHoverCard } from "../pull-requests/hover-card";
import { pastedRef } from "../pull-requests/route";

// Every line break kept, as written: the user's text and the agents' answers alike [D140].
const plugins = [remarkGfm, remarkBreaks, remarkRefs];

/**
 * A reply's markdown, one top-level block at a time, so while a reply streams only its last block parses
 * and draws again. marked only finds where blocks end (whole-reply parsing is what made rendering slow);
 * react-markdown draws each block. `chip` draws a `[@](chip:n)` link as the message's n-th chip, where the user
 * put it [D2107]. The chunks a streaming reply grows by fade in [D53].
 */
export function Markdown({ text: written, keep, chip, plain = !!chip, streaming }: { text: string; keep: string; chip?: (n: number) => ReactNode; /** What the user typed: no formula in it. */ plain?: boolean; streaming?: boolean }) {
  // A text nested in a reply (a draft) is written as it is.
  const within = useContext(Streaming);
  const text = useMemo(() => nestUnderItems(plain ? written : mathInText(written, streaming)), [written, plain, streaming]);
  const chunks = useChunks(text);
  const tokens = useTokens(text);
  const blocks = useMemo(() => titledBlocks(pictureBlocks(tokens)), [tokens]);
  const tail = streaming ? (blocks.findLast((token) => token.type !== "space")?.n ?? -1) : -1;
  let start = 0;
  // A block alone can't see link definitions in the others (nested ones too), so a block gets the ones it names,
  // and a definition still streaming redraws only the blocks that use it.
  const definitions = useMemo(
    () =>
      Object.entries(tokens.links).map(
        ([label, link]) => [`[${label}]`, `[${label}]: <${link.href}>${link.title ? ` "${link.title.replace(/"/g, '\\"')}"` : ""}`] as const,
      ),
    [tokens],
  );
  // Each heading gets GitHub's id, counted over the whole text, not one block; a nested text (a draft) counts its own.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const seen = new Map<string, number>();
    for (const heading of box.current!.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
      // One drawn with an id keeps it: GFM's footnotes heading, which its references name.
      if (heading.closest(".markdown") !== box.current || (heading.id && heading.dataset.slug === undefined)) continue;
      // As GitHub's, with no words of its images.
      const words = heading.cloneNode(true) as HTMLElement;
      for (const image of words.querySelectorAll('[data-slot="image-words"]')) image.remove();
      heading.id = heading.dataset.slug = slug(words.textContent ?? "", seen);
    }
  }, [text]);
  const blockChunks = useRef(new Map<number, { key: string; value: Chunk[] }>());
  return (
    <Streaming value={streaming ?? within}>
      <div ref={box} className="markdown">
        {blocks.map((token) => {
          const { n } = token;
          const from = start;
          start += token.raw.length;
          if (token.type === "space" || token.type === "def") return null;
          let mine = NONE;
          if (chunks.length) {
            const matched = chunks.filter((c) => c.to > from && c.from < start);
            if (matched.length) {
              const sig = matched.map((c) => `${c.from - from}:${c.to - from}:${c.at}`).join(",");
              const prev = blockChunks.current.get(n);
              if (prev?.key === sig) mine = prev.value;
              else {
                mine = matched.map((c) => ({ ...c, from: c.from - from, to: c.to - from }));
                blockChunks.current.set(n, { key: sig, value: mine });
              }
            }
          }
          // A fence still being written is left as it is: closing marks inside it would show as its text.
          const open = n === tail && openFence(token.raw);
          const raw = n === tail && !open ? settle(token.raw) : token.raw;
          return <Block key={n} text={token.type === "code" ? token.raw : withDefinitions(raw, definitions)} keep={`${keep}:${n}`} chip={chip} open={open} tail={n === tail} titled={token.titled} chunks={mine} />;
        })}
      </div>
    </Streaming>
  );
}

/** The text's blocks, each at its first token's place, paragraphs whose pictures follow each other as one, so they draw in one row. */
function pictureBlocks(tokens: TokensList): { n: number; type: string; raw: string }[] {
  const out: { n: number; type: string; raw: string }[] = [];
  tokens.forEach(({ type, raw }, n) => {
    const space = out.at(-1)?.type === "space" ? out.at(-1)! : undefined;
    const before = out.at(space ? -2 : -1);
    if (type !== "paragraph" || before?.type !== "paragraph" || !picturesMeet(before.raw, raw)) return void out.push({ n, type, raw });
    if (space) out.pop();
    before.raw += (space?.raw ?? "") + raw;
  });
  return out;
}

/** Keeps finished blocks; a partial block opener can still join the preceding block. */
function useTokens(text: string): TokensList {
  text = text.replace(/\r\n|\r/g, "\n");
  const seen = useRef<{ text: string; from: number; prefix: TokensList; tokens: TokensList } | null>(null);
  let last = seen.current;
  if (last?.text === text) return last.tokens;
  if (!last || !text.startsWith(last.text)) {
    const prefix: TokensList = Object.assign([], { links: Object.create(null) });
    last = { text: "", from: 0, prefix, tokens: prefix };
  }
  const tail = marked.lexer(text.slice(last.from));
  const tokens = Object.assign([...last.prefix, ...tail], { links: { ...tail.links, ...last.prefix.links } });
  const open = tail.findLastIndex((token) => token.type !== "space");
  const before = tail.findLastIndex((token, n) => n < open && token.type !== "space");
  const closed = tail.slice(0, Math.max(0, before));
  // A definition in a still-growing block isn't kept yet; the first definition of a name wins.
  marked.walkTokens(closed, (token) => {
    if (token.type === "def" && !Object.hasOwn(last.prefix.links, token.tag)) {
      last.prefix.links[token.tag] = { href: token.href, title: token.title };
    }
  });
  last.from += closed.reduce((length, token) => length + token.raw.length, 0);
  last.prefix.push(...closed);
  seen.current = { ...last, text, tokens };
  return tokens;
}

/** GitHub's heading slug (github-slugger's): lower case, punctuation and `²`-like numbers dropped, spaces as `-`; a repeat gets `-1`, `-2`. */
function slug(text: string, seen: Map<string, number>): string {
  const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc} -]/gu, "").replace(/ /g, "-");
  let id = base;
  while (seen.has(id)) {
    seen.set(base, seen.get(base)! + 1);
    id = `${base}-${seen.get(base)}`;
  }
  seen.set(id, 0);
  return id;
}

/** A `#section` link's heading, looked for only in the text the link is in, as each message has its own ids. */
function toHeading(link: HTMLElement, hash: string): void {
  let id = hash;
  try {
    id = decodeURIComponent(hash);
  } catch {
    // Kept as written.
  }
  const box = link.closest(".markdown");
  // Not one in a text nested in it, a draft's, which counts its own.
  const found = [...(box?.querySelectorAll(`#${CSS.escape(id)}`) ?? [])].find((at) => at.closest(".markdown") === box);
  found?.scrollIntoView({ block: "start" });
}

/**
 * A file's own relative links and images, given by the file viewer for the file it shows: a link opens its file there,
 * an image loads by the URL `image` finds. A thread gives none, so its links stay refs.
 */
export const FileLinks = createContext<{ open: (href: string) => void; image: (src: string) => Promise<string | null> } | null>(null);
/** A link or image with no scheme, not `//host` nor `#section`: a path, relative to the file (or its root, from `/`). */
const RELATIVE = /^(?![a-z][a-z\d+.-]*:|\/\/|#)./i;

function Anchor({ href, chip, ...link }: { href?: string; chip?: (n: number) => ReactNode; children?: ReactNode }) {
  const files = useContext(FileLinks);
  if (chip && href?.startsWith("chip:")) return chip(Number(href.slice(5)));
  if (href?.startsWith("#") && href.length > 1)
    return (
      <a
        href={href}
        {...link}
        onClick={(event) => {
          event.preventDefault();
          toHeading(event.currentTarget, href.slice(1));
        }}
      />
    );
  if (files && href && RELATIVE.test(href))
    return (
      <a
        href={href}
        {...link}
        onClick={(event) => {
          event.preventDefault();
          files.open(href);
        }}
      />
    );
  const pr = href && !FILE_ADDRESS.test(href) && pastedRef(href);
  if (pr) return <PrHoverCard refName={pr}><a href={href} target="_blank" rel="noreferrer" {...link} /></PrHoverCard>;
  if (href && /^https?:/i.test(href)) return <LinkCard href={href}><a href={href} target="_blank" rel="noreferrer" {...link} /></LinkCard>;
  if (!href) return link.children;
  if (/^(mailto:|#|\/\/)/i.test(href)) return <a href={href} target="_blank" rel="noreferrer" {...link} />;
  const path = linkPath(href);
  return path ? <RefWord word={path} label={link.children} plain={link.children} /> : link.children;
}

/**
 * An image: a file's own, by a relative path, loads by the URL its viewer finds, nothing until then; a thread's, by any
 * path, from the session's copy. A web one is never fetched (the page's CSP refuses it): it and any that can't be
 * drawn are their words.
 */
function Img({ src, keep, ...image }: { src?: string; alt?: string; title?: string; keep: string }) {
  const files = useContext(FileLinks);
  const owner = useContext(SessionOfThread)?.id;
  const local = files && src && RELATIVE.test(src) ? src : null;
  const [url, setUrl] = useState<{ src: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!files || !local) return;
    let live = true;
    void files.image(local).then(async (found) => {
      const drawn = found && (await drawable(found)) ? found : null;
      if (live) setUrl({ src: local, url: drawn });
    });
    return () => void (live = false);
  }, [files, local]);
  if (local && url?.src !== local) return null;
  if (local && url?.url) return <img src={url.url} {...image} />;
  const reply = !files && owner && src && (RELATIVE.test(src) || FILE_ADDRESS.test(src));
  if (reply && VIDEO_FILE.test(pathOf(src))) return <ReplyVideo key={src} src={src} alt={image.alt} owner={owner} keep={keep} />;
  if (reply) return <ReplyImage key={src} src={src} owner={owner} keep={keep} {...image} />;
  return <ImageWords src={src} alt={image.alt} onOpen={local && files ? () => files.open(local) : undefined} />;
}

/** A reply's pictures that follow each other, as a turn's own are drawn. */
function PictureRow({ row, keep }: { row: Node | undefined; keep: string }) {
  const owner = useContext(SessionOfThread)?.id;
  return owner && <ReplyPictures pictures={rowPictures(row)} owner={owner} keep={keep} />;
}

// Local targets go only to the file viewer or a file ref (Anchor), never to a browser.
const imageFiles = (url: string, key: string) => ((key === "src" || key === "href") && FILE_ADDRESS.test(url) ? url : defaultUrlTransform(url));
const keepChips = (url: string, key: string) => (url.startsWith("chip:") ? url : imageFiles(url, key));

/** Text that arrived from offset `from` to `to` at `at` (ms since the epoch). */
type Chunk = { from: number; to: number; at: number };
const NONE: Chunk[] = [];
// Past --animate-chunk-in's 0.7 s, so a chunk is never unwrapped mid-fade.
const FADE_MS = 1000;

/** The chunks still fading: each piece a text grows by. A reply that arrives whole draws solid, never grey first. */
function useChunks(text: string): Chunk[] {
  const seen = useRef<{ length: number; chunks: Chunk[] } | null>(null);
  const now = Date.now();
  if (!seen.current || text.length < seen.current.length) {
    seen.current = { length: text.length, chunks: [] };
  } else if (text.length > seen.current.length) {
    seen.current.chunks.push({ from: seen.current.length, to: text.length, at: now });
    seen.current.length = text.length;
  }
  seen.current.chunks = seen.current.chunks.filter((chunk) => now - chunk.at < FADE_MS);
  return seen.current.chunks;
}

/** Wraps each chunk's text in a fading span. shortcut: offsets are the source's, counted back from a text's end, so an escape or entity can move a chunk's edge by a character. */
const fadeChunks = (chunks: Chunk[]) => (tree: Node) => {
  const walk = (node: Node) => {
    node.children = node.children?.flatMap((child) => {
      walk(child);
      const value = child.value ?? "";
      const end = child.position?.end.offset;
      if (child.type !== "text" || end === undefined) return [child];
      const base = end - value.length;
      const out: Node[] = [];
      let done = 0;
      for (const chunk of chunks) {
        const from = Math.max(chunk.from - base, done);
        const to = Math.min(chunk.to - base, value.length);
        if (from >= to) continue;
        if (from > done) out.push({ type: "text", value: value.slice(done, from) });
        out.push({ type: "element", tagName: "span", properties: { dataAt: chunk.at }, children: [{ type: "text", value: value.slice(from, to) }] });
        done = to;
      }
      if (!out.length) return [child];
      if (done < value.length) out.push({ type: "text", value: value.slice(done) });
      return out;
    });
  };
  walk(tree);
};

/** A chunk fading in; drawn again or reused mid-fade, it carries on from when its text arrived. */
function Fade({ at, children }: { at: number; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const now = document.timeline.currentTime;
    if (typeof now === "number") for (const fade of ref.current?.getAnimations() ?? []) fade.startTime = now - (Date.now() - at);
  }, [at]);
  return (
    <span ref={ref} className="animate-chunk-in">
      {children}
    </span>
  );
}

const Block = memo(function Block({ text, keep, chip, open, tail, titled, chunks }: { text: string; keep: string; chip?: (n: number) => ReactNode; open: boolean; /** The text's end, still being written. */ tail: boolean; /** Pictures, each under its title. */ titled?: boolean; chunks: Chunk[] }) {
  // A file's own pictures, and those outside a session, stay where they are written.
  const files = useContext(FileLinks);
  const owner = useContext(SessionOfThread)?.id;
  const rows = !files && owner ? [callouts, pictureRows(tail), ...(titled ? [titledPictures] : [])] : [callouts];
  // Where a fence still being written ends: stored in a ref so `components` keeps stable function identities while streaming.
  const endRef = useRef(-1);
  endRef.current = open ? text.replace(/[\s>]+$/, "").length : -1;
  const writtenRef = useRef({ text, tail });
  writtenRef.current = { text, tail };
  const components = useMemo(() => fences(keep, chip, endRef, writtenRef), [keep, chip]);
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      rehypePlugins={chunks.length ? [...rows, [fadeChunks, chunks]] : rows}
      components={components}
      urlTransform={chip ? keepChips : imageFiles}
    >
      {text}
    </ReactMarkdown>
  );
});

/** An inline code as its ref; inside a link it's the link's words, whose click is the link's alone. */
function CodeRef({ text, plain }: { text: string; plain: ReactNode }) {
  const word = codeWord(text);
  const file = FILE_ADDRESS.test(text.trim()) || (/[\\/]/.test(word) && /^[^:<>|?*]+\.\w+(?::\d+){0,2}$/.test(word));
  return useContext(InLink) ? plain : <RefWord word={word} label={file ? text : undefined} plain={plain} />;
}

/** Inline code, its words copied by a click. A `code`, not a `button`: it wraps with its line, and part of it can be selected. */
function InlineCode({ text, children, ...rest }: ComponentProps<"code"> & { text: string }) {
  if (useContext(InLink)) return <code {...rest}>{children}</code>;
  const copy = () => copyWithToast(text, "code");
  return (
    <code
      {...rest}
      role="button"
      tabIndex={0}
      aria-label={`Copy ${text}`}
      // A drag that selected part of it ends in a click too.
      onClick={() => getSelection()?.isCollapsed !== false && copy()}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) copy();
      }}
    >
      {children}
    </code>
  );
}

/** A check list item's box, only to read: quiet, with a white tick once done. */
function TaskBox({ checked }: { checked?: boolean }) {
  return (
    <span role="img" aria-label={checked ? "Done" : "Not done"} className="absolute start-0 top-0 flex h-lh items-center">
      <span className={cx("flex size-icon-md items-center justify-center rounded-checkbox border border-input text-chat-foreground", checked && "bg-fill-hover")}>{checked && <Check className="size-icon-xs" />}</span>
    </span>
  );
}

/**
 * Fenced code becomes a code block; inline code stays react-markdown's. A chip's link becomes its chip. A word or
 * inline code an answer's refs know becomes the composer's chip (refs.tsx); a web link opens in the browser [D251, D252].
 */
const fences = (keep: string, chip: ((n: number) => ReactNode) | undefined, openEnd: { current: number }, written: { current: { text: string; tail: boolean } }): Components => ({
  span: ({ node, ...span }) => {
    const { dataAt: at, dataRef: word } = (node as Node | undefined)?.properties ?? {};
    if (word !== undefined) return <RefWord word={word} plain={span.children} />;
    return at === undefined ? <span {...span} /> : <Fade at={at}>{span.children}</Fade>;
  },
  // A new window's open goes to the browser (main.ts); a plain click's navigation is refused there.
  a: ({ node: _, ...link }) => (
    <InLink value>
      <Anchor chip={chip} {...link} />
    </InLink>
  ),
  // GFM's only input is a check list item's box.
  input: ({ checked }) => <TaskBox checked={checked} />,
  img: ({ node: _, src, alt, title }) => <Img src={src as string | undefined} alt={alt} title={title} keep={keep} />,
  // Only a row of pictures (pictureRows).
  figure: ({ node }) => <PictureRow row={node as Node | undefined} keep={keep} />,
  // Its words from the tree, as a chunk still fading splits them.
  code: ({ node, children, ...rest }) => {
    const said = textOf(node as Node | undefined);
    const math = mathOf(said);
    return math ? <Formula {...math} /> : <CodeRef text={said} plain={<InlineCode {...rest} text={said}>{children}</InlineCode>} />;
  },
  table: ({ node, children }) => {
    const { start, end } = (node as Node | undefined)?.position ?? {};
    const { text, tail } = written.current;
    // Without the marks of the quote or list it stands in.
    const source = writtenMath(text.slice(start?.offset, end?.offset)).replace(/^[ \t>]+/gm, "");
    return <Table source={source} live={tail && (end?.offset ?? 0) >= text.trimEnd().length} keep={`${keep}:${start?.offset ?? 0}`}>{children}</Table>;
  },
  ...(chip && {
    // A chip typed between backticks still shows as itself, as the old app lifted it out of the code.
    // shortcut: one inside a fenced block shows its placeholder, until a user's code block draws chips.
    code: ({ node, children, ...rest }) =>
      typeof children === "string" ? (
        children.split(/\[@\]\(chip:(\d+)\)/).map((piece, at) => (at % 2 ? <Fragment key={at}>{chip(Number(piece))}</Fragment> : piece && <InlineCode key={at} {...rest} text={piece}>{piece}</InlineCode>))
      ) : (
        <InlineCode {...rest} text={textOf(node as Node)}>{children}</InlineCode>
      ),
  }),
  pre: ({ node, children }) => {
    const read = fenceMeta(node as Node | undefined);
    if (!read) return <pre>{children}</pre>;
    const { language, meta, text } = read;
    // Keyed by where the code starts, so two code blocks in one list keep their own fold.
    const at = `${keep}:${(node as Node).children![0]!.position?.start.offset ?? 0}`;
    // Still being written: no copy of half its text, and a card's JSON isn't shown raw while it arrives [D520].
    const live = openEnd.current >= 0 && (node?.position?.end.offset ?? 0) >= openEnd.current;
    const fence = fenceOf(language, meta, text, live);
    const said = text.replace(/\n$/, "");
    // Something to post, as it will look: its markdown drawn in the draft, copied as written [D446].
    if (fence.kind === "preview") {
      return (
        <Draft keep={at} icon={<Eye className="size-icon-sm shrink-0" />} title={fence.title} text={said} live={live}>
          <div className="px-4 pt-1 pb-3">
            <Markdown text={said} keep={at} />
          </div>
        </Draft>
      );
    }
    // A reply's card, drawn once its JSON is whole and fits; until then, or if it never does, a code block [D477].
    if (fence.kind === "message") return fence.message ? <MessageCard {...fence.message} keep={at} /> : <MessageFrame />;
    // Words to paste somewhere are a writing card in the reply's own font [D520].
    if (fence.kind === "writing") return <WritingCard title={fence.title} text={said} keep={at} live={live} />;
    if (fence.kind === "diagram") return <Diagram code={said} keep={at} live={live} />;
    if (fence.kind === "math") return live ? <FormulaComing /> : <Formula tex={said} keep={at} />;
    // The words after a fence's language name what it is: a draft's destination, a diff's file [D477].
    const Icon = FENCE_ICONS[language] ?? Code;
    const title = fence.title ? (
      <>
        <Icon className="size-icon-sm" />
        <span className="font-medium text-foreground">{fence.title}</span>
      </>
    ) : undefined;
    return <CodeBlock code={said} language={language} keep={at} title={title} name={fence.title} live={live} />;
  },
  // A GitHub alert (`> [!WARNING]`) is a callout; any other quote stays a quote [D477].
  blockquote: ({ node, children }) => {
    const kind = (node as Node | undefined)?.properties?.dataCallout;
    if (!kind) return <blockquote>{children}</blockquote>;
    const warn = calloutWarns(kind);
    const Mark = warn ? Warning : Info;
    return (
      <div data-callout={kind.toLowerCase()} className={warn ? "callout callout-warn" : "callout"}>
        <Mark role="img" aria-hidden={undefined} aria-label={calloutLabel(warn)} />
        <div>{children}</div>
      </div>
    );
  },
});

