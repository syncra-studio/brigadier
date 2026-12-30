// A reply's markdown rules both apps' renderers run (react-markdown, remark-gfm, remark-breaks): drawing stays in each.

export const textOf = (node?: Node): string => node?.value ?? (node?.children ?? []).map(textOf).join("");

/** A hast node, as far as the renderers read it. */
export type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown; dataAt?: number; dataRef?: string; dataCallout?: string; checked?: boolean };
  data?: { meta?: string };
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: Node[];
};

/** GitHub's alert, a quote opening with `[!WARNING]` or its kin: the quote is marked as that callout and loses the marker [D477]. */
export const callouts = () => (tree: Node, file: { value: unknown }) => {
  const walk = (node: Node) => {
    for (const child of node.children ?? []) walk(child);
    if (node.tagName !== "blockquote") return;
    // Its first block, opening with the bracket itself: an escaped `\[` is the text it says.
    const p = node.children?.find((c) => c.type === "element");
    const first = p?.tagName === "p" ? p.children?.[0] : undefined;
    const hit = first?.type === "text" && String(file.value)[p?.position?.start.offset ?? -1] === "[" ? /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(first.value ?? "") : null;
    if (!p || !first || !hit) return;
    node.properties = { ...node.properties, dataCallout: hit[1] };
    first.value = first.value!.slice(hit[0].length);
    if (!first.value && p.children![1]?.tagName === "br") p.children!.splice(0, 2);
    // The marker alone in its paragraph: the next block is the first line, beside the icon.
    else if (!first.value && p.children!.length === 1) node.children = node.children!.filter((c) => c !== p);
  };
  walk(tree);
};

/** A callout's icon's words, a warning's or a note's. */
export const calloutLabel = (warn: boolean) => (warn ? "Warning" : "Note");
/** A callout that warns (WARNING, CAUTION) rather than notes. */
export const calloutWarns = (kind: string) => kind === "WARNING" || kind === "CAUTION";

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ITEM = /^(\d{1,9})[.)] \S/;
const BULLET = /^[-*+] \S/;

/**
 * Agents often leave a draft's fence, or an item's bullets, at column 0 under a numbered item, which ends the
 * list there. They are indented into the item before drawing [D520]: a fence always, bullets when
 * another numbered item follows, there are two or more, or the item ends with ":". shortcut: an indent added
 * mid-stream shifts that moment's fading chunk by its width, until chunks are kept by the written text.
 */
export function nestUnderItems(text: string): string {
  if (!/^\d{1,9}[.)] /m.test(text)) return text;
  const lines = text.split("\n");
  // The end (exclusive) of the fence opening at `from`, or of the text if it never closes.
  const fenceEnd = (from: number) => {
    const mark = FENCE.exec(lines[from]!)![1]!;
    const close = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`);
    let at = from + 1;
    while (at < lines.length && !close.test(lines[at]!)) at++;
    return Math.min(at + 1, lines.length);
  };
  for (let at = 0; at < lines.length; at++) {
    if (FENCE.test(lines[at]!)) {
      at = fenceEnd(at) - 1;
      continue;
    }
    const item = ITEM.exec(lines[at]!);
    if (!item) continue;
    // The blocks right under the item: fences and bullet runs, a blank line apart at most.
    let end = at + 1;
    let bullets = 0;
    let fences = 0;
    for (let next = end; next < lines.length; ) {
      const from = lines[next] === "" ? next + 1 : next;
      if (from < lines.length && /^(`{3,}|~{3,})/.test(lines[from]!)) {
        fences++;
        next = end = fenceEnd(from);
      } else if (from < lines.length && BULLET.test(lines[from]!)) {
        next = from;
        while (next < lines.length && (BULLET.test(lines[next]!) || /^ {2,}\S/.test(lines[next]!))) bullets += +BULLET.test(lines[next++]!);
        end = next;
      } else break;
    }
    if (end === at + 1) continue;
    let following: string | undefined;
    for (let k = end; k < lines.length; k++) {
      if (lines[k] !== "") {
        following = lines[k];
        break;
      }
    }
    if (bullets && !(following !== undefined && ITEM.test(following)) && bullets < 2 && !lines[at]!.trimEnd().endsWith(":")) continue;
    const pad = " ".repeat(item[1]!.length + 2);
    for (let line = at + 1; line < end; line++) if (lines[line]) lines[line] = pad + lines[line];
    at = end - 1;
  }
  return lines.join("\n");
}

