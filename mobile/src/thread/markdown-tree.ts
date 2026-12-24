// What a reply's markdown needs of its tree and source before Markdown.tsx draws it, and what its parts share.
import { Children, createContext, isValidElement, type ReactElement, type ReactNode } from "react";
import type { TextStyle } from "react-native";
import { fenceWalk, type Node } from "../../../app/shared/markdown";
import { picturesMeet } from "../../../app/shared/picture-rows";
import type { Named } from "../compose/parts";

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

/** The box of a check list item, in a loose list inside its first paragraph. */
export const boxOf = (item?: Node): Node | undefined => {
  const first = item?.children?.find((each) => each.type === "element");
  return first?.tagName === "p" ? boxOf(first) : first?.tagName === "input" ? first : undefined;
};
