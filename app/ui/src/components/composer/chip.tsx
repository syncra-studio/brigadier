import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  DecoratorNode,
  type LexicalNode,
  type NodeKey,
  type RangeSelection,
  type SerializedLexicalNode,
  type Spread,
  type TextNode,
} from "lexical";
import { createContext, type ReactNode, useContext } from "react";

import { designCommentAt } from "../../../../shared/chips";
import { cx } from "../cx";
import { Comment } from "../../icons";
import { ChipView } from "../../mockup/chip-view";
import { MentionedWorker } from "../../workers/live";
import { InlineAttachment } from "./attachments";
import type { Chip } from "./draft";
import { COMMAND_TONES, CommandKindIcon, fileTone, MentionKindIcon, NOTE_TONE, noteName } from "./kind-icons";
import type { SlashCommand } from "./menus";
import { ToolIcon } from "./tools";

/** What a chip opens: a mention's file, folder or chat, a command's source, an image or a pasted text. */
export type OpenKind = "file" | "folder" | "chat" | "worker" | "tab" | "note" | "plugin" | "command" | "tool" | "skill" | "mcp" | "prompt" | "image" | "paste";

/** What the chips in a field reach: the field's `onOpen`, and the `/` menu's commands by id for their icons. */
export const ChipContext = createContext<{ onOpen?: (kind: OpenKind, id: string, name?: string) => void; commands: ReadonlyMap<string, SlashCommand> }>({
  commands: new Map(),
});

/**
 * A chip as the text shows it, with its menu row's icon: a command's name in its kind's colour, a file's in its
 * glyph's where that has one, otherwise blue;
 * an image's thumbnail or a pasted text, with ✕ in the field. A click opens what it names. A sent message draws
 * the same chip [D2107].
 */
export function ComposerChip({ chip, onRemove }: { chip: Chip; onRemove?: () => void }) {
  const { onOpen, commands } = useContext(ChipContext);
  if (chip.kind === "image" || chip.kind === "paste") {
    return (
      <InlineAttachment
        id={chip.attachmentId}
        paste={chip.kind === "paste"}
        preview={chip.kind === "paste" ? chip.preview : undefined}
        onOpen={onOpen && (() => onOpen(chip.kind, chip.attachmentId, chip.kind === "paste" ? chip.preview : undefined))}
        onRemove={onRemove}
      />
    );
  }
  // A worker is the pill a worker has everywhere in the conversation [D3010].
  if (chip.kind === "mention" && chip.type === "worker") return <MentionedWorker id={chip.id} onOpen={onOpen} />;
  if (chip.kind === "element") return <ChipView chip={{ frame: chip.frame, name: chip.label, selector: chip.selector }} onRemove={onRemove} fly={!onRemove} />;
  // The user's own words: its place stands out, its words read on.
  if (chip.kind === "design")
    return (
      <span>
        <span className="text-link"><Comment aria-hidden className="mr-0.5 inline-block size-icon-sm align-icon" />{designCommentAt(chip)}</span> {chip.text}
      </span>
    );
  const open = onOpen && (() => onOpen(chip.type, chip.id));
  const command = chip.kind === "command";
  const content = command ? (
    <>
      {chip.type === "tool" ? <ToolIcon id={chip.id} className="mr-0.5 inline-block size-icon-sm align-icon" /> : <CommandKindIcon kind={chip.type} icon={commands.get(chip.id)?.icon} className="mr-0.5 inline-block size-icon-sm align-icon" />}
      {chip.label}
    </>
  ) : (
    <>
      <MentionKindIcon type={chip.type} id={chip.id} label={chip.label} className="mr-0.5 inline-block size-icon-sm align-icon" />
      {chip.type === "note" ? noteName(chip.label).name : chip.type === "chat" || chip.type === "tab" || chip.type === "plugin" ? chip.label : chip.label.slice(chip.label.lastIndexOf("/") + 1)}
    </>
  );
  const tone = command ? COMMAND_TONES[chip.type] : chip.type === "note" ? NOTE_TONE : (chip.type === "file" && fileTone(chip.label)) || "text-link";
  // A note's name holds one line whatever its length, as drafts and messages from before names were cut keep theirs whole.
  const line = chip.type === "note" ? "inline-block max-w-full truncate align-bottom" : "inline";
  // A button where it opens, so Tab reaches it and Enter or Space opens it (the field leaves those to buttons).
  return open ? (
    <button type="button" data-slot="composer-chip" onClick={open} className={cx(line, "cursor-pointer rounded-xs focus-visible:focus-ring", tone)}>
      {content}
    </button>
  ) : (
    <span data-slot="composer-chip" className={cx(line, tone)}>
      {content}
    </span>
  );
}

/** A chip in the field: ✕ takes it out of the text as Backspace would, its attachment kept for undo. */
function FieldChip({ chip, nodeKey }: { chip: Chip; nodeKey: NodeKey }) {
  const [editor] = useLexicalComposerContext();
  const remove = () => {
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if ($isChipNode(node) && chip.kind === "element") $dropChip(node);
      else node?.remove();
    });
    editor.focus();
  };
  return <ComposerChip chip={chip} onRemove={editor.isEditable() ? remove : undefined} />;
}

