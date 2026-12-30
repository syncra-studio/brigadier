// Pictures that follow each other in a reply are one row, which each app draws as its grid; one alone keeps its look.
import { FILE_ADDRESS, type Node, pathOf, VIDEO_FILE } from "./markdown";

/** A reply's picture as its markdown names it. */
export type Named = { src: string; alt?: string };
type Image = Node & { properties: Named };
type Piece = { node: Node; /** The paragraph it is a part of. */ from?: Node; kind: "picture" | "blank" | "words" };

/** Where a row may be: the text itself, a list's item, a quote. A table's cell and a heading keep theirs. */
const HOLDS = /^(ul|ol|li|blockquote)$/;
const isImage = (node: Node): node is Image => {
  const src = node.tagName === "img" ? (node.properties as { src?: unknown }).src : undefined;
  // One on this computer, by its path: a web one is only a link.
  return typeof src === "string" && (FILE_ADDRESS.test(src) || /^(?![a-z][a-z\d+.-]*:|\/\/|#)./i.test(src)) && !VIDEO_FILE.test(pathOf(src));
};
/** The pictures a row (`figure`) holds. */
export const rowPictures = (row: Node | undefined): Named[] => (row?.children as Image[] | undefined)?.map(({ properties: { src, alt } }) => ({ src, alt })) ?? [];

/**
 * Two or more pictures with no words between them, on one line, on lines or in paragraphs of their own, become one
 * `figure`. `open`: the text's end is still being written, so a picture there waits till what follows says whether it
 * is one of a row, never drawn large first and small after.
 */
export const pictureRows = (open: boolean) => () => (tree: Node) => {
  const blank = (node: Node) => node.tagName === "br" || (node.type === "text" && (open ? /^\s*!?\s*$/ : /^\s*$/).test(node.value ?? ""));
  const piece = (node: Node, from?: Node): Piece => ({ node, from, kind: isImage(node) ? "picture" : blank(node) ? "blank" : "words" });
  // `last`: the box ends where the text does.
  const walk = (box: Node, last: boolean) => {
    const tail = box.children?.findLast((child) => !blank(child));
    const out: Piece[] = [];
    let first = 0;
    let run: Node[] = [];
    let cut = false;
    const close = (ended: boolean) => {
      if (run.length > 1) out.splice(first, Infinity, { node: { type: "element", tagName: "figure", properties: {}, children: run }, kind: "words" });
      else if (run.length && ended && last) out.splice(first);
      else return void (run = []);
      cut = true;
      run = [];
    };
    for (const child of box.children ?? []) {
      if (HOLDS.test(child.tagName ?? "")) walk(child, last && child === tail);
      for (const each of child.tagName === "p" ? (child.children ?? []).map((part) => piece(part, child)) : [piece(child)]) {
        if (each.kind === "words") close(false);
        if (each.kind === "picture" && run.push(each.node) === 1) first = out.length;
        out.push(each);
      }
    }
    close(true);
    if (!cut) return;
    // Each paragraph's parts that are left, together again, less the line breaks a row left at their edges.
    const kids: Node[] = [];
    for (let at = 0; at < out.length; ) {
      const { node, from } = out[at]!;
      let to = at + 1;
      if (from) while (to < out.length && out[to]!.from === from) to++;
      const parts = out.slice(at, to);
      at = to;
      if (!from) kids.push(node);
      else {
        const [start, end] = [parts.findIndex((part) => part.kind !== "blank"), parts.findLastIndex((part) => part.kind !== "blank")];
        if (start >= 0) kids.push({ ...from, children: parts.slice(start, end + 1).map((part) => part.node) });
      }
    }
    box.children = kids;
  };
  walk(tree, open);
};

/** Whether a block that ends in a picture and the next, which starts with one (or may yet: a lone `!`), are drawn as one, so their pictures meet. */
export const picturesMeet = (block: string, next: string) => /!\[[^\]\n]*\](\([^\n]*\)|\[[^\]\n]*\])\s*$/.test(block) && /^\s*!(\[|\s*$)/.test(next);
