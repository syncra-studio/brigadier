import { $isCodeNode } from "@lexical/code-core";
import type { TextMatchTransformer } from "@lexical/markdown";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { DRAG_DROP_PASTE } from "@lexical/rich-text";
import { $findMatchingParent, mergeRegister } from "@lexical/utils";
import {
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $insertNodes,
  $isElementNode,
  $isRangeSelection,
  $isRootOrShadowRoot,
  $isTextNode,
  COMMAND_PRIORITY_LOW,
  DecoratorNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  PASTE_COMMAND,
  type SerializedLexicalNode,
  type Spread,
} from "lexical";
import { createContext, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { heldUrl, TileRemove } from "../components/composer/attachments";
import { ContextMenuItem } from "../components/context-menu";
import { cx } from "../components/cx";
import { ImageContextMenu, ImagePreview } from "../components/image-viewer";
import { showToast } from "../components/toast";
import { FileImage, Spinner } from "../icons";
import { daemonSource, openFolders } from "../projects/store";
import { failure } from "../session/composer";
import { base64, dropped } from "../session/files";
import { decoded, nameFor, NOTE_IMAGE, NOTE_KINDS as KINDS, NOTE_WORDS, type Picture, pictureOf, written } from "../../../shared/notes";
import { $ensureCaret, PICK_IMAGE_COMMAND } from "./blocks";
import type { useNoteRun } from "./run";

type Run = ReturnType<typeof useNoteRun>;

/** The note an editor shows, whose images it draws and adds to. */
export const NoteOfEditor = createContext<{ note: string; run: Run } | null>(null);

type SerializedImageNode = Spread<Picture, SerializedLexicalNode>;

/** An image where it sits in the note's text, in a line, a list or a table cell. */
export class ImageNode extends DecoratorNode<ReactNode> {
  __picture: Picture;
  /** Came from a clipboard: another note's is copied into this one. */
  __pasted: boolean;

  static getType(): string {
    return "note-image";
  }
  static clone(node: ImageNode): ImageNode {
    return new ImageNode(node.__picture, node.__pasted, node.__key);
  }
  static importJSON({ note, path, alt, title, width, chip }: SerializedImageNode): ImageNode {
    return new ImageNode({ note, path, alt, title, width, chip }, true);
  }
  constructor(picture: Picture, pasted = false, key?: NodeKey) {
    super(key);
    this.__picture = picture;
    this.__pasted = pasted;
  }
  exportJSON(): SerializedImageNode {
    return { ...super.exportJSON(), ...this.__picture };
  }
  createDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "note-image";
    return span;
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
    return written(this.__picture);
  }
  getPicture(): Picture {
    return this.getLatest().__picture;
  }
  setPicture(picture: Picture): void {
    this.getWritable().__picture = picture;
  }
  decorate(): ReactNode {
    return <NoteImage picture={this.__picture} nodeKey={this.__key} />;
  }
}

export const IMAGE: TextMatchTransformer = {
  dependencies: [ImageNode],
  export: (node) => (node instanceof ImageNode ? written(node.getPicture()) : null),
  importRegExp: NOTE_IMAGE,
  regExp: new RegExp(`${NOTE_IMAGE.source}$`, "i"),
  replace: (text, match) => {
    text.replace(new ImageNode(pictureOf(match)));
  },
  trigger: ")",
  type: "text-match",
};

/** Images currently on their way into a note's folder; `preview` shows one meanwhile. */
type Adding = { preview?: string };
const adding = new Map<string, Adding>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const keyOf = (note: string, path: string) => `${note}/${path}`;
function setAdding(key: string, to: Adding | null): void {
  if (to) adding.set(key, to);
  else adding.delete(key);
  for (const listener of listeners) listener();
}

