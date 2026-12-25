import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { mergeRegister } from "@lexical/utils";
import {
  $createTextNode, $getRoot, $getSelection, $isLineBreakNode, $isRangeSelection, $isTextNode, type EditorConfig, HISTORIC_TAG,
  HISTORY_MERGE_TAG, type LexicalEditor, type PointType, RootNode, type SerializedTextNode, TextNode,
} from "lexical";
import { useEffect } from "react";

import { fenceWalk } from "../../../../shared/markdown";
import { $lines } from "./command-chips";

/** Inline code in the composer, in the box a sent message gives it. Its backticks stay in its text, only painted away. */
export class CodeNode extends TextNode {
  static getType() {
    return "code-box";
  }
  static clone(node: CodeNode) {
    return new CodeNode(node.__text, node.__key);
  }
  static importJSON(json: SerializedTextNode) {
    return new CodeNode(json.text).updateFromJSON(json);
  }
  createDOM(config: EditorConfig) {
    const dom = super.createDOM(config);
    dom.classList.add("composer-code", "rounded-sm", "py-px", "font-mono", "text-code-inline");
    return dom;
  }
  canInsertTextBefore() {
    return false;
  }
  canInsertTextAfter() {
    return false;
  }
  isTextEntity() {
    return true;
  }
}

type Span = [start: number, end: number];

/** Where a line's single-backtick code is. A longer run of backticks is matched too, so the ones inside it aren't. */
const codeIn = (text: string): Span[] =>
  [...text.matchAll(/(?<![`\\])(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g)].filter((hit) => hit[1] === "`").map((hit) => [hit.index, hit.index + hit[0].length]);

/** Draws a run of text again with its code in boxes, the caret or selection where it was. */
function $redraw(run: TextNode[], text: string, spans: Span[]) {
  const selection = $getSelection();
  const placed: [PointType, number][] = [];
  let at = 0;
  for (const node of run) {
    if ($isRangeSelection(selection)) for (const point of [selection.anchor, selection.focus]) if (point.key === node.getKey()) placed.push([point, at + point.offset]);
    at += node.getTextContentSize();
  }
  const pieces: TextNode[] = [];
  at = 0;
  for (const [start, end] of spans) {
    if (start > at) pieces.push($createTextNode(text.slice(at, start)));
    pieces.push(new CodeNode(text.slice(start, end)));
    at = end;
  }
  if (at < text.length) pieces.push($createTextNode(text.slice(at)));
  for (const piece of pieces) run[0]!.insertBefore(piece);
  for (const node of run) node.remove();
  for (const [point, offset] of placed) {
    let left = offset;
    const piece = pieces.find((each) => left <= each.getTextContentSize() || ((left -= each.getTextContentSize()), false));
    if (piece) point.set(piece.getKey(), left, "text");
  }
}

/** Keeps every line's boxes on its code: the root's transform runs last in each update that changed anything. A `plain` field has none, and one pasted in is text again. */
const registerCodeBoxes = (editor: LexicalEditor, plain: boolean) =>
  editor.registerNodeTransform(RootNode, () => {
    // An accent or a word still being composed would be cut off; its end runs this again.
    if (editor.isComposing()) return;
    const codeAt = fenceWalk();
    for (const block of $lines($getRoot())) {
      // Pasted lines share a block, with line breaks between them. A chip or a line break ends a run.
      const lines = [""];
      const runs: { line: number; nodes: TextNode[] }[] = [{ line: 0, nodes: [] }];
      for (const node of block.getChildren()) {
        if ($isTextNode(node)) {
          lines[lines.length - 1] += node.getTextContent();
          runs.at(-1)!.nodes.push(node);
          continue;
        }
        if ($isLineBreakNode(node)) lines.push("");
        else lines[lines.length - 1] += "@";
        runs.push({ line: lines.length - 1, nodes: [] });
      }
      const fenced = lines.map((line) => codeAt(line) !== null);
      for (const { line, nodes } of runs) {
        const text = nodes.map((node) => node.getTextContent()).join("");
        const spans = plain || fenced[line] ? [] : codeIn(text);
        const drawn: Span[] = [];
        let at = 0;
        for (const node of nodes) {
          const end = at + node.getTextContentSize();
          if (node instanceof CodeNode) drawn.push([at, end]);
          at = end;
        }
        if (String(drawn) !== String(spans)) $redraw(nodes, text, spans);
      }
    }
  });

export function CodeBoxes({ plain }: { plain: boolean }) {
  const [editor] = useLexicalComposerContext();
  useEffect(
    () =>
      mergeRegister(
        registerCodeBoxes(editor, plain),
        // Undo and redo put back a state as it was drawn, which may be from the other mode, and run no transform on the root.
        editor.registerUpdateListener(({ tags }) => {
          if (tags.has(HISTORIC_TAG)) editor.update(() => $getRoot().markDirty(), { tag: HISTORY_MERGE_TAG });
        }),
      ),
    [editor, plain],
  );
  return null;
}
