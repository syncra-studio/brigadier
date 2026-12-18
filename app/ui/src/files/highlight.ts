/**
 * A file's colours: the same shiki and pierre themes as the review diff [D1059, D1042], through @pierre/diffs's shared
 * highlighter, loaded on the first file so the app starts without it.
 */

/** A coloured piece of a line. */
export type Token = { content: string; colour: string | undefined; light: string | undefined; italic: boolean };

/** Text longer than this shows without colours, which would take too long to work out (the old cap). */
export const HIGHLIGHT_CHARS = 300_000;

/** The review diff's highlighter type (review/engine.tsx): one type may load per window. */
const HIGHLIGHTER = "shiki-wasm";

/** The lines of a file as coloured tokens, or null for a kind of file without a grammar. */
export async function highlight(text: string, path: string): Promise<Token[][] | null> {
  const { getFiletypeFromFileName, getSharedHighlighter } = await import("@pierre/diffs");
  const lang = getFiletypeFromFileName(path);
  if (lang === "text") return null;
  const shiki = await getSharedHighlighter({ themes: ["pierre-dark", "pierre-light"], langs: [lang], preferredHighlighter: HIGHLIGHTER });
  // Both themes' colours; theme.css's token-colour picks one by the page's color-scheme.
  return shiki
    .codeToTokens(text, { lang, themes: { dark: "pierre-dark", light: "pierre-light" }, defaultColor: false })
    .tokens.map((line) =>
      line.map((token) => ({ content: token.content, colour: token.htmlStyle?.["--shiki-dark"], light: token.htmlStyle?.["--shiki-light"], italic: token.htmlStyle?.["--shiki-dark-font-style"] === "italic" })),
    );
}
