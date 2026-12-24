// A reply's formulas, for both apps: found before Markdown reads the text, which would take their `_`, `*` and `\\` as
// its own marks. An inline one travels as a code span opening with MARK, a display one as a ```math fence.
import { fenceWalk } from "./markdown";

// Shows as nothing, and no code opens with it.
const MARK = "\u2061";

/** What stands on a line before a display formula: its quote's and list item's marks. */
const LEAD = String.raw`^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)`;
const OPENS = new RegExp(String.raw`${LEAD}(\$\$|\\\[)(?!\$)(.*)$`);
const CLOSES = { $$: /^(.*?)(?<!\\)\$\$[ \t]*([.,;:]?)[ \t]*$/, "\\[": /^(.*?)\\\][ \t]*([.,;:]?)[ \t]*$/ };
// Code spans and escapes first, so nothing in them is read as a formula. A `$` closes on the next one alone, touching
// its formula and no letter or digit after it, as `$5 to $10` never does.
const INLINE = /(?<![`\\])(`+)(?!`).*?(?<!`)\1(?!`)|\\\((.+?)\\\)|\\\[(.+?)\\\](?!\()|\\[\\$]|(?<!\$)\$\$((?:\\.|[^$\\])+?)\$\$(?!\$)|(?<![\w$])\$(?![\s$])((?:\\.|[^$\\`])+?)(?<!\s)\$(?![\w$])/g;

/** Whether what stands between two marks reads as a formula: never a price, a variable's name or a run of words. */
export function looksMath(body: string): boolean {
  const said = body.trim();
  if (!said || said.includes("`") || /(^|[^^_])[-+*/=<>,(]$/.test(said)) return false;
  if (/\\[a-zA-Z{},;:!%|\\]/.test(said)) return true;
  // What opens as an amount and goes on in words or closes a bracket it never opened: `$5/mo or 10$`, `(was $20)$`.
  if (/^\d.*([a-z]{3,}| [a-z]{2,} )|^[\d.,]+[)\]]/i.test(said) || /^(or|to|vs)$/i.test(said)) return false;
  if (/[a-z]{2,}[ ,;.]+[a-z]{2,}/i.test(said) || /^[\d.,\s%–-]*(?:,|–|-)[\d.,\s%–-]*$/.test(said)) return false;
  return /[\^_=+<>{}|*/]/.test(said) || !(/[a-z]{3,}/i.test(said) || /^\d.*\s/.test(said));
}

// A formula with a command in it that its line doesn't close yet; no price or shell variable (`$HOME`) opens one.
const UNCLOSED = /(?:(?<![\w\\$`])\$(?![\s$\d]|[A-Z]{2})[^$`]*?\\[a-zA-Z][^$`]*|\\\([^`]*)$/;

/**
 * `text` with its formulas as code Markdown leaves whole, each drawn by `mathOf` or its fence. While it's `live`, an
 * inline one still being written waits, or the line would grow by its longer source and shrink as it's drawn.
 */
export function mathInText(text: string, live = false): string {
  if (!/\$|\\[([]/.test(text)) return text;
  const codeAt = fenceWalk();
  const lines = text.split("\n");
  const out: string[] = [];
  let code = false;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    code = codeAt(line) !== null;
    if (code) {
      out.push(line);
      continue;
    }
    const [, lead = "", mark, rest = ""] = OPENS.exec(line) ?? [];
    const block = mark ? display(lines, at, lead, CLOSES[mark as keyof typeof CLOSES], rest, live) : null;
    if (block) {
      out.push(...block.lines);
      at = block.end;
      continue;
    }
    // A table's row: no formula runs from one cell into the next.
    const row = /^[ \t>]*\|/.test(line);
    out.push(
      line.replace(INLINE, (whole, _ticks, round?: string, square?: string, double?: string, single?: string) => {
        const body = round ?? square ?? double ?? single ?? "";
        return looksMath(body) && !(row && /(?<!\\)\|/.test(body)) ? `\`${MARK}${whole}\`` : whole;
      }),
    );
  }
  if (live && !code) out.push(out.pop()!.replace(UNCLOSED, ""));
  return out.join("\n");
}

/** The display formula opening at line `from` as its fence, and its last line; one the text ends in is left open while it's `live`, still being written. */
function display(lines: string[], from: number, lead: string, close: RegExp, rest: string, live: boolean): { lines: string[]; end: number } | null {
  const pad = lead.replace(/[^\s>]/g, " ");
  const bare = (line: string) => line.replace(pad.includes(">") ? /^[ \t>]+/ : /^[ \t]+/, "");
  const body: string[] = [];
  let blank = false;
  for (let at = from; at < lines.length; at++) {
    const line = at === from ? rest : bare(lines[at]!);
    const done = close.exec(line);
    // More words after the mark that closes it: one in a line of text.
    if (!done && at === from && (rest.includes("$$") || rest.includes("\\]"))) return null;
    if (/^(`{3}|~{3})/.test(line)) return null;
    body.push(done ? done[1]! + done[2]! : line);
    blank ||= at > from && !line;
    // Words after the opening mark, then a new paragraph: text (`$$ is the shell's PID`), whatever closes further on.
    if (blank && rest.trim()) return null;
    if (!done) continue;
    const said = body.map((each) => each.trimEnd()).filter(Boolean);
    return looksMath(said.join("\n")) ? { lines: [`${lead}\`\`\`math`, ...said.map((each) => pad + each), `${pad}\`\`\``], end: at } : null;
  }
  return blank || !live ? null : { lines: [`${lead}\`\`\`math`, ...body.filter(Boolean).map((each) => pad + each)], end: lines.length - 1 };
}

/** A code span's formula: as it was written, and its TeX; null for any other code. */
export function mathOf(code: string): { source: string; tex: string } | null {
  if (!code.startsWith(MARK)) return null;
  const source = code.slice(MARK.length);
  const edge = source.startsWith("$") && !source.startsWith("$$") ? 1 : 2;
  return { source, tex: source.slice(edge, -edge) };
}

/** A display formula's TeX as it is written in Markdown. */
export const displaySource = (tex: string) => `$$\n${tex}\n$$`;

/** Part of a text `mathInText` gave, with its inline formulas as they were written. */
export const writtenMath = (text: string) => text.replaceAll(new RegExp(`\`${MARK}([^\`]*)\``, "g"), "$1");