async function add(editor: LexicalEditor, nodeKey: NodeKey, run: Run, note: string, path: string, alt: string, from: () => Promise<string[]>, preview?: string, tracked?: Set<string>): Promise<void> {
  const key = keyOf(note, path);
  if (preview) tracked?.add(preview);
  setAdding(key, { preview });
  try {
    const error = await from()
      .then((args) => run(["image", note, path, ...args]))
      .then((reply) => (reply.ok ? null : failure(reply)), String);
    if (error !== null) {
      // Remove the broken node so autosave never persists a dangling `<note>.images/` link.
      editor.update(() => $getNodeByKey(nodeKey)?.remove());
      showToast(`“${alt || "Image"}” isn't saved: ${error}`, { tone: "error" });
    }
  } finally {
    setAdding(key, null);
    if (preview) {
      tracked?.delete(preview);
      URL.revokeObjectURL(preview);
    }
  }
}

/** Each image's 1-based number in the note and whether it shares its line with inline text or another chip. */
type ImageLayout = { number: number; inline: boolean };
const layouts = new WeakMap<LexicalEditor, Map<NodeKey, ImageLayout>>();
const layoutListeners = new WeakMap<LexicalEditor, Set<() => void>>();

function $hasInlineText(block: ElementNode, except?: LexicalNode): boolean {
  return block.getChildren().some((child) => {
    if (child === except) return false;
    if (child instanceof ImageNode) return child.getPicture().chip === true;
    return !($isElementNode(child) && !child.isInline()) && child.getTextContent().trim().length > 0;
  });
}

function readLayouts(editor: LexicalEditor): Map<NodeKey, ImageLayout> {
  const next = new Map<NodeKey, ImageLayout>();
  const walk = (parent: ElementNode) => {
    for (const child of parent.getChildren()) {
      if (child instanceof ImageNode) next.set(child.getKey(), { number: next.size + 1, inline: $hasInlineText(parent, child) });
      else if ($isElementNode(child)) walk(child);
    }
  };
  editor.getEditorState().read(() => walk($getRoot()));
  return next;
}

const subscribeLayout = (editor: LexicalEditor, listener: () => void) => {
  let set = layoutListeners.get(editor);
  if (!set) layoutListeners.set(editor, (set = new Set()));
  return (set.add(listener), () => void set.delete(listener));
};
const getLayout = (editor: LexicalEditor, key: NodeKey) => {
  let map = layouts.get(editor);
  if (!map) layouts.set(editor, (map = readLayouts(editor)));
  return map.get(key);
};
function syncLayout(editor: LexicalEditor): void {
  const next = readLayouts(editor);
  const prev = layouts.get(editor);
  if (prev && prev.size === next.size && [...prev].every(([k, v]) => next.get(k)?.number === v.number && next.get(k)?.inline === v.inline)) return;
  layouts.set(editor, next);
  for (const listener of layoutListeners.get(editor) ?? []) listener();
}

/** Puts `files`' images where the caret is, each kept in the note's folder behind it. Call inside an update. */
function $addImages(editor: LexicalEditor, run: Run, note: string, files: File[], tracked: Set<string>): void {
  const images = files.filter((file) => file.type in KINDS);
  if (images.length < files.length) showToast(NOTE_WORDS.kinds, { tone: "error" });
  if (images.length === 0) return;
  $ensureCaret();
  let selection = $getSelection();
  // Code holds text only: after it.
  const code = $isRangeSelection(selection) ? $findMatchingParent(selection.anchor.getNode(), $isCodeNode) : null;
  if (code) {
    const line = $createParagraphNode();
    code.insertAfter(line);
    line.select();
    selection = $getSelection();
  }
  // Remove a range selection first so replacing an entire line pastes a block image, while pasting inside text pastes inline chips.
  if ($isRangeSelection(selection) && !selection.isCollapsed()) {
    selection.removeText();
    selection = $getSelection();
  }
  const anchor = $isRangeSelection(selection) ? selection.anchor.getNode() : null;
  const block = anchor && !$isRootOrShadowRoot(anchor)
    ? $findMatchingParent(anchor, (node): node is ElementNode => $isElementNode(node) && !node.isInline() && !$isRootOrShadowRoot(node))
    : null;
  const inline = block !== null && $hasInlineText(block);
  const nodes = images.map((file) => {
    const stem = (file.name || "Pasted image").replace(/\.[^.]*$/, "");
    const path = nameFor(stem, KINDS[file.type]!);
    const onDisk = window.brigadier?.pathForFile(file) ?? "";
    const from = async () => (onDisk ? ["--path", onDisk] : ["--data", base64(await file.arrayBuffer())]);
    const node = new ImageNode({ note, path, alt: stem, title: "", ...(inline && { chip: true }) });
    const nodeKey = node.getKey();
    const preview = URL.createObjectURL(file);
    tracked.add(preview);
    // Out of the editor's update: what shows it changes there.
    queueMicrotask(() => void add(editor, nodeKey, run, note, path, stem, from, preview, tracked));
    return node;
  });
  if (!inline) {
    $insertNodes(nodes);
    return;
  }
  // Inline chips get a space each side and leave the caret after them, matching the composer.
  $insertNodes(nodes.flatMap((node, index) => (index > 0 ? [$createTextNode(" "), node] : [node])));
  const [first, last] = [nodes[0]!, nodes[nodes.length - 1]!];
  const before = first.getPreviousSibling();
  if (before && !($isTextNode(before) && /\s$/.test(before.getTextContent()))) first.insertBefore($createTextNode(" "));
  const after = last.getNextSibling();
  if ($isTextNode(after) && /^\s/.test(after.getTextContent())) after.select(1, 1);
  else {
    const space = $createTextNode(" ");
    last.insertAfter(space);
    space.select(1, 1);
  }
}

