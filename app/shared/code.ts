// A reply's code block's words and fold, for both apps: drawing stays in each.

/** A block longer than this many lines starts folded, to `FOLDED_LINES`. */
export const LONG_LINES = 14;
export const FOLDED_LINES = 10;

const NAMES: Record<string, string> = {
  bash: "Bash",
  sh: "Shell",
  zsh: "Shell",
  shell: "Shell",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  json: "JSON",
  diff: "Diff",
  css: "CSS",
  html: "HTML",
  md: "Markdown",
  markdown: "Markdown",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  sql: "SQL",
  svg: "SVG",
  latex: "LaTeX",
};
export const languageName = (language: string) => NAMES[language.toLowerCase()] ?? (language ? language[0]!.toUpperCase() + language.slice(1) : "Text");

/** A plain-text block, like a draft to copy, wraps instead of scrolling sideways [D248]. */
export const isProse = (language: string) => /^(|text|txt|plain|plaintext)$/i.test(language);

export const linesWords = (count: number) => `· ${count.toLocaleString()} lines`;
/** `tail`: still streaming, its last lines on show, so the rest is above them. */
export const foldWords = (open: boolean, count: number, tail = false) =>
  open ? "Show less" : tail ? `Show more · lines 1–${(count - FOLDED_LINES).toLocaleString()}` : `Show more · lines ${FOLDED_LINES + 1}–${count.toLocaleString()}`;
/** A cut table's or formula's, by its `rows` when it has them. */
export const moreWords = (open: boolean, rows?: number) => (open ? "Show less" : rows ? `Show more · ${rows.toLocaleString()} rows` : "Show more");
/** A code block's or card's Copy, and its words once copied: a long block's say how many lines. */
export const wrapWords = (wrap: boolean) => (wrap ? "Don't wrap lines" : "Wrap lines");
export const copyWords = (copied: boolean, lines?: number) => (!copied ? "Copy" : lines ? `Copied ${lines.toLocaleString()} lines` : "Copied");
/** A diagram's toggle between its drawing and its Mermaid source, and why it can't be drawn [D53]. */
export const sourceWords = (shown: boolean) => (shown ? "Show diagram" : "Show code");
export const undrawnWords = (why: string) => `Can't draw this diagram: ${why}`;
/** A diagram still being written, in its place. */
export const DRAWING_DIAGRAM = "Drawing the diagram";
export const COPY_PICTURE = "Copy as picture";
export const DOWNLOAD = "Download";
export const OPEN_TAB = "Open in a tab";
/** The toggle between an HTML or SVG block's code and its page. */
export const previewWords = (shown: boolean) => (shown ? "Show code" : "Preview");

/** The languages whose name isn't their files' ending. */
const ENDINGS: Record<string, string> = {
  bash: "sh", shell: "sh", zsh: "sh", console: "txt", text: "txt", plain: "txt", plaintext: "txt", typescript: "ts", javascript: "js", python: "py",
  rust: "rs", markdown: "md", yaml: "yml", ruby: "rb", kotlin: "kt", csharp: "cs", "c#": "cs", "c++": "cpp", golang: "go", perl: "pl", elixir: "ex",
  haskell: "hs", powershell: "ps1", mermaid: "mmd", latex: "tex", objectivec: "m",
};
/** The name a code block's file goes by: the one its title gives, else its title's words or "code", with its language's ending. */
export function codeFileName(language: string, title?: string): string {
  const named = (title?.split(/[\\/]/).at(-1) ?? "").replace(/[:*?"<>|\p{Cc}]+/gu, " ").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 80);
  if (language !== "diff" && /\.[a-z0-9]{1,8}$/i.test(named)) return named;
  const low = language.toLowerCase();
  return `${named || "code"}.${ENDINGS[low] ?? (/^[a-z0-9]{1,10}$/.test(low) ? low : "txt")}`;
}

/** Whether a block is a page to preview: HTML, or an SVG picture. */
export const isPage = (language: string, code: string) => /^(html|svg)$/i.test(language) || (/^xml$/i.test(language) && /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code));
