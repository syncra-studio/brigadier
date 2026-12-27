// What a reply's markdown needs of its tree and source before Markdown.tsx draws it, and what its parts share.
import { Children, createContext, isValidElement, type ReactElement, type ReactNode } from "react";
import type { TextStyle } from "react-native";
import { type definitionsOf, fenceWalk, type Node, textOf, withDefinitions } from "../../../app/shared/markdown";
import { picturesMeet } from "../../../app/shared/picture-rows";
import type { Named } from "../compose/parts";
import { type Hit, hitsIn, washEach } from "./Find";

/** The text a block's words take and whether they sit on the user's bubble; `room`: the width its line has, where not the thread's. */
export const Look = createContext<{ base: TextStyle; bubble: boolean; keep: string; onLink?: (url: string) => void; chips?: readonly Named[]; room?: number }>({ base: {}, bubble: false, keep: "" });
/** How deep a list is: a child bullet list draws circles. */
export const Depth = createContext(0);

type Tagged = ReactElement<{ node?: Node; className?: string; children?: ReactNode; style?: TextStyle }>;
export const tagOf = (child: ReactNode) => (isValidElement(child) ? ((child as Tagged).props.node?.tagName ?? (typeof child.type === "string" ? child.type : undefined)) : undefined);
export const elements = (children: ReactNode) => Children.toArray(children).filter(isValidElement) as Tagged[];
// A long press on selectable text always shows iOS's Copy over a link's own sheet, so text holding a link isn't selectable [D176].
export const holdsLink = (children: ReactNode): boolean => elements(children).some((child) => tagOf(child) === "a" || holdsLink(child.props.children));

/** One box for the reply's blocks, so the words between them never land outside a text. */
export const box = () => (tree: Node) => {
  tree.children = [{ type: "element", tagName: "div", properties: {}, children: tree.children ?? [] }];
};
const BLOCK = /^(div|section|p|h[1-6]|ul|ol|li|blockquote|table|thead|tbody|tr|th|td|pre|hr)$/;
/** Whitespace as a browser lays it out: a run is one space, none at a block's edge or around a line break; code keeps its own. */
export const collapse = () => (tree: Node) => {
  const walk = (node: Node) => {
    if (node.tagName === "pre" || node.tagName === "code") return;
    const kids = node.children ?? [];
    const edge = (at: number) => at < 0 || at >= kids.length || kids[at]!.tagName === "br" || BLOCK.test(kids[at]!.tagName ?? "");
    const block = node.type === "root" || BLOCK.test(node.tagName ?? "");
    kids.forEach((child, at) => {
      if (child.type !== "text") return walk(child);
      let value = child.value!.replace(/[ \t\n\r\f]+/g, " ");
      if ((at === 0 && block) || (at > 0 && edge(at - 1))) value = value.replace(/^ /, "");
      if ((at === kids.length - 1 && block) || (at < kids.length - 1 && edge(at + 1))) value = value.replace(/ $/, "");
      child.value = value;
    });
    node.children = kids.filter((child) => child.type !== "text" || child.value);
  };
  walk(tree);
};

