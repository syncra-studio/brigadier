// Find in the conversation, for both apps [D470]: Rust's count of what matches in each row (`thread/find.rs`), asked and
// kept as the bar's text and the thread change, its matches in the order the list draws them, and the bar's count. The
// marks are each app's own (the desktop's find-text.ts, the phone's Find.tsx).
import { useEffect, useRef, useState } from "react";
import { blockOpen } from "./blocks";
import type { Line } from "./lines";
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

/** Rust's count on its way, or not to be had (offline or an error) [D501]. */
export type FindState = "searching" | "failed" | null;
export const FIND_NOTES = { searching: "Searching older…", failed: "Older not searched" } as const;
/** "2 / 7 results", "1 / 1 result", "3 / 250+ results", "0 results"; `compact`, as a phone's: "2/7", "3/250+", "0". None found while not all is searched says that instead. */
export function findLabel(active: number, count: number, more: boolean, state: FindState, compact = false): string {
  if (count === 0 && state) return FIND_NOTES[state];
  if (compact) return count === 0 ? "0" : more ? `${active + 1}/${MAX_RESULTS}+` : `${active + 1}/${count}`;
  if (count === 0) return "0 results";
  if (more) return `${active + 1} / ${MAX_RESULTS}+ results`;
  return `${active + 1} / ${count} ${count === 1 ? "result" : "results"}`;
}

/**
 * A match in a row as both apps count it from the rows the list draws (`Line[]`), never from the session's items:
 * in `item` (the row's own, a batch's, an opened group's step, or one a closed fold holds, `folded`), or in the row's
 * own labels; `back` counts it from that one's last match, as words keep the newest.
 */
export type Away = { row: string; back: number; item?: string; folded?: boolean };
type Unloaded = readonly { n: number; count: number }[];
/**
 * Matches in conversation order [D504]: `before` in the rows older than those held (`older`), the `ranges` in those
 * held, then `after` in the rows newer than an island find went to (`newer`). `H`: an app's own match in a row drawn.
 */
export type Found<H = never> = { ranges: (H | Away)[]; more: boolean; before: number; older: Unloaded; after: number; newer: Unloaded };
export const NOTHING: Found = { ranges: [], more: false, before: 0, older: [], after: 0, newer: [] };
export const countOf = (found: Found<unknown>) => found.before + found.ranges.length + found.after;
/** Rust's count for `needle` in every row, held or not: each row's `n` and how many. */
export type OlderFound = { needle: string; matches: Unloaded; more: boolean };
export type FindReply = { ok: true; matches: Unloaded; more: boolean } | { ok: false };

const REST_MS = 150;
const AGAIN_MS = 1000;
/**
 * Rust's count for the bar's text: asked once the text rests, then again, quietly and at most once a second, as the
 * thread changes (`changed`), which is also when one that failed is tried again.
 */
export function useThreadFind(needle: string, ask: ((query: string, limit: number) => Promise<FindReply>) | undefined, changed: unknown): { answer: OlderFound | null; state: FindState } {
  const [answer, setAnswer] = useState<OlderFound | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const again = useRef(() => {});
  useEffect(() => {
    if (!needle || !ask) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let [busy, stale] = [false, false];
    const soon = (ms: number) => {
      timer ??= setTimeout(() => {
        timer = undefined;
        [busy, stale] = [true, false];
        const done = (found: FindReply) => {
          if (!live) return;
          busy = false;
          if (found.ok) setAnswer({ needle, matches: found.matches, more: found.more });
          setFailed(found.ok ? null : needle);
          if (stale) soon(AGAIN_MS);
        };
        ask(needle, MAX_RESULTS).then(done, () => done({ ok: false }));
      }, ms);
    };
    again.current = () => (busy ? void (stale = true) : soon(AGAIN_MS));
    soon(REST_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      again.current = () => {};
    };
  }, [needle, ask]);
  useEffect(() => again.current(), [changed]);
  const mine = needle !== "" && answer?.needle === needle ? answer : null;
  return { answer: mine, state: !needle || !ask ? null : failed === needle ? "failed" : mine ? null : "searching" };
}