/** Pasted, dropped and picked images, and those copied here from another note. */
export function ImagePlugin() {
  const [editor] = useLexicalComposerContext();
  const own = useContext(NoteOfEditor);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!own) return;
    const { note, run } = own;
    syncLayout(editor);
    const tracked = new Set<string>();
    const unregister = mergeRegister(
      editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
        if (dirtyElements.size > 0 || dirtyLeaves.size > 0) syncLayout(editor);
      }),
      editor.registerCommand(DRAG_DROP_PASTE, (files) => ($addImages(editor, run, note, files, tracked), true), COMMAND_PRIORITY_LOW),
      // A picture copied in a browser has HTML with it, a file copied in Finder its name; words with a picture of them stay words.
      editor.registerCommand(
        PASTE_COMMAND,
        (event) => {
          const data = event instanceof ClipboardEvent ? event.clipboardData : null;
          const files = [...(data?.files ?? [])];
          if (!data || files.length === 0 || data.types.includes("application/x-lexical-editor")) return false;
          if (data.getData("text/plain") && !files.some((file) => window.brigadier?.pathForFile(file))) return false;
          event.preventDefault();
          $addImages(editor, run, note, files, tracked);
          return true;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerCommand(PICK_IMAGE_COMMAND, () => (input.current?.click(), true), COMMAND_PRIORITY_LOW),
      editor.registerNodeTransform(ImageNode, (node) => {
        const was = node.getPicture();
        if (!node.getLatest().__pasted || was.note === note) return;
        const at = was.path.lastIndexOf(".");
        const path = nameFor(decoded(was.path.slice(0, at)).replace(/-[0-9a-f]{8}$/, ""), was.path.slice(at + 1));
        const nodeKey = node.getKey();
        node.setPicture({ ...was, note, path });
        queueMicrotask(() => void add(editor, nodeKey, run, note, path, was.alt, async () => ["--from", `${was.note}/${decoded(was.path)}`]));
      }),
    );
    return () => {
      unregister();
      for (const url of tracked) URL.revokeObjectURL(url);
      tracked.clear();
    };
  }, [editor, own]);
  return (
    <input
      ref={input}
      type="file"
      accept={Object.keys(KINDS).join(",")}
      multiple
      hidden
      onChange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        event.currentTarget.value = "";
        if (files.length > 0) editor.dispatchCommand(DRAG_DROP_PASTE, files);
        editor.focus();
      }}
    />
  );
}

