import { $isCodeNode } from "@lexical/code-core";
import { $isLinkNode, TOGGLE_LINK_COMMAND } from "@lexical/link";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { LexicalTypeaheadMenuPlugin, MenuOption, type MenuRenderFn, useBasicTypeaheadTriggerMatch } from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { $findMatchingParent, mergeRegister } from "@lexical/utils";
import {
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  BLUR_COMMAND,
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
  SELECTION_CHANGE_COMMAND,
  type TextFormatType,
} from "lexical";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { ArrowUpRight, ChevronDown, Link } from "../icons";
import { DragDots } from "../icons/note";
import { Chat, Code } from "../icons/thread";
import { pressOf } from "../shortcuts";
import { $currentBlock, applyBlock, type Block, BLOCKS, blockMatches, type BlockKind, TURN_INTO } from "./blocks";

const MAC = /Mac/.test(navigator.platform);

/** A row of the Insert list: its icon, its name and its Markdown, right-aligned. */
export function BlockRow({ block }: { block: Block }) {
  return <MenuRow icon={block.icon} title={block.label} hint={block.markdown} mono />;
}

class BlockOption extends MenuOption {
  constructor(readonly block: Block) {
    super(block.kind);
  }
}

const renderSlashMenu: MenuRenderFn<BlockOption> = (anchor, { options, selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) =>
  anchor.current && options.length
    ? createPortal(
        <div role="listbox" aria-label="Insert options" data-slot="note-insert-menu" className="note-menu note-slash-menu">
          <div className="note-menu-label">Basic</div>
          {options.map((option, index) => (
            <div
              key={option.key}
              ref={(element) => option.setRefElement(element)}
              role="option"
              aria-selected={index === selectedIndex}
              tabIndex={-1}
              className="note-menu-item"
              onMouseEnter={() => setHighlightedIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectOptionAndCleanUp(option)}
              onKeyDown={(event) => event.key === "Enter" && selectOptionAndCleanUp(option)}
            >
              <BlockRow block={option.block} />
            </div>
          ))}
        </div>,
        anchor.current,
      )
    : null;

/** `/` at a line's start (or after a space) opens the Insert list; typing narrows it. */
export function SlashMenu() {
  const [editor] = useLexicalComposerContext();
  const [query, setQuery] = useState<string | null>(null);
  const trigger = useBasicTypeaheadTriggerMatch("/", { minLength: 0 });
  const options = useMemo(() => BLOCKS.filter((block) => block.kind !== "paragraph" && blockMatches(block, query ?? "")).map((block) => new BlockOption(block)), [query]);
  const select = useCallback(
    (option: BlockOption, typed: { remove: () => void } | null, close: () => void) => {
      editor.update(() => typed?.remove());
      applyBlock(editor, option.block.kind);
      close();
    },
    [editor],
  );
  return <LexicalTypeaheadMenuPlugin<BlockOption> onQueryChange={setQuery} onSelectOption={select} triggerFn={trigger} options={options} menuRenderFn={renderSlashMenu} />;
}

type Toolbar = { top: number; left: number; formats: Set<TextFormatType>; link: boolean; block: BlockKind | null; text: string };

const FORMATS: { format: TextFormatType; label: string; shortcut: string; glyph: ReactNode }[] = [
  { format: "bold", label: "Bold", shortcut: pressOf("CmdOrCtrl+B"), glyph: <span className="note-glyph font-semibold">B</span> },
  { format: "italic", label: "Italic", shortcut: pressOf("CmdOrCtrl+I"), glyph: <span className="note-glyph font-serif italic">I</span> },
  { format: "underline", label: "Underline", shortcut: pressOf("CmdOrCtrl+U"), glyph: <span className="note-glyph underline">U</span> },
  { format: "strikethrough", label: "Strikethrough", shortcut: pressOf("CmdOrCtrl+Shift+X"), glyph: <span className="note-glyph line-through">S</span> },
  { format: "code", label: "Code", shortcut: pressOf("CmdOrCtrl+E"), glyph: <Code /> },
];

/** A link typed without a scheme opens as a web address. */
export function linkTarget(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (/^(?:https?:|mailto:)/i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  return `https://${text}`;
}

/** Where a selection goes from the toolbar: the note's own chat, or the session's [D913 D921]. */
export type SendTo = "note" | "chat";

/** The selection as a Markdown quote, for a composer. */
export const quoted = (text: string) => text.trim().split("\n").map((line) => `> ${line}`).join("\n");

function sameToolbar(a: Toolbar | null, b: Toolbar): boolean {
  if (!a || a.top !== b.top || a.left !== b.left || a.link !== b.link || a.block !== b.block || a.text !== b.text || a.formats.size !== b.formats.size) {
    return false;
  }
  for (const format of b.formats) {
    if (!a.formats.has(format)) return false;
  }
  return true;
}

/** Above a selection of text: B I U S, code, link, the block's kind, and with `onSend` Ask in chat and Send to chat. */
export function SelectionToolbar({ onSend }: { onSend?: (text: string, to: SendTo) => void }) {
  const [editor] = useLexicalComposerContext();
  const [bar, setBar] = useState<Toolbar | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const element = useRef<HTMLDivElement | null>(null);
  const refresh = useCallback(() => {
    const native = window.getSelection();
    const root = editor.getRootElement();
    const found = editor.read(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || selection.isCollapsed() || !selection.getTextContent().trim()) return null;
      if ($findMatchingParent(selection.anchor.getNode(), $isCodeNode)) return null;
      const formats = new Set(FORMATS.map((entry) => entry.format).filter((format) => selection.hasFormat(format)));
      const link = selection.getNodes().some((node) => $isLinkNode(node) || $isLinkNode(node.getParent()));
      return { formats, link, block: $currentBlock(), text: selection.getTextContent() };
    });
    if (!found || !native || native.rangeCount === 0 || !root || !root.contains(native.anchorNode)) {
      // Focus moving into the toolbar itself keeps it.
      if (!element.current?.contains(document.activeElement)) {
        setBar((was) => (was === null ? was : null));
        setLinking(null);
      }
      return;
    }
    const rect = native.getRangeAt(0).getBoundingClientRect();
    // Kept whole on screen: its centre stays half its width from either edge.
    const half = (element.current?.offsetWidth ?? 0) / 2 + 8;
    const next: Toolbar = { top: Math.round(rect.top), left: Math.round(Math.min(Math.max(rect.left + rect.width / 2, half), window.innerWidth - half)), ...found };
    setBar((was) => (sameToolbar(was, next) ? was : next));
  }, [editor]);
  useEffect(
    () =>
      mergeRegister(
        editor.registerUpdateListener(() => refresh()),
        editor.registerCommand(SELECTION_CHANGE_COMMAND, () => (refresh(), false), COMMAND_PRIORITY_LOW),
        editor.registerCommand(BLUR_COMMAND, () => (setTimeout(refresh, 0), false), COMMAND_PRIORITY_LOW),
        editor.registerCommand(
          KEY_DOWN_COMMAND,
          (event) => {
            const command = MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
            if (!command || event.altKey) return false;
            const format: TextFormatType | null = event.shiftKey && event.code === "KeyX" ? "strikethrough" : !event.shiftKey && event.code === "KeyE" ? "code" : null;
            if (!format) return false;
            event.preventDefault();
            editor.dispatchCommand(FORMAT_TEXT_COMMAND, format);
            return true;
          },
          COMMAND_PRIORITY_LOW,
        ),
      ),
    [editor, refresh],
  );
  const hasBar = bar !== null;
  useEffect(() => {
    if (!hasBar) return;
    let raf = 0;
    const moved = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        refresh();
      });
    };
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
    };
  }, [hasBar, refresh]);
  if (!bar) return null;
  const finishLink = () => {
    const url = linkTarget(linking ?? "");
    setLinking(null);
    if (url) editor.dispatchCommand(TOGGLE_LINK_COMMAND, url);
    editor.focus();
  };
  const current = TURN_INTO.find((block) => block.kind === bar.block) ?? TURN_INTO[0]!;
  return createPortal(
    <div
      ref={element}
      role="toolbar"
      tabIndex={-1}
      aria-label="Format text"
      data-slot="note-selection-toolbar"
      data-top={bar.top}
      data-left={bar.left}
      className="note-selection-toolbar note-at"
      onMouseDown={(event) => event.target instanceof HTMLInputElement || event.preventDefault()}
    >
      {linking !== null ? (
        <input
          // The link field takes the keyboard as soon as Link is pressed.
          autoFocus
          aria-label="Link address"
          placeholder="Paste or type a link"
          className="note-link-field"
          value={linking}
          onChange={(event) => setLinking(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              finishLink();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setLinking(null);
              editor.focus();
            }
          }}
          onBlur={() => setLinking(null)}
        />
      ) : (
        <>
          {FORMATS.map(({ format, label, shortcut, glyph }) => (
            <TooltipIconButton key={format} tooltip={label} shortcut={shortcut} side="top" size="icon-md" pressed={bar.formats.has(format)} className="note-toolbar-button" onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format)}>
              {glyph}
            </TooltipIconButton>
          ))}
          <TooltipIconButton tooltip={bar.link ? "Remove link" : "Link"} side="top" size="icon-md" pressed={bar.link} className="note-toolbar-button" onClick={() => (bar.link ? editor.dispatchCommand(TOGGLE_LINK_COMMAND, null) : setLinking(""))}>
            <Link />
          </TooltipIconButton>
          <span aria-hidden className="note-toolbar-divider" />
          <DropdownMenu onOpenChangeComplete={(open) => open || editor.focus()}>
            <DropdownMenuTrigger render={<button type="button" aria-label={`Turn into, now ${current.label}`} className="note-toolbar-text" />}>
              <span>{current.label}</span>
              <ChevronDown aria-hidden className="size-icon-sm" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="note-menu" finalFocus={false}>
              {TURN_INTO.map((block) => (
                <DropdownMenuItem key={block.kind} className="note-menu-item" data-current={block.kind === bar.block || undefined} onClick={() => applyBlock(editor, block.kind)}>
                  <BlockRow block={block} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {onSend && (
            <>
              <span aria-hidden className="note-toolbar-divider" />
              <TooltipIconButton tooltip="Ask in this note's chat" side="top" size="icon-md" className="note-toolbar-button" onClick={() => onSend(bar.text, "note")}>
                <Chat />
              </TooltipIconButton>
              <TooltipIconButton tooltip="Send to chat" side="top" size="icon-md" className="note-toolbar-button" onClick={() => onSend(bar.text, "chat")}>
                <ArrowUpRight />
              </TooltipIconButton>
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

/** The top-level block a pointer at `y` is over: the first or last when it is above or below them all. */
function blockAt(editor: LexicalEditor, y: number): HTMLElement | null {
  const keys = editor.read(() => $getRoot().getChildrenKeys());
  let found: HTMLElement | null = null;
  for (const key of keys) {
    const element = editor.getElementByKey(key);
    if (!element) continue;
    found = element;
    if (y < element.getBoundingClientRect().bottom) break;
  }
  return found;
}

/**
 * Six dots beside the block under the pointer: drag them to move the block. The drag follows the pointer itself
 * rather than the system's drag and drop, which the window keeps for files dropped from outside.
 */
export function DragHandles({ anchor }: { anchor: HTMLElement | null }) {
  const [editor] = useLexicalComposerContext();
  const handle = useRef<HTMLDivElement | null>(null);
  const line = useRef<HTMLDivElement | null>(null);
  const [block, setBlock] = useState<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const lineHeights = useRef(new Map<string, number>());

  useEffect(() => {
    if (!anchor || dragging) return;
    let raf = 0;
    let lastX = 0;
    let lastY = 0;
    const move = (event: MouseEvent) => {
      if (handle.current?.contains(event.target as Node)) return;
      lastX = event.clientX;
      lastY = event.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const box = anchor.getBoundingClientRect();
        const inside = lastX >= box.left && lastX <= box.right && lastY >= box.top && lastY <= box.bottom;
        const next = inside ? blockAt(editor, lastY) : null;
        setBlock((was) => (was === next ? was : next));
      });
    };
    const leave = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      setBlock(null);
    };
    anchor.addEventListener("mousemove", move);
    anchor.addEventListener("mouseleave", leave);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      anchor.removeEventListener("mousemove", move);
      anchor.removeEventListener("mouseleave", leave);
    };
  }, [anchor, dragging, editor]);

  useEffect(() => {
    const dots = handle.current;
    if (!anchor || !dots) return;
    if (!block) return dots.removeAttribute("data-shown");
    const styleKey = `${block.tagName}:${block.className}`;
    let lineHeight = lineHeights.current.get(styleKey);
    if (lineHeight === undefined) {
      lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight);
      lineHeights.current.set(styleKey, lineHeight);
    }
    const rect = block.getBoundingClientRect();
    const height = Number.isNaN(lineHeight) ? rect.height : lineHeight;
    dots.setAttribute("data-y", String(Math.round(rect.top - anchor.getBoundingClientRect().top + (height - dots.offsetHeight) / 2)));
    dots.setAttribute("data-shown", "");
  }, [anchor, block]);

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !anchor || !block) return;
    event.preventDefault();
    const source = block;
    const key = editor.read(() => $getNearestNodeFromDOMNode(source)?.getKey());
    if (!key) return;
    setDragging(true);
    source.classList.add("note-block-dragging");
    let drop: { target: HTMLElement; before: boolean } | null = null;
    let dragRaf = 0;
    let dragY = 0;
    let lastGapTarget: HTMLElement | null = null;
    let lastGapBefore = false;
    let lastGap = 0;
    const move = (pointer: PointerEvent) => {
      dragY = pointer.clientY;
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        const target = blockAt(editor, dragY);
        const marker = line.current;
        if (!target || !marker) return;
        const rect = target.getBoundingClientRect();
        const before = dragY < rect.top + rect.height / 2;
        drop = { target, before };
        if (target !== lastGapTarget || before !== lastGapBefore) {
          lastGapTarget = target;
          lastGapBefore = before;
          lastGap = Number.parseFloat(getComputedStyle(target)[before ? "marginTop" : "marginBottom"]) || 0;
        }
        const edge = (before ? rect.top : rect.bottom) - anchor.getBoundingClientRect().top;
        marker.setAttribute("data-y", String(Math.round(edge + (before ? -lastGap : lastGap) / 2 - marker.offsetHeight / 2)));
        marker.setAttribute("data-shown", "");
      });
    };
    const end = (pointer: PointerEvent) => {
      if (dragRaf) cancelAnimationFrame(dragRaf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      source.classList.remove("note-block-dragging");
      line.current?.removeAttribute("data-shown");
      setDragging(false);
      setBlock(null);
      if (pointer.type !== "pointerup" || !drop) return;
      const { target, before } = drop;
      editor.update(() => {
        const dragged = $getNodeByKey(key);
        const over = $getNearestNodeFromDOMNode(target);
        if (!dragged || !over || over.is(dragged)) return;
        if (before) over.insertBefore(dragged);
        else over.insertAfter(dragged);
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  if (!anchor) return null;
  return createPortal(
    <>
      <div ref={handle} data-slot="note-drag-handle" aria-hidden className="note-drag-handle note-y" onPointerDown={start}>
        <DragDots className="note-drag-dots" />
      </div>
      <div ref={line} className="note-drop-line note-y" />
    </>,
    anchor,
  );
}