/** Find's matches in what draws its own words (a fence, a code span), and a `mark`'s own. */
export const nodeHits = new WeakMap<object, Hit[]>();
/** Find's matches as `mark`s, each within one block, over the edge of a bold word or a link too; `back` as `Wash`'s. */
export const markHits = (needle: string, back: number) => () => (tree: Node) => {
  const runs: Node[][] = [[]];
  const walk = (node: Node) => {
    for (const child of node.children ?? []) {
      const apart = child.tagName === "br" || BLOCK.test(child.tagName ?? "");
      if (apart) runs.push([]);
      if (child.type === "text" || child.tagName === "code" || child.tagName === "pre") runs.at(-1)!.push(child);
      else walk(child);
      if (apart) runs.push([]);
    }
  };
  walk(tree);
  const texts = runs.map((run) => run.map(textOf).join(""));
  washEach(texts, { needle, back, opens: false }).forEach((wash, at) => {
    const hits = wash ? hitsIn(texts[at]!, wash) : [];
    let start = 0;
    for (const node of hits.length ? runs[at]! : []) {
      const [from, to] = [start, (start += textOf(node).length)];
      const mine = hits.flatMap((hit) => (hit.from < to && hit.to > from ? { from: Math.max(0, hit.from - from), to: Math.min(to, hit.to) - from, current: hit.current } : []));
      if (mine.length) nodeHits.set(node, mine);
    }
  });
  const split = (node: Node) => {
    node.children = node.children?.flatMap((child) => {
      const hits = child.type === "text" && nodeHits.get(child);
      if (!hits) return child.tagName === "pre" ? child : (split(child), child);
      const words = child.value!;
      let at = 0;
      const out: Node[] = [];
      for (const hit of hits) {
        const mark: Node = { type: "element", tagName: "mark", properties: {}, children: [{ type: "text", value: words.slice(hit.from, hit.to) }] };
        nodeHits.set(mark, [hit]);
        out.push({ type: "text", value: words.slice(at, hit.from) }, mark);
        at = hit.to;
      }
      return [...out, { type: "text", value: words.slice(at) }].filter((each) => each.type !== "text" || each.value);
    });
  };
  split(tree);
};

/** Splits streaming markdown into fence-safe top-level blocks so finished paragraphs skip AST re-parsing on each token. */
export function splitBlocks(source: string): string[] {
  const lines = source.split("\n");
  const walk = fenceWalk();
  const blocks: string[] = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const inFence = walk(lines[i]!) !== null;
    if (!inFence && lines[i] === "" && i > start && i + 1 < lines.length) {
      const next = lines[i + 1]!;
      if (next !== "" && !/^[ \t>*+\-|]|^\d+\./.test(next) && !picturesMeet(lines.slice(start, i).join("\n"), next)) {
        blocks.push(lines.slice(start, i).join("\n"));
        start = i + 1;
      }
    }
  }
  blocks.push(lines.slice(start).join("\n"));
  return blocks;
}