/** The first item with `n` at least `n`: items come in `n` order. */
function firstAt(items: readonly Item[], n: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((items[middle]!.n ?? 0) < n) low = middle + 1;
    else high = middle;
  }
  return low;
}

const coveredBy = new WeakMap<Line, Item[]>();
/** What a closed work fold or group holds, which the list doesn't draw; a running turn's work the user shut, all of it so far [D93]. */
export function covered(line: Line, items: readonly Item[]): Item[] {
  if (line.type === "work" && line.parts && line.open === false) {
    // A block's: each turn's own; while it is open no thought, which it doesn't show opened.
    const all = coveredBy.get(line) ?? line.parts.flatMap((part) => covered({ ...line, ...part, parts: undefined }, items)).filter((item) => item.kind !== "reasoning" || !blockOpen(line.turn));
    coveredBy.set(line, all);
    return all;
  }
  const shut = line.type === "work" && line.open === false && !line.fold && !line.work ? line.turn : undefined;
  const span = shut ? [shut.workStart ?? 0, Number.MAX_SAFE_INTEGER] : line.type === "work" && line.open === false ? (line.fold ?? line.work)?.folded : line.type === "group" && !line.open ? line.item.span : undefined;
  if (!span) return [];
  let out = coveredBy.get(line);
  if (out) return out;
  const kept = shut ? (shut.kept ?? []) : line.type === "work" ? ((line.fold ?? line.work)?.kept ?? []) : [];
  out = [];
  for (let at = firstAt(items, span[0]!); at < items.length && (items[at]!.n ?? 0) <= span[1]!; at++) {
    const item = items[at]!;
    // Brigadier's own words to the agent are never a row (lines.ts).
    if (item.kind === "message" && item.role === "user" && item.origin === "system") continue;
    // Shut while it runs, its own turn's work: no thought, which a live thread never shows, nor the message that opened it [D172].
    if (shut && (item.turnId !== shut.id || item.kind === "reasoning" || (item.kind === "message" && item.role === "user" && !item.steer))) continue;
    // A group's own, as it opens: a thought it doesn't show there is no match [D172].
    if (!item.hidden && !kept.includes(item.n!) && !(line.type === "work" && line.drawn?.includes(item.n!)) && (line.type !== "group" || line.members.includes(item))) out.push(item);
  }
  coveredBy.set(line, out);
  return out;
}

/** `count` matches, at most the newest `cap`, as `Away`s like `base`, oldest first. */
const awayOf = (count: number, base: Omit<Away, "back">, cap: number): Away[] => {
  const kept = Math.max(0, Math.min(count, cap));
  return Array.from({ length: kept }, (_, index) => ({ ...base, back: kept - 1 - index }));
};

/**
 * The newest `MAX_RESULTS` matches in the rows the list draws, oldest first: a row drawn by its own (`drawn`, the
 * desktop's text on screen), else by what it last showed (`textOf`) or Rust's count of its item (`counted`); an opened
 * group by its steps, a closed fold or group by what it holds. Hidden rows, Brigadier's own words and thoughts not
 * shown are never counted.
 */
