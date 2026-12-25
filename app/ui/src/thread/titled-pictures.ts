// Pictures of a reply that each stand under a title of their own are drawn side by side, whole, never as one long column.
import type { Node } from "../../../shared/markdown";

type Block = { n: number; type: string; raw: string; titled?: boolean };

/** A line that is one picture on this computer. */
const PICTURE = /^\s*!\[[^\]\n]*\]\((?!https?:|data:|\/\/)[^\n]+\)\s*$/i;
/** A title: bold, a lead-in, or a few words; with the line or two said under it, still short. Longer words are the reply's own, read down the page. */
const isTitle = (words: string) => {
  const first = words.trim().split("\n")[0]!;
  return !words.includes("![") && words.length <= 240 && (/^(\*\*|__)/.test(first) || /:\W*$/.test(first) || first.length <= 60);
};

/** How many pictures a paragraph holds, each under its title, the first's maybe `above` it; 0 when that isn't all it holds. Words after the last, a next title still being written, may follow. */
function pictures(raw: string, above: boolean): number {
  let count = 0;
  let title = "";
  for (const line of raw.trim().split("\n")) {
    if (!PICTURE.test(line)) title += `${line}\n`;
    else if (title ? isTitle(title) : above && !count) [count, title] = [count + 1, ""];
    else return 0;
  }
  return count;
}

/** The blocks, with two or more pictures that follow each other, each under its title, as one `titled` block at the first title's place. */
export function titledBlocks(blocks: Block[]): Block[] {
  const out: Block[] = [];
  let run: { from: number; to: number; count: number } | null = null;
  // Where a title that has no picture yet starts.
  let title = -1;
  const close = () => {
    if (run && run.count > 1) {
      const parts = out.splice(run.from, run.to - run.from);
      out.splice(run.from, 0, { ...parts[0]!, raw: parts.map((part) => part.raw).join(""), titled: true });
    }
    run = null;
    title = -1;
  };
  for (const block of blocks) {
    if (block.type === "space") {
      out.push(block);
      continue;
    }
    const count = block.type === "paragraph" ? pictures(block.raw, title >= 0) : 0;
    if (count) {
      run ??= { from: title < 0 ? out.length : title, to: 0, count: 0 };
      out.push(block);
      run.to = out.length;
      run.count += count;
      title = -1;
      // Words after its last picture end the run: they stay under it.
      if (!PICTURE.test(block.raw.trim().split("\n").at(-1)!)) close();
      continue;
    }
    const heading = block.type === "heading";
    const above = out.findLast((each) => each.type !== "space");
    // Its words under a heading are that title's; any other title before this one had no picture.
    const under = title >= 0 && !heading && above?.type === "heading";
    const names = heading ? !block.raw.includes("![") : block.type === "paragraph" && isTitle(block.raw.trim());
    if (title >= 0 && !under) close();
    if (!names) close();
    else if (!under) title = out.length;
    out.push(block);
  }
  close();
  return out;
}

/** A `titled` block's pictures as one grid, each with its title over it; what follows the last stays under it. */
export const titledPictures = () => (tree: Node) => {
  const box = (children: Node[], className?: string): Node => ({ type: "element", tagName: "div", properties: className ? { className } : {}, children });
  const blank = (node: Node) => node.tagName === "br" || (node.type === "text" && !node.value?.trim());
  const cells: Node[] = [];
  let title: Node[] = [];
  for (const child of tree.children ?? []) {
    if (child.tagName !== "p") {
      if (!blank(child)) title.push(child);
      continue;
    }
    let words: Node[] = [];
    const said = () => {
      const [start, end] = [words.findIndex((part) => !blank(part)), words.findLastIndex((part) => !blank(part))];
      if (start >= 0) title.push({ ...child, children: words.slice(start, end + 1) });
      words = [];
    };
    for (const part of child.children ?? []) {
      if (part.tagName !== "img") {
        words.push(part);
        continue;
      }
      said();
      cells.push(box([box(title), box([{ ...child, children: [part] }])]));
      title = [];
    }
    said();
  }
  tree.children = [...(cells.length ? [box(cells, "titled-pictures")] : []), ...title];
};
