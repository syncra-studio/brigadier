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
};
export const languageName = (language: string) => NAMES[language.toLowerCase()] ?? (language ? language[0]!.toUpperCase() + language.slice(1) : "Text");

/** A plain-text block, like a draft to copy, wraps instead of scrolling sideways [D248]. */
export const isProse = (language: string) => /^(|text|txt|plain|plaintext)$/i.test(language);

export const linesWords = (count: number) => `· ${count.toLocaleString()} lines`;
/** `tail`: still streaming, its last lines on show, so the rest is above them. */
export const foldWords = (open: boolean, count: number, tail = false) =>
  open ? "Show less" : tail ? `Show more · lines 1–${(count - FOLDED_LINES).toLocaleString()}` : `Show more · lines ${FOLDED_LINES + 1}–${count.toLocaleString()}`;
/** A code block's or card's Copy, and its words once copied: a long block's say how many lines. */
export const wrapWords = (wrap: boolean) => (wrap ? "Don't wrap lines" : "Wrap lines");
export const copyWords = (copied: boolean, lines?: number) => (!copied ? "Copy" : lines ? `Copied ${lines.toLocaleString()} lines` : "Copied");
/** A diagram's toggle between its drawing and its Mermaid source, its enlarge, and why it can't be drawn [D53]. */
export const sourceWords = (shown: boolean) => (shown ? "Show diagram" : "Show code");
export const ENLARGE = "Enlarge";
export const undrawnWords = (why: string) => `Can't draw this diagram: ${why}`;
