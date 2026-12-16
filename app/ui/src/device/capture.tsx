import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";

import { DEVICE_WORDS as W } from "../../../shared/device";
import { fileManager } from "../../../shared/files";
import { store } from "../../../shared/store";
import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { viewImage } from "../components/image-viewer";
import { copyImage } from "../components/image-save";
import { DropdownMenuShortcut } from "../components/menu";
import { showToast } from "../components/toast";
import { ArrowUpRight, Copy, Download, FolderOpen, Play, Warning, X } from "../icons";
import { Chat, Trash } from "../icons/thread";
import { attachInto } from "../session/files";
import { MAC, SURFACE } from "./menus";

/*
 * The capture card (D131, "Bare phone, v3"): a screenshot or recording just saved to the Desktop rests at the device
 * view's lower right for 5 s, kept while the pointer is on it, its thumbnail beside Copy, Send to chat and Show in Finder.
 * The thumbnail's click opens it, its drag takes the file out, its right-click has Open, Copy, Save As…, Show in Finder
 * and Delete (to the Trash). The file is saved before it shows.
 */

/** A capture saved from a device; `seconds` is a recording's length; `error`, why it wasn't saved. */
type Capture = { id: number; device: string; name: string; url: string; seconds?: number; leaving?: boolean; error?: string };
const captures = store<Capture[]>([]);
let last = 0;
const SHOWN_MS = 5000;
const PEEK = ["", "-translate-y-2 scale-95", "-translate-y-4 scale-90"];
const LEAVE_MS = 200;

/** A screenshot or recording live.tsx just saved from the device, at `path`. */
export function captured(device: string, path: string, seconds?: number): void {
  const name = path.split(/[/\\]/).pop() ?? path;
  captures.set([...captures.get(), { id: ++last, device, name, url: `/capture/${encodeURIComponent(name)}`, seconds }]);
}

/** A screenshot or recording that wasn't saved, with Rust's reason, in the same place the card would be. */
export function captureFailed(device: string, video: boolean, why: unknown): void {
  captures.set([...captures.get(), { id: ++last, device, name: "", url: "", seconds: video ? 0 : undefined, error: String(why) }]);
}

const drop = (id: number) => captures.set(captures.get().filter((each) => each.id !== id));
/** Slides it out, then it's gone; the file stays. */
function leave(id: number): void {
  captures.set(captures.get().map((each) => (each.id === id ? { ...each, leaving: true } : each)));
  setTimeout(() => drop(id), LEAVE_MS);
}

