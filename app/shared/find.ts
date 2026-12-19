// Find in the conversation's words, for both apps [D470]: what a row says, lower case, as the fields Rust's
// `thread/find.rs` searches, where a text is in it, and the bar's count. The desktop's marks are its own (find-text.ts).
import type { Item } from "./thread";

/** Counting stops here: "250+ results". */
export const MAX_RESULTS = 250;

/** Lower case, code unit by code unit where lowering a character would change its length. */
export function lower(text: string): string {
  const all = text.toLowerCase();
  if (all.length === text.length) return all;
  let out = "";
  for (const unit of text.split("")) {
    const lowered = unit.toLowerCase();
    out += lowered.length === 1 ? lowered : unit;
  }
  return out;
}

/** Where `needle` (lower case) starts in `text` (lower case), each match after the last one's end. */
export function positions(text: string, needle: string): number[] {
  const out: number[] = [];
  if (needle === "") return out;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

const FENCE = /^\s{0,3}```/;
const INLINE_CODE = /(`+)([\s\S]*?[^`])\1(?!`)/;
const unmarkedProse = (text: string) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__|~~|`/g, "");

/** Markdown's marks, which an answer drawn shows without: fences, heads, quotes, list marks, links' targets, emphasis. Code keeps what it says. */
export function unmarked(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (FENCE.test(line)) {
        fenced = !fenced;
        return "";
      }
      if (fenced) return line;
      const rest = line.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "");
      // Prose and inline code by turns: [prose, ticks, code, prose, …].
      return rest
        .split(new RegExp(INLINE_CODE.source, "g"))
        .map((part, index) => (index % 3 === 0 ? unmarkedProse(part) : index % 3 === 2 ? part : ""))
        .join("");
    })
    .join("\n");
}

const wordsBy = new WeakMap<Item, string>();

/**
 * What a row says, lower case, as find reads it while the row isn't drawn: its words, not every label it draws. The
 * same fields as Rust's `thread/find.rs`, which searches the rows not loaded.
 */
export function words(item: Item): string {
  let out = wordsBy.get(item);
  if (out !== undefined) return out;
  const fields =
    item.kind === "message" ? [item.role === "assistant" ? unmarked(item.text) : item.text]
    : item.kind === "notice" ? ["text" in item ? item.text : ""]
    : item.kind === "reasoning" ? [item.heading, item.text]
    : item.kind === "tool" ? [item.name, (item.step ?? "other") === "other" ? "" : item.input] // another tool's row shows only its name
    : item.kind === "question" ? [item.question, item.answer]
    : item.kind === "childAgent" ? [item.title, item.answer]
    : item.kind === "fileChange" ? item.changes.map((change) => change.path)
    : [];
  out = lower(fields.filter(Boolean).join("\n"));
  wordsBy.set(item, out);
  return out;
}

/** "2 / 7 results", "1 / 1 result", "3 / 250+ results", "0 results". */
export function findLabel(active: number, count: number, more: boolean): string {
  if (count === 0) return "0 results";
  if (more) return `${active + 1} / ${MAX_RESULTS}+ results`;
  return `${active + 1} / ${count} ${count === 1 ? "result" : "results"}`;
}