/** A block, or a part of its long list, `from` characters into it; `start` and `loose` are the whole list's, which a part alone can't see. */
export type Part = { text: string; from: number; joined?: boolean; start?: number; loose?: boolean };
/** The items a part of a long list holds. */
const PART_ITEMS = 4;
const LIST_ITEM = /^( {0,3})(?:([-*+])|(\d{1,9})([.)]))( {1,4})(?=\S)/;
const MARKED = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const RULE = /^ {0,3}([-*])[ \t]*(?:\1[ \t]*){2,}$/;
// An item whose first line opens a fence, which fenceWalk doesn't see, or an html comment, which may hold anything.
const HIDDEN = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+|>\s*)+(?:`{3}|~{3})|<!--/;
// A link definition, whose address or label may run over lines: which of two wins is the whole block's to say.
const DEFINES = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*\[(?:\\.|[^[\]\\])+\]:/m;
/**
 * Splits a block's long lists into parts of a few items, so one still being written parses only its last part. Only
 * where the parts surely draw as the whole does: a list that turns out unclear stays in one, as does what follows it.
 */
function splitLists(block: string): Part[] {
  const whole = [{ text: block, from: 0 }];
  // A footnote is drawn at its part's end, so its list stays whole.
  if (block.includes("[^") || DEFINES.test(block)) return whole;
  const lines = block.split("\n");
  const walk = fenceWalk();
  const parts: (Omit<Part, "text" | "from"> & { at: number })[] = [{ at: 0 }];
  // The list being read: its marker's kind, first number, items, the current one's indent, and its first part.
  let list: { kind: string; first: number; count: number; width: number; part: number; loose: boolean; unsure: boolean; nested: boolean } | undefined;
  let [blank, fenced, lazy] = [true, false, false];
  const close = () => {
    if (!list) return;
    // A blank line perhaps only a child list's: whether this one is loose isn't known.
    if (list.unsure && !list.loose) parts.length = list.part + 1;
    else if (parts.length > list.part + 1) for (const part of parts.slice(list.part)) part.loose = list.loose;
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    const inside = fenced;
    fenced = walk(line) !== null;
    if (!line.trim()) {
      blank ||= !inside;
      continue;
    }
    const after = blank;
    blank = false;
    const indent = line.search(/\S/);
    const hit = inside || fenced || RULE.test(line) ? null : LIST_ITEM.exec(line);
    const unclear = HIDDEN.test(line) || /^ *\t/.test(line);
    if (!list) {
      if (inside || fenced) continue;
      if (unclear || /^ {0,3}</.test(line)) return whole;
      // A list opening with an empty item, or too far in, isn't read.
      if (!hit && MARKED.test(line) && !RULE.test(line)) return whole;
      if (!hit) continue;
      // Under a line of text, only a list from 1 starts.
      if (!after && hit[3] && hit[3] !== "1") return whole;
    } else if (lazy || unclear || (inside && indent < list.width)) {
      // Past a line that may or may not be the item's own, only the list's sure end is safe.
      if (lazy && after && !indent && !MARKED.test(line)) break;
      parts.length = list.part + 1;
      return cut(lines, parts);
    } else if (indent >= list.width) {
      if (inside) continue;
      const marked = MARKED.test(line);
      if (after && (!list.nested || (indent === list.width && !marked))) list.loose = true;
      else if (after) list.unsure = true;
      list.nested ||= marked;
      continue;
    } else if (!hit) {
      if (after && !indent && !MARKED.test(line)) break;
      lazy = true;
      continue;
    }
    const kind = hit[2] ?? hit[4]!;
    const width = hit[0].length;
    const nested = MARKED.test(line.slice(width));
    if (list?.kind === kind) {
      list.loose ||= after;
      if (list.count % PART_ITEMS === 0) parts.push({ at, joined: true, start: hit[3] ? list.first + list.count : undefined });
      Object.assign(list, { count: list.count + 1, width, nested });
    } else {
      close();
      // Another kind of marker is another list, which sits as far off as a block does.
      if (list) parts.push({ at });
      list = { kind, first: Number(hit[3] ?? 1), count: 1, width, part: parts.length - 1, loose: false, unsure: false, nested };
    }
  }
  close();
  return cut(lines, parts);
}
/** What `definitionsOf` found that Markdown takes as one too: other words after a `[label]:` are drawn, at the end of each part given them. */
const DEFINED = /^\[\^|^\[[^\]]+\]:\s*(?:<[^>]*>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
/** A reply's blocks as they're drawn, its long lists in parts if `split`, each with the link definitions it names from elsewhere. */
export function partsOf(blocks: string[], definitions: ReturnType<typeof definitionsOf>, split: boolean): (Part & { block: number })[] {
  const parts = split && definitions.every(([, line]) => DEFINED.test(line)) ? splitLists : (text: string): Part[] => [{ text, from: 0 }];
  return blocks.flatMap((text, block) => parts(text).map((part) => ({ ...part, block, text: withDefinitions(part.text, definitions) })));
}
function cut(lines: string[], parts: (Omit<Part, "text" | "from"> & { at: number })[]): Part[] {
  let from = 0;
  return parts.map(({ at, ...part }, index) => {
    const text = lines.slice(at, parts[index + 1]?.at).join("\n");
    from += text.length + 1;
    return { ...part, text, from: from - text.length - 1 };
  });
}
/** Gives a list's part the whole list's number and spacing. */
export const asWhole = ({ start, loose }: Pick<Part, "start" | "loose">) => (tree: { children: { type: string; start?: number | null; spread?: boolean | null }[] }) => {
  const list = tree.children.find((node) => node.type === "list");
  if (list && start !== undefined) list.start = start;
  if (list && loose) list.spread = true;
};

/** The box of a check list item, in a loose list inside its first paragraph. */
export const boxOf = (item?: Node): Node | undefined => {
  const first = item?.children?.find((each) => each.type === "element");
  return first?.tagName === "p" ? boxOf(first) : first?.tagName === "input" ? first : undefined;
};