export function findInLines<H>(rows: readonly Line[], items: readonly Item[], needle: string, counted: OlderFound | null, drawn?: (line: Line) => { hits: H[]; more: boolean } | undefined, textOf?: (line: Line) => string | undefined): { ranges: (H | Away)[]; more: boolean } {
  if (needle === "") return { ranges: [], more: false };
  const counts = new Map(counted?.needle === needle ? counted.matches.map((match) => [match.n, match.count]) : []);
  const countIn = (item: Item) => (item.n === undefined ? 0 : (counts.get(item.n) ?? 0));
  const newest: (H | Away)[][] = [];
  let count = 0;
  let more = false;
  for (let index = rows.length - 1; index >= 0 && !more; index--) {
    const line = rows[index]!;
    const hits: (H | Away)[] = [];
    // Only as many as can still count (one past the cap says there are more).
    const room = () => MAX_RESULTS + 1 - count - hits.length;
    const own = drawn?.(line);
    if (own) {
      hits.push(...own.hits);
      more = own.more;
    } else if (line.type === "item") {
      const said = textOf?.(line);
      if (said !== undefined || !line.batch) hits.push(...awayOf(said === undefined ? countIn(line.item) : positions(said, needle).length, { row: line.id, item: line.item.id }, room()));
      // Subagents started together are one row: each one's own, newest first as the cap keeps the newest.
      else for (const each of line.batch.slice().reverse()) hits.unshift(...awayOf(countIn(each), { row: line.id, item: each.id }, room()));
    } else if (line.type === "group" && line.open) {
      for (const step of line.steps.slice().reverse()) hits.unshift(...awayOf(countIn(step.item), { row: line.id, item: step.id }, room()));
    } else hits.push(...awayOf(positions(textOf?.(line) ?? "", needle).length, { row: line.id }, room()));
    // What a closed fold holds: newest first, as the cap keeps the newest.
    const folded: Away[][] = [];
    let held = 0;
    for (const item of covered(line, items).slice().reverse()) {
      if (room() - held <= 0) break;
      const away = awayOf(countIn(item), { row: line.id, item: item.id, folded: true }, room() - held);
      folded.push(away);
      held += away.length;
    }
    for (const each of folded.reverse()) hits.push(...each);
    count += hits.length;
    if (count > MAX_RESULTS) more = true;
    newest.push(hits);
  }
  const all: (H | Away)[] = [];
  for (const hits of newest.reverse()) all.push(...hits);
  return { ranges: all.slice(Math.max(0, all.length - MAX_RESULTS)), more };
}

const total = (matches: Unloaded) => matches.reduce((sum, match) => sum + match.count, 0);
/**
 * The thread's matches with Rust's in the rows not held: those older than `cursor` ahead of them, those from `end` on
 * after them; the newest kept past `MAX_RESULTS`.
 */
export function withOlder<H>(found: { ranges: (H | Away)[]; more: boolean }, older: OlderFound | null, needle: string, cursor: number | null, end: number | null): Found<H> {
  if (!older || older.needle !== needle || needle === "") return { ...found, before: 0, older: [], after: 0, newer: [] };
  const newer = end === null ? [] : older.matches.filter((match) => match.n >= end);
  const unloaded = cursor === null ? [] : older.matches.filter((match) => match.n < cursor);
  const [allNewer, all] = [total(newer), total(unloaded)];
  const after = Math.min(allNewer, MAX_RESULTS);
  const ranges = found.ranges.slice(Math.max(0, found.ranges.length - (MAX_RESULTS - after)));
  const before = Math.max(0, Math.min(all, MAX_RESULTS - after - ranges.length));
  return { ranges, more: found.more || older.more || before < all || after < allNewer || ranges.length < found.ranges.length, before, older: unloaded, after, newer };
}

/** The row not loaded holding match `index` (older or newer than the rows held), and which of its matches from its last. */
export function unloadedAt(found: Found<unknown>, index: number): { n: number; back: number } | null {
  // The newer ones kept are the newest: counted from the last.
  let left = index < found.before ? found.before - 1 - index : countOf(found) - 1 - index;
  const side = index < found.before ? found.older : found.newer;
  for (let at = side.length - 1; at >= 0; at--) {
    const match = side[at]!;
    if (left < match.count) return { n: match.n, back: left };
    left -= match.count;
  }
  return null;
}

export const sameAway = (a: Away, b: Away) => a.row === b.row && a.back === b.back && a.item === b.item;

/**
 * Where the match gone to (`at` in `last`) is now the thread changed under the bar (`found`): the same one where it
 * still is (`same`, its place in `found.ranges`, else -1); one not loaded keeps its place counted from its own side.
 */
export function keptAt(last: Found<unknown>, found: Found<unknown>, at: number, same: number): number {
  const count = countOf(found);
  const newer = at >= last.before + last.ranges.length;
  const index = same >= 0 ? found.before + same : at < last.before ? at : newer ? count - (countOf(last) - at) : at - last.before + found.before;
  return Math.max(0, Math.min(index, count - 1));
}