/** Files dropped on a note: its editor takes images where they fall, its empty parts at its end; a folder adds a project, as on the rest of the window [D2018]. */
export function noteDrop(editor: RefObject<LexicalEditor | null>) {
  const carries = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return {
    "data-drop": "attach",
    onDragOver: (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDropCapture: (event: DragEvent) => {
      if (!carries(event)) return;
      const folders: string[] = [];
      let files = 0;
      dropped(event, (path) => folders.push(path), () => (files += 1));
      if (folders.length > 0) void openFolders(daemonSource, folders);
      if (files > 0) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onDrop: (event: DragEvent) => {
      if (!carries(event) || event.defaultPrevented) return;
      event.preventDefault();
      const files = [...event.dataTransfer.files];
      editor.current?.update(() => {
        $getRoot().selectEnd();
        editor.current?.dispatchCommand(DRAG_DROP_PASTE, files);
      });
    },
  };
}

/** The narrowest an image is dragged to, and its preset modes/widths, in CSS pixels; Full keeps none: its line's width. */
const SMALLEST = 64;
const SIZES: [string, { chip?: true; width?: number }][] = [
  ["Chip", { chip: true }],
  ["Small", { width: 240 }],
  ["Medium", { width: 480 }],
  ["Full", {}],
];

function NoteImage({ picture, nodeKey }: { picture: Picture; nodeKey: NodeKey }) {
  const [editor] = useLexicalComposerContext();
  const note = useContext(NoteOfEditor)?.note;
  const state = useSyncExternalStore(subscribe, () => adding.get(keyOf(picture.note, picture.path)));
  const layout = useSyncExternalStore((listener) => subscribeLayout(editor, listener), () => getLayout(editor, nodeKey));
  const url = state?.preview ?? `/note-image/${picture.note}/${encodeURIComponent(decoded(picture.path))}`;
  // The address that didn't load, so the next one is tried.
  const [lost, setLost] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const frame = useRef<HTMLSpanElement | null>(null);
  // Its width while its handle is dragged; kept in its Markdown once let go.
  const [dragged, setDragged] = useState<number | null>(null);
  // Saved, or tried again: what didn't load before may now.
  useEffect(() => setLost(null), [state]);
  const saving = state && (!state.preview || lost === url);
  const broken = picture.note !== note || lost === url;
  const shown = !saving && !broken;
  const asChip = picture.chip === true || (picture.chip === undefined && picture.width === undefined && layout?.inline === true);
  const remove = (event?: MouseEvent) => {
    event?.stopPropagation();
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      node?.selectNext(0, 0);
      node?.remove();
    });
    editor.focus();
  };
  // Its own keys, before the editor takes them as typing: Enter and Space open it or pick a size, Backspace and Delete take it out.
  useEffect(() => {
    const element = frame.current;
    const keys = (event: KeyboardEvent) => {
      const out = event.key === "Backspace" || event.key === "Delete";
      if (!out && event.key !== "Enter" && event.key !== " ") return;
      event.stopPropagation();
      if (!out || event.target !== button.current) return;
      event.preventDefault();
      remove();
    };
    element?.addEventListener("keydown", keys);
    return () => element?.removeEventListener("keydown", keys);
  }, [editor, nodeKey, shown, asChip]);
  const name = picture.alt || "Image";
  const chipLabel = `Image${layout ? ` #${layout.number}` : ""}`;
  const setPreset = (to: { chip?: true; width?: number }) =>
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if (!(node instanceof ImageNode)) return;
      const next = { ...node.getPicture() };
      delete next.chip;
      delete next.width;
      if (to.chip) next.chip = true;
      else if (to.width) next.width = to.width;
      node.setPicture(next);
    });
  const expand = () =>
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if (!(node instanceof ImageNode)) return;
      const next = { ...node.getPicture() };
      delete next.chip;
      const parent = node.getParent();
      const inline = $isElementNode(parent) && $hasInlineText(parent, node);
      if (inline && parent === parent.getTopLevelElement()) {
        node.setPicture(next);
        const line = $createParagraphNode();
        line.append(node);
        parent.insertAfter(line);
      } else {
        // Inside a list item or table cell with text: keep it there at Small width so it expands cleanly.
        node.setPicture(inline ? { ...next, width: next.width ?? 240 } : next);
      }
    });
  if (asChip) {
    const tip = broken ? (picture.alt ? `“${picture.alt}” isn't in this note.` : "This image isn't in this note.") : chipLabel;
    const face = (
      <>
        <span aria-hidden className={cx("inline-flex min-w-0 items-center gap-1 rounded-sm pe-0.5", state && "opacity-disabled")}>
          {saving ? <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin" />
            : !broken ? <img src={heldUrl(url)} alt="" draggable={false} className="size-icon-md shrink-0 rounded-xs object-cover" onError={() => setLost(url)} />
              : <FileImage className="size-icon-sm shrink-0" />}
          <span>{chipLabel}</span>
        </span>
        <span className="sr-only">{chipLabel}</span>
      </>
    );
    const chipButton = "inline-flex min-w-0 cursor-pointer items-center rounded-sm focus-visible:focus-ring";
    return (
      <span ref={frame} data-slot="inline-image" title={tip} className={cx("inline-flex max-w-full cursor-pointer items-center gap-0.5 rounded-control border bg-muted p-0.5 align-middle text-label text-foreground", broken ? "border-destructive" : "border-border")}>
        {shown ? (
          <ImagePreview url={url} name={name}>
            <ImageContextMenu image={{ name, url }} extra={<ContextMenuItem onClick={expand}>Show as image</ContextMenuItem>}>
              <button ref={button} type="button" aria-label={`Open ${chipLabel}`} aria-busy={state !== undefined} className={chipButton}>{face}</button>
            </ImageContextMenu>
          </ImagePreview>
        ) : face}
        <TileRemove small label={`Remove ${chipLabel}`} onClick={remove} />
      </span>
    );
  }
  // Nothing to show of it yet: one copied from another note.
  if (saving) return <span className="note-image-line"><Spinner aria-label={`Saving ${picture.alt || "image"}`} className="size-icon-md motion-safe:animate-spin" /></span>;
  // Another note's and the web's are never read; one of this note's may be gone.
  if (broken) return <span className="note-image-line">{picture.alt ? `“${picture.alt}” isn't in this note.` : "This image isn't in this note."}</span>;
  // Its end dragged to a width, from the smallest that reads up to its line's whole width; there, one as wide keeps none.
  const drag = (event: PointerEvent<HTMLSpanElement>) => {
    const start = button.current?.getBoundingClientRect().width;
    const room = frame.current?.parentElement?.parentElement?.clientWidth;
    if (event.button !== 0 || !start || !room) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const from = event.clientX;
    let width = start;
    handle.setPointerCapture(event.pointerId);
    const move = (moved: globalThis.PointerEvent) => setDragged((width = Math.round(Math.min(room, Math.max(SMALLEST, start + moved.clientX - from)))));
    const done = () => {
      handle.removeEventListener("pointermove", move);
      setDragged(null);
      const own = button.current?.querySelector("img")?.naturalWidth ?? 0;
      if (width !== start) setPreset(width >= room && own >= room ? {} : { width });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", done, { once: true });
  };
  const width = dragged ?? picture.width;
  return (
    <span ref={frame} className="note-image-frame" data-resizing={dragged !== null || undefined}>
      <ImagePreview url={url} name={name}>
        <ImageContextMenu image={{ name, url }}>
          <button ref={button} type="button" aria-label={`Open ${name}`} aria-busy={state !== undefined} className="note-image-button">
            <img src={url} alt={picture.alt} width={width} draggable={false} className="note-image-picture" onError={() => setLost(url)} />
            {state && <Spinner aria-label="Saving" className="note-image-saving" />}
          </button>
        </ImageContextMenu>
      </ImagePreview>
      <span role="group" aria-label={`Size of ${name}`} className="note-image-sizes">
        {SIZES.map(([label, to]) => (
          <button key={label} type="button" aria-pressed={Boolean(to.chip) === Boolean(picture.chip) && picture.width === to.width} className="note-image-size" onClick={() => setPreset(to)}>
            {label}
          </button>
        ))}
      </span>
      <span aria-hidden className="note-image-handle" onPointerDown={drag} />
    </span>
  );
}
