// The minichat's input: words and element chips in one flow, as the app's composer field holds its mentions
// (Lexical, a chip one unit the caret steps over and Backspace takes whole).
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { mergeRegister } from "@lexical/utils";
import {
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  COMMAND_PRIORITY_HIGH,
  DecoratorNode,
  KEY_BACKSPACE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  type LexicalNode,
  type NodeKey,
  type RangeSelection,
  type SerializedLexicalNode,
  type Spread,
} from "lexical";
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef } from "react";

import type { BoardPart as Part } from "../../../shared/mockup";
import { cx } from "../components/cx";
import { Cursor, X } from "../icons";
import { onPick, pickEl, setView, useBoard, useSession, viewOf, type Chip } from "./board";
import { flyTo } from "./engine";
import { worldRect } from "./motion";

/** A picked element's chip, as the minichat has always drawn it. Hover lights its element; in a sent message a click flies there. */
export function ChipView({ chip, onRemove, fly }: { chip: Chip; onRemove?: () => void; fly?: boolean }) {
  const session = useSession();
  const frame = useBoard((board) => board?.frames.find((each) => each.id === chip.frame)?.name ?? "");
  return (
    <span
      data-slot="el-chip"
      className={cx("inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-badge bg-fill px-1.5 align-middle text-xs text-foreground", fly && "cursor-pointer")}
      title={chip.selector ? `${frame} · ${chip.name}` : frame}
      onMouseEnter={() => setView(session, { hover: chip })}
      onMouseLeave={() => setView(session, { hover: null })}
      onClick={
        fly
          ? () => {
              if (viewOf(session).play) return;
              setView(session, { hover: null });
              const rect = worldRect(session, chip);
              if (rect) flyTo(rect);
            }
          : undefined
      }
    >
      <Cursor className="size-3 shrink-0 text-ring" />
      <span className="truncate">{chip.selector ? chip.name : frame || chip.name}</span>
      {onRemove && (
        <button aria-label="Remove" className="text-faint-foreground hover:text-foreground" onClick={onRemove}>
          <X className="size-2.5" />
        </button>
      )}
    </span>
  );
}

/** A chip in the field: its ✕ takes it out as Backspace would. */
function FieldChip({ chip, nodeKey }: { chip: Chip; nodeKey: NodeKey }) {
  const [editor] = useLexicalComposerContext();
  const session = useSession();
  return (
    <ChipView
      chip={chip}
      onRemove={() => {
        setView(session, { hover: null });
        editor.update(() => {
          const node = $getNodeByKey(nodeKey);
          if ($isElNode(node)) $drop(node);
        });
        editor.focus();
      }}
    />
  );
}

type SerializedElNode = Spread<{ chip: Chip }, SerializedLexicalNode>;

/** A chip in the text: one unit the caret steps over and Backspace takes whole. */
class ElNode extends DecoratorNode<ReactNode> {
  __chip: Chip;
  static getType() {
    return "el-chip";
  }
  static clone(node: ElNode) {
    return new ElNode(node.__chip, node.__key);
  }
  static importJSON(json: SerializedElNode) {
    return new ElNode(json.chip);
  }
  constructor(chip: Chip, key?: NodeKey) {
    super(key);
    this.__chip = chip;
  }
  exportJSON(): SerializedElNode {
    return { ...super.exportJSON(), chip: this.__chip };
  }
  createDOM() {
    return document.createElement("span");
  }
  updateDOM(): false {
    return false;
  }
  isInline(): true {
    return true;
  }
  isKeyboardSelectable(): false {
    return false;
  }
  // Copied as plain text, a chip reads as its element's name.
  getTextContent() {
    return this.__chip.name;
  }
  decorate() {
    return <FieldChip chip={this.__chip} nodeKey={this.__key} />;
  }
}
const $isElNode = (node: LexicalNode | null | undefined): node is ElNode => node instanceof ElNode;

/** What's typed, chips in place. */
function $read(): Part[] {
  const parts: Part[] = [];
  const add = (text: string) => (typeof parts.at(-1) === "string" ? (parts[parts.length - 1] += text) : text && parts.push(text));
  $getRoot().getChildren().forEach((block, i) => {
    if (i) add("\n");
    if (!$isElementNode(block)) return;
    for (const node of block.getChildren()) {
      if ($isElNode(node)) parts.push(node.__chip);
      else add($isLineBreakNode(node) ? "\n" : node.getTextContent());
    }
  });
  if (typeof parts[0] === "string") parts[0] = parts[0].trimStart();
  if (typeof parts.at(-1) === "string") parts[parts.length - 1] = (parts.at(-1) as string).trimEnd();
  return parts.filter((p) => p !== "");
}

/** The caret after `node` and the space that follows it (one is put in unless there's one already). */
function $after(node: LexicalNode) {
  const next = node.getNextSibling();
  if ($isTextNode(next) && /^\s/.test(next.getTextContent())) return void next.select(1, 1);
  const space = $createTextNode(" ");
  node.insertAfter(space);
  space.select(1, 1);
}