const SHELL = /^(sh|bash|zsh|shell|console)$/i;

/** Given a text's lines in turn, the language of the fence each opens or is inside, a quote's too; null outside code. */
export function fenceWalk(): (line: string) => string | null {
  let mark = "";
  let language = "";
  let depth = 0;
  return (line) => {
    const quotes = /^(?:\s*>)*/.exec(line)![0].split(">").length - 1;
    // A quote's end closes the fence in it.
    if (quotes < depth) mark = "";
    if (!mark) depth = quotes;
    // Inside a fence, a `>` past its own quote's is code.
    const fence = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line.split(">").slice(depth).join(">"));
    if (fence && !mark) [mark, language] = [fence[1]!, fence[2]!];
    else if (fence && fence[1]!.startsWith(mark) && !fence[2]) mark = "";
    return mark ? language : null;
  };
}

// Markdown percent-encodes backslashes before the renderer sees a link. A drive is never a URL scheme.
export const FILE_ADDRESS = /^(?:file:|sandbox:\/(?!\/)|\/?[a-z]:(?:[\\/]|%5c))/i;
// A bare file name WORD can't read whole: `my photo.png`, `语言.png`, `a(b).png`.
const NAMED = /\.[A-Za-z\d]{1,8}$/;
function fileTarget(target: string): boolean {
  if (FILE_ADDRESS.test(target)) return true;
  if (/^(?:[a-z][a-z\d+.-]*:|[\\/]{2}|#)/i.test(target)) return false;
  return /[\\/]/.test(target) || (NAMED.test(target) && !target.includes("@"));
}
// Skip inline code. CommonMark doesn't link a standalone <path> or accept spaces in a bare destination.
const DESTINATION = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|\]\(\s*(?:<([^<>]+)>|((?:[^()<>"`]|\([^()]*\))+)(?:\)|$))|(?<!\[|\]:\s*)<([^<>"`]+)>/g;
function fileLink(whole: string, ticks?: string, angled?: string, bare?: string, alone?: string): string {
  const target = angled ?? bare ?? alone;
  if (ticks || !target || !fileTarget(target)) return whole;
  if (alone && /^(?:\/[\w-]+$|www\.)|\/$|\s[\w-]+=/i.test(alone)) return whole;
  // A standalone relative path needs a directory and file ending to distinguish it from prose like <owner/repo>.
  if (alone && !FILE_ADDRESS.test(alone) && !/^(?:~|\.\.?)?[\\/]/.test(alone) && !(NAMED.test(alone) && /^\S+[\\/]/.test(alone))) return whole;
  // Keep Markdown escapes in URLs and bare names. Windows separators can precede punctuation too.
  const windows = !target.includes("/") && (FILE_ADDRESS.test(target) || /\\[\p{L}\d.]/u.test(target));
  const path = windows ? target.replaceAll("\\", "/") : target;
  if (alone) return `[\`${alone}\`](<${path}>)`;
  if (bare?.includes(" ") && !/ (?:'.*'|\(.*\))$/.test(bare)) return `](<${path}>)`;
  return whole.replace(target, () => path);
}

/**
 * A reply's shape, repaired where agents slip, so the prompt needn't spell it out [D525, D529, D530]: a shell
 * block's `$ ` prompts go, only the first warning stays a callout, and a `#` heading reads as a section's `##`.
 * A link to a file whose path has a space, left bare, isn't one to Markdown and showed as written: its path goes
 * in `<>`, one still streaming too.
 */
export function tidy(text: string): string {
  const codeAt = fenceWalk();
  let warned = false;
  return text
    .split("\n")
    .map((line) => {
      const language = codeAt(line);
      if (language !== null) return SHELL.test(language) ? line.replace(/^(\s*)\$ /, "$1") : line;
      if (/^\s*>\s*\[!(WARNING|CAUTION)\]/.test(line)) {
        if (warned) return line.replace(/\[!(WARNING|CAUTION)\]\s*/, "");
        warned = true;
        return line;
      }
      return line.replace(/^# /, "## ").replace(DESTINATION, fileLink);
    })
    .join("\n");
}

/** Whether a block ends inside a fence it opened: its code is still arriving. */
export function openFence(raw: string): boolean {
  const codeAt = fenceWalk();
  return raw.trimEnd().split("\n").map(codeAt).at(-1) !== null;
}

/**
 * A reply's last block while it's still written: a mark it opened and hasn't closed yet (code, bold, italics, a
 * link's address) is closed, and a half-written image is held back, so neither ever shows raw [D520].
 */
export function settle(raw: string): string {
  // Its address may be in `<>`, or hold its own brackets: `<a (1).png>`, `a(1).png`.
  const text = raw.trimEnd().replace(/(\*\*|`)$/, "").replace(/!\[[^\]\n]*(\]$|\]\((<[^>\n]*>?|([^()\n]|\([^()\n]*(\)|$))*))?$/, "").trimEnd();
  const odd = (mark: RegExp) => (text.match(mark)?.length ?? 0) % 2 === 1;
  const bold = odd(/`/g) ? `${text}\`` : odd(/\*\*/g) ? `${text}**` : text;
  // A lone `*` opening italics on the last line; one before a space is a bullet or a times sign.
  const line = bold.slice(bold.lastIndexOf("\n") + 1).replace(/\*\*/g, "");
  const closed = /(^|[\s(])\*(?=\S)[^*]*$/.test(line) && (line.match(/\*/g)?.length ?? 0) % 2 === 1 ? `${bold}*` : bold;
  return /\[[^\]]*\]\([^)]*$/.test(closed) ? `${closed})` : closed;
}

/** A link reference definition, `[label]: target`, in a quote or list item too: its label (as Markdown matches it) and the definition alone. */
const DEFINITION = /^(?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))*[ \t]*(\[([^\]\n]+)\]:[ \t]*\S.*)$/;
/** Keyed as Markdown matches a reference: lower case, a run of whitespace as one space, in its brackets. */
const labelKey = (label: string) => `[${label.toLowerCase().replace(/\s+/g, " ").trim()}]`;
/** A text's link reference definitions outside its code, each `[label]` with its line; the first of a label wins. */
export function definitionsOf(text: string): (readonly [label: string, line: string])[] {
  const codeAt = fenceWalk();
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const hit = codeAt(line) === null ? DEFINITION.exec(line) : null;
    if (hit && !out.has(labelKey(hit[2]!))) out.set(labelKey(hit[2]!), hit[1]!);
  }
  return [...out];
}
/** A block drawn alone, with the definitions (`[label]`, line) it names from elsewhere in its text, so `[a][1]` still links. */
export function withDefinitions(raw: string, definitions: readonly (readonly [label: string, line: string])[]): string {
  if (!definitions.length || openFence(raw)) return raw;
  const named = raw.toLowerCase().replace(/\s+/g, " ");
  const used = definitions.filter(([label]) => named.includes(label)).map(([, line]) => line);
  return used.length ? `${raw}\n\n${used.join("\n")}` : raw;
}

/** A `pre`'s fence as both apps read it: its language (`language-x`), the words after it, and its code's text whole (a chunk still fading splits it); null when it holds no code. */
export function fenceMeta(pre: Node | undefined): { language: string; meta: string | undefined; text: string } | null {
  const code = pre?.children?.[0];
  if (code?.tagName !== "code") return null;
  const classes = Array.isArray(code.properties?.className) ? (code.properties.className as string[]) : [];
  const language = classes.find((name) => name.startsWith("language-"))?.slice("language-".length) ?? "";
  return { language, meta: code.data?.meta, text: textOf(code) };
}

/** A long code block's folded lines: while it streams its newest, so the writing stays in view (`tail`); settled, its first. */
export const foldedCode = (code: string, lines: number, tail: boolean) => (tail ? code.split("\n").slice(-lines) : code.split("\n", lines)).join("\n");

/** A video a reply names by its path (a device's recording). */
export const VIDEO_FILE = /\.(mp4|mov|webm)$/i;
/** How wide a reply's picture or video draws by its shape (width over height) [D289]: the column's whole width for one twice as wide as tall, 480 for a wide one, 400 for a square or tall one. */
export const imageWidthBucket = (ratio: number | null): "full" | "wide" | "narrow" => {
  const shape = ratio ?? 1;
  return shape >= 2 ? "full" : shape > 1.01 ? "wide" : "narrow";
};

/** A reply's picture or video as it draws, at most 320 high, so its room is held before it loads. */
export const PICTURE_HIGH = 320;
export const pictureSize = ({ width, height }: { width: number; height: number }) => {
  const by = Math.min(1, PICTURE_HIGH / height);
  return { width: Math.round(width * by), height: Math.round(height * by) };
};

/** A link's or image's target as a path: `file:///C:/a%20b.png` is `C:/a b.png`, with URL queries and fragments left off. */
export function pathOf(url: string): string {
  let path = /^(file|sandbox):/i.test(url) ? url.replace(/[?#].*$/s, "").replace(/^(?:file:(?:\/\/(?:localhost)?)?|sandbox:)(?=\/|[a-z]:[\\/])/i, "") : url;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A literal percent in the name.
  }
  // A share (including an encoded one) is never a local image or file.
  return /^[\\/]{2}/.test(path) ? "" : path.replace(/^\/(?=[a-z]:[\\/])/i, "");
}
export const linkPath = pathOf;

/** A reply's message card [D477]: a fenced `brigadier-message` block's JSON, which Brigadier draws as its own card. */
export type Message = { to: string; state?: string; text: string; quote?: { from: string; text: string } };
const MESSAGE_FENCE = "brigadier-message";

const said = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const maybe = (value: unknown) => value === undefined || typeof value === "string";

/**
 * A message card's JSON as its card; null when it doesn't parse or doesn't fit, so the fence stays a code block.
 * Questions go to the question card through the agent's question tool, never a reply card [D484].
 */
function messageOf(json: string): Message | null {
  let m: Record<string, any> | undefined;
  try {
    m = JSON.parse(json);
  } catch {
    return null;
  }
  return !!m && said(m.to) && said(m.text) && maybe(m.state) && (m.quote === undefined || (said(m.quote?.from) && said(m.quote?.text))) ? (m as Message) : null;
}

const WRITING = /^(text|txt|plain|plaintext)$/i;

/**
 * What a reply's fence draws: something to post, as it will look (`preview`) [D446]; a message card once its JSON is
 * whole and fits, its frame while it still arrives (`live`) [D477, D520]; words to paste somewhere, a `text <where>`
 * fence, in the reply's own font [D520]; a Mermaid fence as its diagram [D53], a display formula's (math.ts) as that; else code,
 * titled by the words after its language, a diff's file. A bare `text` fence is output, logs or an error, so code [D749].
 */
type Fence = { kind: "preview" | "writing"; title: string } | { kind: "message"; message: Message | null } | { kind: "diagram" } | { kind: "math" } | { kind: "code"; title?: string };
export function fenceOf(language: string, meta: string | null | undefined, text: string, live: boolean): Fence {
  if (language === "preview") return { kind: "preview", title: meta || "Preview" };
  if (language === "mermaid") return { kind: "diagram" };
  if (language === "math") return { kind: "math" };
  const message = language === MESSAGE_FENCE && !live ? messageOf(text) : null;
  if (language === MESSAGE_FENCE && (live || message)) return { kind: "message", message };
  if (meta && WRITING.test(language)) return { kind: "writing", title: meta };
  return { kind: "code", title: meta || undefined };
}

/**
 * A diagram's SVG with each `var()` in its attributes as the value it stands for, for where CSS doesn't reach (an
 * image, the phone): `value`'s first, then the diagram's own `--_x` names, then the fallback; its own names dropped.
 */
export function fixedColors(svg: string, value: (name: string) => string | undefined): string {
  const attributes = [...svg.matchAll(/ ([\w:-]+)="([^"]*)"/g)];
  const own = new Map(attributes.filter(([, name]) => name === "style").flatMap(([, , rules]) => [...rules!.matchAll(/(--[\w-]+):([^;]*)/g)].map(([, name, is]) => [name!, is!] as const)));
  // A name that names itself, written in the diagram's own styles, ends at its fallback.
  const fixed = (text: string, depth = 0): string =>
    text.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/g, (_, name: string, fallback = "") =>
      // A font's quoted names keep their quotes as `'`, inside the attribute's own.
      (value(name)?.replace(/"/g, "'") ?? (own.has(name) && depth < 4 ? fixed(own.get(name)!, depth + 1) : fallback.trim())),
    );
  return svg.replace(/ ([\w:-]+)="([^"]*)"/g, (whole, name: string, text: string) =>
    text.includes("var(") || text.includes("--") ? ` ${name}="${fixed(name === "style" ? text.replace(/--[\w-]+:[^;]*;?/g, "") : text)}"` : whole,
  );
}

/** A draft's first lines as one line, its markdown marks dropped, for its folded row. */
export const peek = (text: string) =>
  text
    .split("\n", 8)
    .map((line) => line.replace(/^\s*(?:[-*+]|\d{1,9}[.)]|#{1,6}|>)\s+/, "").replace(/\*\*|__|~~|`|\[([^\]]*)\]\([^)]*\)/g, "$1").trim())
    .filter(Boolean)
    .join(" · ");

/** Over the words a message card's message answers. */
export const wroteWords = (from: string) => `${from} wrote`;

// A name's letters: ASCII and accented Latin (`é.png`, composed or not). Other scripts are left out, so prose written
// without spaces around a path still links it; a path in them links as a whole inline code or a link.
const L = String.raw`\wÀ-ÖØ-öø-ɏḀ-ỿ̀-ͯ`;
// The letters of the scripts it leaves out (Greek to Hangul), not their punctuation or a dash or curly quote.
const OTHER = String.raw`\u0370-\u1DFF\u2E80-\u2FFF\u3040-\uA7FF\uAC00-\uD7FF\uF900-\uFAFF`;
const SEG = String.raw`\.?[${L}@-]+(?:\.[${L}@-]+)*`;
// What else a name may hold that WORD can't read: an emoji (half of its pair), a symbol.
const ODD = String.raw`${OTHER}\uD800-\uDFFF\u2190-\u2BFF`;
// A folder isn't linked when such a name follows its `/`: never a file's parent for the file.
const END = String.raw`(?![${ODD}])`;
// Nor is a path that goes on in such letters, or `#`, `%` or a bracket, to a `.png` or a `/` of its own (`abc中.png`,
// `a😀.png`, `x#test.png`, `a(b).png`, `a[b.png].png`), or one that begins right after them (`项目/tmp/a.png`): never a file's
// neighbour `abc`, or `/tmp/a.png`, for the file. What only follows it (`src/a.ts文件。`, `a.ts#L12`) leaves it a link.
const ON = String.raw`[${ODD}#%()\[\]][${ODD}\w@#%()\[\]-]*(?:\.|\/)[\w@-]`;
// A bare name isn't linked one space after a path's last part with no ending (`images/blue sky.png`): it is that
// path's own name going on, never the file `sky.png`. A `/command` before it is no path.
const SPACED = String.raw`(?<![${L}.@~-]\/[${L}@-]+ )`;
// A folder on the way: a name, `..` or `.`.
const DIR = String.raw`(?:${SEG}|\.\.?)`;
/**
 * A word an answer may name, in its text or as a whole inline code: a PR (#12), a session's id, a path (`/abs/a.ts`,
 * `~/a.png`, `src/a.ts:12`, `../a.png`, `sub/..`, `docs/`), a `/` command or skill, a file's bare name (README.md).
 */
const WORD = new RegExp(
  String.raw`(?<![${L}/#.:@~%-])(#\d+|s(?:-[a-z0-9]+){2}|~\/(?:${DIR}\/)*(?:${SEG}|\.\.(?![\w./-])|${SEG}\/${END})(?::\d+){0,2}|(?:(?<![${OTHER}])\/)?(?:${DIR}\/)+(?:${SEG}|\.\.(?![\w./-])|${END})(?::\d+){0,2}|(?<![${OTHER}])\/\w[\w:-]*(?:\.[\w-]+)*|${SPACED}[${L}@-]+(?:\.[${L}@-]+)+(?::\d+){0,2})(?![${L}/@-]|${ON})`,
  "g",
);

/**
 * Splits an answer's text into its words that may be refs, each a `span` with `data-ref`, which each app's RefWord draws
 * as a chip when the session knows it, else as the word. Each piece keeps its place in the source, so it still fades in.
 */
export const remarkRefs = () => (tree: MdNode) => {
  const walk = (node: MdNode) => {
    node.children = node.children?.flatMap((child): MdNode[] => {
      if (SKIP.has(child.type)) return [child];
      if (child.type !== "text") return (walk(child), [child]);
      const value = child.value ?? "";
      const base = (child.position?.end.offset ?? value.length) - value.length;
      const piece = (from: number, to: number): MdNode => ({ type: "text", value: value.slice(from, to), position: { start: { offset: base + from }, end: { offset: base + to } } });
      const out: MdNode[] = [];
      let done = 0;
      for (const match of value.matchAll(WORD)) {
        const [from, to] = [match.index, match.index + match[0].length];
        if (from > done) out.push(piece(done, from));
        out.push({ type: "ref", data: { hName: "span", hProperties: { dataRef: match[0] } }, children: [piece(from, to)] });
        done = to;
      }
      if (!out.length) return [child];
      if (done < value.length) out.push(piece(done, value.length));
      return out;
    });
  };
  walk(tree);
};
type MdNode = { type: string; value?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: MdNode[]; data?: object };
const SKIP = new Set(["link", "linkReference", "inlineCode", "code", "html"]);

/** A ref's line, and column, at its end: `src/a.ts:12`. */
export const LINE = /((?::\d+){1,2})$/;
const pathish = (word: string) => !word.startsWith("#") && (word.includes(".") || /[\\/]/.test(word.slice(1)));
/**
 * Markdown links' targets, which may be paths WORD can't take whole (spaces, `a(b(c)).png`): `<…>` whole, else to a
 * space or the bracket that closes the link, the target's own pairs kept, as Markdown reads it. A `//host/…` one is a
 * web address, never a path.
 */
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
// A `<…>` target, a `\>` inside it its own.
const ANGLED = /^<((?:\\.|[^>\n\\])+)>/;
function linkTargets(text: string): string[] {
  const found: string[] = [];
  // As Markdown reads a target: `&amp;` and `&#38;` are `&`, a backslash before punctuation is dropped.
  // shortcut: of the named ones these five only; upgrade if agents write others.
  const point = (n: number) => (n > 0 && n <= 1114111 ? String.fromCodePoint(n) : "\uFFFD");
  const read = (target: string) =>
    // In one pass: an escaped `\&amp;` is `&amp;` as written.
    target.replace(/\\([!-/:-@\[-`{-~])|&(?:(amp|lt|gt|quot|apos|nbsp)|#x([\da-f]{1,6})|#(\d{1,7}));/gi, (whole, escaped?: string, name?: string, hex?: string, dec?: string) =>
      escaped !== undefined ? escaped : name ? (ENTITY[name.toLowerCase()] ?? whole) : point(hex ? parseInt(hex, 16) : Number(dec)),
    );
  // `file://host/a.png` is another machine's, as `//host/a.png` is.
  const add = (target: string) => {
    const path = linkPath(read(target));
    if (path) found.push(path);
  };
  for (let at = text.indexOf("]("); at >= 0; at = text.indexOf("](", at + 2)) {
    let from = at + 2;
    while (text.charCodeAt(from) <= 32) from++;
    const angled = text[from] === "<" ? ANGLED.exec(text.slice(from, from + 4096)) : null;
    let end = from;
    // 32 pairs deep and 2048 long at most: a reply of `](` alone isn't walked to its end at each one.
    for (let depth = 0; !angled && end < Math.min(text.length, from + 2048) && text.charCodeAt(end) > 32; end++) {
      if (text[end] === "\\") end++;
      else if (text[end] === "(" && ++depth > 32) break;
      else if (text[end] === ")" && depth-- === 0) break;
    }
    add(angled ? angled[1]! : text.slice(from, end));
  }
  // A reference's own line, `[1]: <file:///tmp/my photo.png>`, in a quote or a list item too, its target on that line
  // or the next. A line that only looks like one asks about a path that isn't there.
  for (const match of text.matchAll(/^(?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))*[ \t]*\[[^\]\n]+\]:[ \t]*(?:\n[ \t>]*)?(?:<((?:\\.|[^>\n\\])+)>|(\S+))/gm)) add(match[1] ?? match[2]!);
  return found;
}

/** An inline code's text as its ref's word: a path with spaces is asked, and looked up, whole and trimmed. */
export const codeWord = (text: string) => {
  const word = text.trim();
  return FILE_ADDRESS.test(word) ? pathOf(word) : word;
};
// A span in a run of backticks, closed by a run as long: ``a ` b.png`` too.
const CODE = /(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g;

/**
 * What a whole answer asks Rust's `paths` about: its path-like words, links' targets (any but a `#part`: `[Read](README)`)
 * and whole inline codes that hold a `/` (`/Users/me/Application Support/a.png`) or end as a file's name does
 * (`my photo.png`, `语言.png`), each once, without a line [D251]. A bare name with no ending is asked only as a link's
 * target: `build` and `main` are words first. Links and codes first: past the limit it's a long answer's plain words
 * that go unasked.
 */
export function refPaths(text: string): string[] {
  const codes = [...text.matchAll(CODE)].map((match) => codeWord(match[2]!)).filter((code) => /[\\/]/.test(code) || NAMED.test(code));
  const words = [...codes, ...[...text.matchAll(WORD)].map((match) => match[0])].map((word) => word.replace(LINE, "")).filter(pathish);
  const targets = linkTargets(text).map((target) => target.replace(LINE, "")).filter((target) => !target.startsWith("#"));
  return [...new Set([...targets, ...words])].slice(0, 200);
}

/** The targets of the pictures a reply's text shows as it is drawn: none in a fence, an inline code or an html tag. */
export function shownPictures(text: string): string[] {
  const codeAt = fenceWalk();
  const prose = tidy(text)
    .split("\n")
    .map((line) => (codeAt(line) === null ? line : ""))
    .join("\n")
    .replace(/\[[^\]\n]*\](?=[(\[])/g, "[]")
    .replace(CODE, "` `")
    .replace(/<[a-z][\w-]*\s[^>\n]*=[^>\n]*>/gi, "");
  return prose.split("![](").slice(1).flatMap((rest) => linkTargets(`[](${rest}`).slice(0, 1));
}

// What Rust's `paths` last found of each session's words, while the app runs: an answer drawn again (its session opened
// again, its row back in view) has its links at once, never its plain words first, till the new reply comes.
const EMPTY_PATHS: Record<string, unknown> = Object.freeze({});
const seenPaths = new Map<string, Record<string, unknown>>();
const pathListeners = new Set<() => void>();
export const subscribePaths = (listener: () => void) => {
  pathListeners.add(listener);
  return () => void pathListeners.delete(listener);
};
export const pathsSeen = <Hit>(owner: string | undefined): Record<string, Hit> => ((owner && seenPaths.get(owner)) || EMPTY_PATHS) as Record<string, Hit>;
export function sawPaths(owner: string, paths: readonly string[], found: Record<string, unknown>) {
  const prev = seenPaths.get(owner);
  const seen = { ...prev };
  let changed = !prev;
  for (const path of paths) {
    if (Object.hasOwn(found, path)) {
      const next = found[path];
      if (!changed && JSON.stringify(seen[path]) !== JSON.stringify(next)) changed = true;
      seen[path] = next;
    } else if (Object.hasOwn(seen, path)) {
      changed = true;
      delete seen[path];
    }
  }
  if (!changed) return;
  seenPaths.set(owner, seen);
  for (const listener of pathListeners) listener();
}

/**
 * A reply as Copy response gives it: each message card's JSON turned back into its words, a `text` fence titled
 * where it goes [D520]. JSON that isn't a card stays as written. `drew`: what its turn drew, before it.
 */
export function copiedReply(text: string, drew?: string): string {
  return (drew ? `${drew}\n\n` : "") + text.replace(/^([ \t]*)```brigadier-message[^\n]*\n([\s\S]*?)\n[ \t]*```[ \t]*$/gm, (fence, pad: string, json: string) => {
    const spec = messageOf(json);
    if (!spec) return fence;
    return [`\`\`\`text ${spec.to}`, ...spec.text.split("\n"), "```"].map((line) => pad + line).join("\n");
  });
}