/** The device's saved cards over its view's lower right, newest in front; `owner`, the chat Send to chat attaches to. */
export function Captures({ device, owner, className = "end-3 bottom-3" }: { device: string; owner?: string; className?: string }) {
  const all = useSyncExternalStore(captures.subscribe, captures.get).filter((each) => each.device === device);
  // The pointer on one, or its menu open, keeps them all. React counts the menu's portal as inside, so leaving into
  // it was never heard: the pointer is read from the DOM's over and out instead.
  const [hover, setHover] = useState(false);
  const [menu, setMenu] = useState(false);
  const held = all.length > 0 && (hover || menu);
  const newest = all.at(-1)?.id;
  useEffect(() => {
    if (!all.length) (setHover(false), setMenu(false));
  }, [all.length]);
  useEffect(() => {
    if (held || newest === undefined) return;
    const timer = setTimeout(() => captures.get().forEach((each) => each.device === device && leave(each.id)), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [held, newest, device]);
  if (!all.length) return null;
  const shown = all.slice(-3);
  return (
    <div
      className={cx("absolute z-10 grid", className)}
      onPointerOver={(event) => setHover(event.currentTarget.contains(event.target as Node))}
      onPointerOut={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setHover(false)}
    >
      {shown.map((each, at) =>
        each.error === undefined ? (
          <Thumb key={each.id} capture={each} owner={owner} depth={shown.length - 1 - at} onMenu={setMenu} gone={() => setHover(false)} />
        ) : (
          <Failed key={each.id} capture={each} depth={shown.length - 1 - at} />
        ),
      )}
    </div>
  );
}

function Thumb({ capture, owner, depth, onMenu, gone }: { capture: Capture; owner?: string; depth: number; onMenu: (open: boolean) => void; gone: () => void }) {
  const video = capture.seconds !== undefined;
  const thumb = useRef<HTMLButtonElement>(null);
  const ask = (what: "drag" | "reveal" | "open" | "trash") => window.brigadier?.capture(what, capture.url);
  const act = (run: () => Promise<unknown> | undefined) => void Promise.resolve(run()).catch(() => showToast(W.fileGone, { tone: "error" }));
  const reveal = () => act(() => ask("reveal"));
  const open = () => (video ? act(() => ask("open")) : viewImage([{ name: capture.name, url: capture.url, reveal }], 0));
  const copy = () => void copyImage(capture.url);
  const save = () => act(() => window.brigadier?.saveAttachment(capture.url, capture.name));
  const showIn = `Show in ${fileManager(window.brigadier?.platform)}`;
  // Into the chat's composer, as a file dropped there would be.
  const send = () =>
    act(() =>
      fetch(capture.url)
        .then((reply) => reply.blob())
        .then((blob) => {
          if (owner && attachInto(owner, [new File([blob], capture.name, { type: blob.type })])) leave(capture.id);
        }),
    );
  const trash = () =>
    act(() =>
      ask("trash")?.then(() => {
        drop(capture.id);
        gone();
      }),
    );

  function keys(event: KeyboardEvent) {
    const mod = MAC ? event.metaKey : event.ctrlKey;
    if (event.key === "Escape") leave(capture.id);
    else if (event.key === "Enter" || event.key === " ") open();
    else if (mod && event.key.toLowerCase() === "c" && !video) copy();
    else if ((mod && event.key === "Backspace") || (!MAC && event.key === "Delete")) trash();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className={card(capture, depth)}>
      <ContextMenu onOpenChange={onMenu}>
        <ContextMenuTrigger
          render={
            <button
              ref={thumb}
              type="button"
              draggable
              aria-label={W.capture(capture.name)}
              onClick={open}
              onKeyDown={keys}
              onDragStart={(event) => {
                // The file itself goes, through the system's drag (captures.ts).
                event.preventDefault();
                act(() => ask("drag"));
              }}
              className="relative block shrink-0 cursor-pointer overflow-hidden rounded-image-viewer bg-surface-under outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          {video ? (
            <>
              <video src={`${capture.url}#t=0.1`} muted playsInline preload="auto" className="block h-24 max-w-24" />
              <Play className="absolute inset-0 m-auto size-6 text-white drop-shadow" />
              <span className="absolute end-1 bottom-1 rounded-badge bg-image-viewer px-1 font-mono text-2xs font-semibold text-white">{length(capture.seconds ?? 0)}</span>
            </>
          ) : (
            <img src={capture.url} alt="" draggable={false} className="block h-24 max-w-24" />
          )}
        </ContextMenuTrigger>
        {/* Beside the thumbnail, not over it at the pointer (owner, D131 review). */}
        <ContextMenuContent anchor={thumb} side="inline-start" align="end" sideOffset={8} className={cx("min-w-44", SURFACE)}>
          <ContextMenuItem onClick={open}>
            {video ? <Play /> : <ArrowUpRight />}
            {W.open}
          </ContextMenuItem>
          {!video && (
            <ContextMenuItem onClick={copy}>
              <Copy />
              {W.copy}
              <DropdownMenuShortcut>{MAC ? "⌘C" : "Ctrl+C"}</DropdownMenuShortcut>
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={save}>
            <Download />
            {W.saveAs}
          </ContextMenuItem>
          <ContextMenuItem onClick={reveal}>
            <FolderOpen />
            {showIn}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={trash}>
            <Trash />
            {W.delete}
            <DropdownMenuShortcut>{MAC ? "⌘⌫" : "Delete"}</DropdownMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {/* What it is, then what to do with it; the file stays on the Desktop. */}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate px-1.5 text-xs font-medium">{W.saved(video)}</span>
        {!video && action(<Copy />, W.copy, copy)}
        {owner && action(<Chat />, W.sendToChat, send)}
        {action(<FolderOpen />, showIn, reveal)}
      </div>
      {dismiss(capture)}
    </div>
  );
}

/** Why a screenshot or recording wasn't saved, where its card would have been. */
function Failed({ capture, depth }: { capture: Capture; depth: number }) {
  return (
    <div className={card(capture, depth)}>
      <Warning className="size-icon-md shrink-0 self-start text-destructive" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
        <span className="font-medium">{W.notSaved(capture.seconds !== undefined)}</span>
        <span className="line-clamp-4 break-words text-muted-foreground">{capture.error}</span>
      </div>
      {dismiss(capture)}
    </div>
  );
}

const card = (capture: Capture, depth: number) =>
  cx(
    "group/capture glass relative col-start-1 row-start-1 flex w-56 items-center gap-2.5 self-end justify-self-end rounded-surface p-2 shadow-overlay transition duration-300 ease-enter starting:translate-x-8 starting:opacity-0",
    SURFACE,
    // Older ones peek out above the newest.
    PEEK[depth],
    capture.leaving && "translate-x-8 opacity-0",
  );

const dismiss = (capture: Capture) => (
  <button
    type="button"
    aria-label={W.dismiss}
    onClick={() => leave(capture.id)}
    className="absolute -start-2 -top-2 flex size-5 cursor-pointer items-center justify-center rounded-capsule bg-popover text-foreground opacity-0 shadow-overlay transition-opacity group-hover/capture:opacity-100 focus-visible:opacity-100"
  >
    <X className="size-3" />
  </button>
);

const action = (glyph: ReactNode, label: string, onClick: () => void) => (
  <Button size="xs" variant="ghost" className="justify-start text-muted-foreground hover:text-foreground" onClick={onClick}>
    {glyph}
    {label}
  </Button>
);

/** A recording's length, "0:24". */
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** A recording's running time beside the pill's stop, from when Rust started it, so every view shows the same. */
export function Elapsed({ since, className = "font-mono text-xs tabular-nums" }: { since: number; className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className={className}>{length(Math.max(0, Math.floor((now - since) / 1000)))}</span>;
}