/** `chip` where the caret was (the end when it's gone), spaced off the words before it. */
function $insert(chip: Chip, caret: RangeSelection | null): ElNode {
  // A caret on the root itself (an emptied field) would put the chip on a line of its own.
  const inText = (key: NodeKey) => key !== "root" && !!$getNodeByKey(key);
  if (caret && inText(caret.anchor.key) && inText(caret.focus.key)) $setSelection(caret.clone());
  else $getRoot().selectEnd();
  const node = new ElNode(chip);
  $getSelection()!.insertNodes([node]);
  const before = node.getPreviousSibling();
  if ($isTextNode(before) && !/\s$/.test(before.getTextContent())) node.insertBefore($createTextNode(" "));
  $after(node);
  return node;
}

/** Takes a chip out with the space put in after it, the caret where it was. */
function $drop(node: ElNode) {
  const prev = node.getPreviousSibling();
  const next = node.getNextSibling();
  if ($isTextNode(next) && next.getTextContent().startsWith(" ") && (!prev || ($isTextNode(prev) && /\s$/.test(prev.getTextContent())))) {
    if (next.getTextContent() === " ") next.remove();
    else next.spliceText(0, 1, "");
  }
  if ($isTextNode(prev)) prev.select(prev.getTextContentSize(), prev.getTextContentSize());
  else node.selectPrevious();
  node.remove();
}

export type FieldHandle = { parts(): Part[]; clear(): void; focus(): void };

/**
 * Picks land here. A chip nothing was typed after is pending: it follows the selection, a plain pick swaps it and
 * Escape or a click on empty canvas takes it out. A key or a click in the field keeps it for good.
 */
function Picks({ ref, onChange, onSubmit }: { ref: Ref<FieldHandle>; onChange: (parts: Part[]) => void; onSubmit: () => void }) {
  const [editor] = useLexicalComposerContext();
  const session = useSession();
  const pending = useRef<NodeKey | null>(null);
  const caret = useRef<RangeSelection | null>(null);
  const focus = () => setTimeout(() => editor.focus(), 0);

  useImperativeHandle(ref, () => ({
    parts: () => editor.read($read),
    clear: () => {
      pending.current = null;
      caret.current = null;
      editor.update(() => void $getRoot().clear().append($createParagraphNode()));
    },
    focus: () => editor.focus(),
  }));

  useEffect(
    () =>
      onPick(session, (chip, how) => {
        editor.update(() => {
          const was = pending.current ? $getNodeByKey(pending.current) : null;
          if (how === "drop" || !chip) {
            if ($isElNode(was)) $drop(was);
            pending.current = null;
            return;
          }
          if (how === "replace" && $isElNode(was)) {
            const node = new ElNode(chip);
            was.replace(node);
            $after(node);
            pending.current = node.getKey();
            return;
          }
          pending.current = $insert(chip, caret.current).getKey();
        });
        if (how !== "drop") focus();
      }),
    [editor, session],
  );

  useEffect(
    () =>
      mergeRegister(
        editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves }) => {
          editorState.read(() => {
            const selection = $getSelection();
            if ($isRangeSelection(selection)) caret.current = selection.clone();
          });
          if (dirtyElements.size || dirtyLeaves.size) onChange(editorState.read($read));
        }),
        editor.registerCommand(
          KEY_ENTER_COMMAND,
          (event) => {
            if (!event || event.shiftKey || event.isComposing) return false;
            event.preventDefault();
            onSubmit();
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
        // Backspace right after a chip takes the chip, not only the space put in after it.
        editor.registerCommand(
          KEY_BACKSPACE_COMMAND,
          (event) => {
            const at = $getSelection();
            if (!$isRangeSelection(at) || !at.isCollapsed() || at.anchor.offset !== 1) return false;
            const text = at.anchor.getNode();
            const chip = text.getPreviousSibling();
            if (!$isTextNode(text) || !text.getTextContent().startsWith(" ") || !$isElNode(chip)) return false;
            event.preventDefault();
            $drop(chip);
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
        editor.registerCommand(
          KEY_ESCAPE_COMMAND,
          () => {
            pickEl(session, null, "drop");
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
        // Typing or moving the caret keeps the chip: the next pick is a new one.
        editor.registerCommand(
          KEY_DOWN_COMMAND,
          (event) => {
            if (!["Escape", "Shift", "Meta", "Alt", "Control"].includes(event.key)) pending.current = null;
            return false;
          },
          COMMAND_PRIORITY_HIGH,
        ),
        editor.registerRootListener((root, old) => {
          const keep = () => (pending.current = null);
          old?.removeEventListener("mousedown", keep);
          root?.addEventListener("mousedown", keep);
        }),
      ),
    [editor, session],
  );
  return null;
}

export function Field({ ref, placeholder, onChange, onSubmit }: { ref: Ref<FieldHandle>; placeholder: string; onChange: (parts: Part[]) => void; onSubmit: () => void }) {
  return (
    <LexicalComposer initialConfig={{ namespace: "minichat", nodes: [ElNode], theme: { paragraph: "m-0" }, onError: (error) => console.error("[minichat]", error) }}>
      <div className="relative max-h-24 min-w-0 flex-1 cursor-text overflow-y-auto text-sm">
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              aria-label="Ask the designers"
              aria-placeholder={placeholder}
              placeholder={<div className="pointer-events-none absolute inset-0 truncate py-1.5 text-faint-foreground select-none">{placeholder}</div>}
              className="caret-primary py-1.5 break-words whitespace-pre-wrap outline-none"
            />
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
      </div>
      <HistoryPlugin />
      <Picks ref={ref} onChange={onChange} onSubmit={onSubmit} />
    </LexicalComposer>
  );
}
