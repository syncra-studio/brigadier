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
import { Comment, Cursor, Quote } from "../../icons";
import { MentionedWorker } from "../../workers/live";
import { AttachmentsContext, ChipNumbers, heldUrl, InlineAttachment, TileRemove } from "./attachments";
import { type Chip, chipText } from "./draft";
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
 * an image's thumbnail, a pasted text or a quote, with ✕ in the field. A click opens what it names. A sent message draws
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
  // The user's own words: its place stands out, its words read on.
  if (chip.kind === "design")
    return (
      <span>
        <span className="text-link"><Comment aria-hidden className="mr-0.5 inline-block size-icon-sm align-icon" />{designCommentAt(chip)}</span> {chip.text}
      </span>
    );
  if (chip.kind === "pick") return <PickedChip chip={chip} onOpen={onOpen} onRemove={onRemove} />;
  // Part of a mockup, from before they were commented on in place: its words.
  if (chip.kind === "element") return <span data-slot="composer-chip" className="text-link">{chip.label}</span>;
  if (chip.kind === "quote")
    return (
      <span data-slot="composer-chip" title={chip.text} className="inline-flex max-w-full items-center gap-0.5 align-bottom text-link">
        <Quote aria-hidden className="size-icon-sm shrink-0" />
        <span className="truncate">{chip.label.slice(1, -1)}</span>
        {onRemove && <TileRemove small label="Remove quote" onClick={onRemove} />}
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
      {/* In the field, before it goes: sending it hands the tab over [D775]. */}
      {chip.type === "tab" && onRemove && <span className="text-muted-foreground"> · Brigadier gets this tab</span>}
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

/** A part of a web page the user picked: its crop, its number and name, then their words on it, which read on. */
function PickedChip({ chip, onOpen, onRemove }: { chip: Extract<Chip, { kind: "pick" }>; onOpen?: (kind: OpenKind, id: string) => void; onRemove?: () => void }) {
  const crop = "attachmentId" in chip ? chip.attachmentId : undefined;
  const url = useContext(AttachmentsContext).get(crop ?? "")?.url;
  const n = useContext(ChipNumbers).get(chip.id);
  const face = (
    <span className="inline-flex min-w-0 items-center gap-1 pe-0.5">
      {url ? <img src={heldUrl(url)} alt="" draggable={false} className="size-icon-md shrink-0 rounded-xs object-cover" /> : <Cursor aria-hidden className="size-icon-sm shrink-0" />}
      <span className="truncate">{`Pick${n ? ` ${n}` : ""} · ${chip.name}`}</span>
    </span>
  );
  return (
    <span>
      <span data-slot="inline-pick" title={chip.name} className="inline-flex max-w-full items-center gap-0.5 rounded-control border border-border bg-muted p-0.5 align-top text-label text-foreground">
        {crop && onOpen ? (
          <button type="button" onClick={() => onOpen("image", crop)} className="inline-flex min-w-0 cursor-pointer items-center rounded-sm focus-visible:focus-ring">
            {face}
          </button>
        ) : (
          face
        )}
        {onRemove && <TileRemove small label={`Remove pick of ${chip.name}`} onClick={onRemove} />}
      </span>
      {chip.note && ` ${chip.note}`}
    </span>
  );
}

/** A chip in the field: ✕ takes it out of the text as Backspace would, its attachment kept for undo. */
function FieldChip({ chip, nodeKey }: { chip: Chip; nodeKey: NodeKey }) {
  const [editor] = useLexicalComposerContext();
  const remove = () => {
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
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
    return chip.kind === "mention" ? `@${chip.label}` : chipText(chip);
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
  const picked = $getSelection();
  // A quote never takes the place of what's selected in the field: it goes after it.
  if (chip.kind === "quote" && $isRangeSelection(picked) && !picked.isCollapsed()) {
    const { key, offset, type } = picked.isBackward() ? picked.anchor : picked.focus;
    picked.anchor.set(key, offset, type);
    picked.focus.set(key, offset, type);
  }
  const node = new ChipNode(chip);
  $getSelection()!.insertNodes([node]);
  const before = node.getPreviousSibling();
  if (before && !($isTextNode(before) && /\s$/.test(before.getTextContent()))) node.insertBefore($createTextNode(" "));
  $putWithSpace(node, null);
  return node;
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
