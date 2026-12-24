// A formula's TeX as shapes react-native-svg draws, by MathJax in plain JavaScript: KaTeX, the desktop's, only makes web
// pages, and one page for each formula in a line of text is more than iOS keeps alive.
import { type JsxAST, parse } from "react-native-svg";

/** A formula drawn, its sizes in ems of its own text; `depth`: how far it hangs under the line's baseline. */
export type Drawn = { ast: JsxAST; width: number; height: number; depth: number };

/** What KaTeX knows by name and MathJax doesn't, so a reply reads the same on both. */
const MACROS: Record<string, string | [string, number]> = {
  bm: ["\\boldsymbol{#1}", 1], bold: ["\\mathbf{#1}", 1], emph: ["\\textit{#1}", 1], textmd: ["\\text{#1}", 1], underbar: ["\\underline{#1}", 1],
  operatornamewithlimits: ["\\operatorname*{#1}", 1], argmin: "\\operatorname*{arg\\,min}", argmax: "\\operatorname*{arg\\,max}", plim: "\\operatorname*{plim}",
  N: "\\mathbb{N}", R: "\\mathbb{R}", Z: "\\mathbb{Z}", natnums: "\\mathbb{N}", reals: "\\mathbb{R}", Reals: "\\mathbb{R}", real: "\\Re", image: "\\Im", cnums: "\\mathbb{C}", Complex: "\\mathbb{C}",
  lang: "\\langle", rang: "\\rangle", llbracket: "[\\![", rrbracket: "]\\!]", lBrace: "\\{\\!|", rBrace: "|\\!\\}", lq: "`", rq: "'",
  sout: ["\\enclose{horizontalstrike}{#1}", 1], larr: "\\leftarrow", rarr: "\\rightarrow", uarr: "\\uparrow", darr: "\\downarrow", harr: "\\leftrightarrow", lArr: "\\Leftarrow", rArr: "\\Rightarrow", hArr: "\\Leftrightarrow",
  Larr: "\\Leftarrow", Rarr: "\\Rightarrow", Harr: "\\Leftrightarrow", lrarr: "\\leftrightarrow", mapsfrom: "\\mathrel{\\unicode{x21A4}}",
  empty: "\\emptyset", exist: "\\exists", infin: "\\infty", isin: "\\in", notni: "\\not\\ni", plusmn: "\\pm", sdot: "\\cdot", sub: "\\subset", sube: "\\subseteq", supe: "\\supseteq", weierp: "\\wp", minuso: "\\circleddash",
  thickspace: "\\;", medspace: "\\:", enskip: "\\enspace", allowbreak: "", nobreak: "", relax: "", dotsx: "\\ldots", mathellipsis: "\\ldots",
  vcentcolon: "\\mathrel{:}", ratio: "\\mathrel{:}", P: "\\unicode{xB6}", dag: "\\dagger", ddag: "\\ddagger", pounds: "\\unicode{xA3}", mathsterling: "\\unicode{xA3}", copyright: "\\unicode{xA9}", oiint: "\\mathop{\\unicode{x222F}}",
};
/** The strokes MathJax leaves to its page's style. */
const STROKES: Record<string, string> = { solid: "", dashed: ' stroke-dasharray="140"', dotted: ' stroke-dasharray="0,140" stroke-linecap="round"' };
const PACKAGES = ["base", "ams", "amscd", "boldsymbol", "braket", "cancel", "color", "configmacros", "enclose", "mathtools", "newcommand", "textmacros", "unicode"];