type SerializedChipNode = Spread<{ chip: Chip }, SerializedLexicalNode>;

/** A chip inside the field's text: one unit the caret steps over and Backspace takes whole. */
export class ChipNode extends DecoratorNode<ReactNode> {
  __chip: Chip;

  static getType(): string {
    return "chip";
  }
  static clone(node: ChipNode): ChipNode {
    return new ChipNode(node.__chip, node.__key);
  }
  static importJSON(json: SerializedChipNode): ChipNode {
    return new ChipNode(json.chip);
  }
  constructor(chip: Chip, key?: NodeKey) {
    super(key);
    this.__chip = chip;
  }
  exportJSON(): SerializedChipNode {
    return { ...super.exportJSON(), chip: this.__chip };
  }
  createDOM(): HTMLElement {
    return document.createElement("span");
  }
  updateDOM(): false {
    return false;
  }
  isInline(): true {
    return true;
  }
  // The caret steps over it and Backspace takes it at once, rather than selecting it first.
  isKeyboardSelectable(): false {
    return false;
  }
  getTextContent(): string {
    const chip = this.__chip;
    return chip.kind === "mention" ? `@${chip.label}` : "label" in chip ? chip.label : "";
  }
  decorate(): ReactNode {
    return <FieldChip chip={this.__chip} nodeKey={this.__key} />;
  }
}

export const $isChipNode = (node: LexicalNode | null | undefined): node is ChipNode => node instanceof ChipNode;

/** `node` in the text, then a space after it unless one follows, the caret after that. */
export function $putWithSpace(node: LexicalNode, replacing: TextNode | null): void {
  if (replacing) replacing.replace(node);
  const next = node.getNextSibling();
  if ($isTextNode(next) && /^\s/.test(next.getTextContent())) {
    next.select(1, 1);
    return;
  }
  const space = $createTextNode(" ");
  node.insertAfter(space);
  space.select(1, 1);
}

/** `chip` where `caret` was (the end when it's gone or never was), spaced off what's around it, the caret after it. */
export function $insertChip(chip: Chip, caret: RangeSelection | null): ChipNode {
  $toCaret(caret);
  const node = new ChipNode(chip);
  $getSelection()!.insertNodes([node]);
  const before = node.getPreviousSibling();
  if (before && !($isTextNode(before) && /\s$/.test(before.getTextContent()))) node.insertBefore($createTextNode(" "));
  $putWithSpace(node, null);
  return node;
}

/** Takes a chip out with the space put in after it, the caret where it was. */
export function $dropChip(node: ChipNode): void {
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

/** A board pick in the field: `add` always inserts, `replace` swaps the chip just picked (or puts one at the caret), `drop` removes that one. */
export function $pickChip(chip: Chip | null, how: "replace" | "add" | "drop", pending: NodeKey | null, caret: RangeSelection | null): NodeKey | null {
  const was = pending ? $getNodeByKey(pending) : null;
  if (how === "drop" || !chip) {
    if ($isChipNode(was)) $dropChip(was);
    return null;
  }
  if (how === "replace" && $isChipNode(was)) {
    const node = new ChipNode(chip);
    was.replace(node);
    $putWithSpace(node, null);
    return node.getKey();
  }
  return $insertChip(chip, caret).getKey();
}

/** Backspace right after an element chip's trailing space takes the chip whole. */
export function $backspaceElementChip(): boolean {
  const at = $getSelection();
  if (!$isRangeSelection(at) || !at.isCollapsed() || at.anchor.offset !== 1) return false;
  const text = at.anchor.getNode();
  const chip = text.getPreviousSibling();
  if (!$isTextNode(text) || !text.getTextContent().startsWith(" ") || !$isChipNode(chip) || chip.__chip.kind !== "element") return false;
  $dropChip(chip);
  return true;
}

function $toCaret(caret: RangeSelection | null): void {
  // A caret on the root itself (an emptied field) would put the chip outside its paragraph.
  const inText = (key: NodeKey) => key !== "root" && !!$getNodeByKey(key);
  if (caret && inText(caret.anchor.key) && inText(caret.focus.key)) $setSelection(caret.clone());
  else $getRoot().selectEnd();
}

/** Words where `caret` was (the end when it's gone), in place of what's picked, spaced off what's before [D152]. */
export function $insertWords(text: string, caret: RangeSelection | null): void {
  $toCaret(caret);
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return;
  const { anchor } = selection;
  const node = anchor.getNode();
  const before = anchor.type === "text" ? node.getTextContent().slice(0, anchor.offset) : $isElementNode(node) ? (node.getChildAtIndex(anchor.offset - 1)?.getTextContent() ?? "") : "";
  selection.insertText((before && !/\s$/.test(before) ? " " : "") + text);
}