function start(): (tex: string, display: boolean) => string {
  // Read in only here, with the first formula a reply has, so nothing else waits for it.
  const { TeX } = require("mathjax-full/js/input/tex.js") as typeof import("mathjax-full/js/input/tex.js");
  const { SVG } = require("mathjax-full/js/output/svg.js") as typeof import("mathjax-full/js/output/svg.js");
  const { liteAdaptor } = require("mathjax-full/js/adaptors/liteAdaptor.js") as typeof import("mathjax-full/js/adaptors/liteAdaptor.js");
  const { HTMLDocument } = require("mathjax-full/js/handlers/html/HTMLDocument.js") as typeof import("mathjax-full/js/handlers/html/HTMLDocument.js");
  require("mathjax-full/js/input/tex/ams/AmsConfiguration.js");
  require("mathjax-full/js/input/tex/amscd/AmsCdConfiguration.js");
  require("mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js");
  require("mathjax-full/js/input/tex/braket/BraketConfiguration.js");
  require("mathjax-full/js/input/tex/cancel/CancelConfiguration.js");
  require("mathjax-full/js/input/tex/color/ColorConfiguration.js");
  require("mathjax-full/js/input/tex/configmacros/ConfigMacrosConfiguration.js");
  require("mathjax-full/js/input/tex/enclose/EncloseConfiguration.js");
  require("mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js");
  require("mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js");
  require("mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js");
  require("mathjax-full/js/input/tex/unicode/UnicodeConfiguration.js");
  const adaptor = liteAdaptor();
  const formatError = (_: unknown, error: Error) => {
    throw error;
  };
  const page = new HTMLDocument(adaptor.parse("", "text/html"), adaptor, { InputJax: new TeX({ packages: PACKAGES, macros: MACROS, ignoreDuplicateLabels: true, formatError }), OutputJax: new SVG({ fontCache: "none" }) });
  return (tex, display) => adaptor.innerHTML(page.convert(tex, { display, em: 16, ex: 8, containerWidth: 1e6 }) as never);
}

let engine: ReturnType<typeof start> | undefined;
/** What names something for the formulas after it, which on the desktop each start afresh. */
const NAMES = /\\(re)?new|\\def|\\let\b|\\Declare|\\mathtools/;
/** The most ems a side may have, so no `\rule` asks for a picture iOS can't hold. */
const MOST = 200;

/** Null for TeX that can't be read. */
export function svgOf(tex: string, display: boolean): { svg: string; width: number; height: number; depth: number } | null {
  try {
    engine ??= start();
    const said = tex
      // A number at the line's end would take the whole page's width: it follows its formula instead.
      .replace(/\\tag(\*?)\s*\{([^{}]*)\}/g, (_, star: string, tag: string) => `\\qquad\\text{${star ? tag : `(${tag})`}}`)
      // MathJax 3 stops at a bare currency sign past Latin's.
      .replace(/[\u20a0-\u20cf]/g, (sign) => `\\unicode{x${sign.charCodeAt(0).toString(16)}}`);
    // Lines of their own outside any environment: MathJax would run them together.
    const svg = engine(display && /\\\\/.test(said) && !/\\begin\b/.test(said) ? `\\begin{gathered}${said}\\end{gathered}` : said, display);
    const [, top = 0, width = 0, height = 0] = (/^<svg[^>]* viewBox="([^"]*)"/.exec(svg)?.[1] ?? "").split(" ").map((each) => Number(each) / 1000);
    if (!(width > 0 && height > 0 && width < MOST && height < MOST)) return null;
    const plain = svg
      .replace(/^<svg[^>]*?( viewBox="[^"]*")[^>]*>/, "<svg$1>")
      .replace(/ data-[\w-]+="[^"]*"/g, "")
      .replace(/ class="mjx-(\w+)"/g, (_, line: string) => ` fill="none" stroke-width="70"${STROKES[line] ?? ""}`)
      // The middle of a stretched bracket, brace or arrow: react-native-svg misplaces an svg within an svg.
      .replace(/(?<=.)<svg ([^>]*)>(.*?)<\/svg>/g, (_, list: string, inside: string, at: number) => {
        const of = (name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`).exec(list)?.[1] ?? "0";
        const [x = 0, y = 0, w = 0, h = 0] = of("viewBox").split(" ").map(Number);
        return `<clipPath id="c${at}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath><g transform="translate(${Number(of("x")) - x},${Number(of("y")) - y})" clip-path="url(#c${at})">${inside}</g>`;
      });
    return { svg: plain, width, height, depth: top + height };
  } catch {
    return null;
  } finally {
    if (NAMES.test(tex)) engine = undefined;
  }
}

// shortcut: never cleared, as the diagrams' own; bound it if threads ever hold thousands of formulas.
const drawn = new Map<string, Drawn | null>();
export function drawTex(tex: string, display: boolean): Drawn | null {
  const at = `${display}\n${tex}`;
  if (!drawn.has(at)) {
    const made = svgOf(tex, display);
    const ast = made && parse(made.svg);
    drawn.set(at, ast ? { ...made, ast } : null);
  }
  return drawn.get(at)!;
}
