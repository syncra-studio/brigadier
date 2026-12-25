import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { DEVICE_WORDS as W } from "../../../shared/device";
import { fileManager } from "../../../shared/files";
import { store } from "../../../shared/store";
import { showToast } from "../components/toast";
import { Check, ChevronRight, Copy, Download } from "../icons";
import { Chat } from "../icons/thread";
import { attachInto, fileAt } from "../session/files";
import { HOME_DRAFT } from "../session/draft";

/*
 * Device Hub's "Saved" banner: a screenshot or recording just saved, in its chat's folder or the captures cache (Rust's
 * record/folder.rs), shows centred at the foot of the device view for 3 s, kept while the pointer is on it or its menu
 * is open. It grows in sharp from a blur and shrinks back out. Its thumbnail, its title and "Show in Finder", one-click
 * Copy, Send to chat (in a chat's panel) and Save to Desktop, and a round arrow that reveals the file and closes it.
 * A drag takes the file out; a right-click opens the Mac's own menu (captures.ts) with Device Hub's items, plus Send to
 * Chat in a chat's panel. A newer capture takes its place. A capture that failed gets the Mac's alert instead.
 */

/** A capture saved from a device, at `path`; `seconds` is a recording's length. */
type Capture = { id: number; device: string; path: string; url: string; seconds?: number; leaving?: boolean };
const captures = store<Capture[]>([]);
let last = 0;
const SHOWN_MS = 3000;
const LEAVE_MS = 150;

/** A screenshot or recording live.tsx just saved from the device: Rust's reply, its `path` and a recording's `seconds`. */
export function captured(device: string, reply: Record<string, any>): void {
  const path = String(reply.path);
  const seconds = typeof reply.seconds === "number" ? reply.seconds : undefined;
  const others = captures.get().filter((each) => each.device !== device);
  captures.set([...others, { id: ++last, device, path, url: urlOf(path), seconds }]);
}

/** The page's path for the capture at `path`: in a chat's `simulator` folder, the captures cache, else the Desktop (captures.ts). */
function urlOf(path: string): string {
  const [name = "", folder, above, top] = path.split(/[/\\]/).reverse().map(encodeURIComponent);
  if (folder === "simulator" && top === "sessions") return `/capture/${above}/${name}`;
  return folder === "captures" && above === "sim-records" ? `/capture/@cache/${name}` : `/capture/${name}`;
}

/** A screenshot or recording that wasn't saved, with Rust's reason: the Mac's alert, as Device Hub's. */
export function captureFailed(_device: string, video: boolean, why: unknown): void {
  const shown = window.brigadier?.capture("failed", "", String(why));
  if (!shown) showToast(`${W.notSaved(video)}: ${String(why)}`, { tone: "error" });
}

const drop = (id: number) => captures.set(captures.get().filter((each) => each.id !== id));
/** Shrinks out, then it's gone; the file stays. */
function leave(id: number): void {
  captures.set(captures.get().map((each) => (each.id === id ? { ...each, leaving: true } : each)));
  setTimeout(() => drop(id), LEAVE_MS);
}

/** The device's banner over the foot of its view; `owner`, the chat Send to chat attaches to. */
export function Captures({ device, owner }: { device: string; owner?: string; className?: string }) {
  const shown = useSyncExternalStore(captures.subscribe, captures.get).findLast((each) => each.device === device);
  const [hover, setHover] = useState(false);
  const [menu, setMenu] = useState(false);
  const id = shown?.id;
  useEffect(() => {
    if (id === undefined || hover || menu) return;
    const timer = setTimeout(() => leave(id), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [id, hover, menu]);
  useEffect(() => setHover(false), [id]);
  if (!shown) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center px-1.5">
      <Banner key={shown.id} capture={shown} owner={owner} onHover={setHover} onMenu={setMenu} />
    </div>
  );
}

function Banner({ capture, owner, onHover, onMenu }: { capture: Capture; owner?: string; onHover: (on: boolean) => void; onMenu: (open: boolean) => void }) {
  const video = capture.seconds !== undefined;
  const showIn = `Show in ${fileManager(window.brigadier?.platform)}`;
  const [copied, setCopied] = useState(false);
  // The Desktop copy's path once saved there: Show in Finder shows that one then.
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ask = (what: "drag" | "reveal" | "menu" | "copy" | "save") => {
    if (busy && what !== "drag" && what !== "menu") return;
    if (what !== "drag" && what !== "menu") setBusy(what);
    return window.brigadier
      ?.capture(what, (what === "reveal" && saved) || capture.url, what === "menu" && Boolean(owner))
      .then((outcome) => {
        if (outcome === "done") setCopied(true);
        else if (typeof outcome === "object") "send" in outcome ? toChat(outcome.send) : setSaved(outcome.saved);
        else if (outcome === "close") leave(capture.id);
      })
      .catch((cause: unknown) => {
        showToast(String(cause instanceof Error ? cause.message : cause), { tone: "error" });
      })
      .finally(() => setBusy((cur) => (cur === what ? null : cur)));
  };
  const videoMime = capture.path.endsWith(".webm") ? "video/webm" : capture.path.endsWith(".mov") ? "video/quicktime" : "video/mp4";
  // Into the chat's composer by its path, as a file dropped there would be.
  const toChat = (path: string) => {
    if (owner && attachInto(owner, [fileAt(path, video ? videoMime : "image/png")])) leave(capture.id);
  };
  const subtitle = saved ? W.savedToDesktop : copied ? W.copied : owner && owner !== HOME_DRAFT ? W.inChat : W.temporary;
  const thumb = "size-7 shrink-0 rounded-xs object-cover object-top ring-1 ring-border";
  const act = (label: string, onClick: () => void, icon: ReactNode, disabled = false) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-capsule text-foreground outline-none hover:bg-fill-active focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-disabled"
    >
      {icon}
    </button>
  );

  return (
    <div
      draggable
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onDragStart={(event) => {
        // The file itself goes, through the system's drag (captures.ts).
        event.preventDefault();
        void ask("drag");
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(true);
        void ask("menu")?.finally(() => onMenu(false));
      }}
      data-leaving={capture.leaving || undefined}
      className="glass capture-banner pointer-events-auto flex h-12 max-w-full items-center gap-2 rounded-content-card ps-2 pe-2.5 select-none"
    >
      {video ? <video src={`${capture.url}#t=0.001`} muted playsInline preload="auto" className={thumb} /> : <img src={capture.url} alt="" draggable={false} className={thumb} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label leading-4 font-semibold capture-banner-title">{W.saved(video)}</span>
        <span className="truncate text-2xs leading-3.5 text-muted-foreground">{subtitle}</span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {act(copied ? W.copied : W.copy, () => void ask("copy"), copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />, busy === "copy")}
        {owner && act(W.sendToChat, () => toChat(capture.path), <Chat className="size-3.5" />)}
        {act(saved ? W.savedToDesktop : W.saveToDesktop, () => void (saved || ask("save")), saved ? <Check className="size-3.5" /> : <Download className="size-3.5" />, busy === "save")}
      </div>
      <button
        type="button"
        title={showIn}
        aria-label={showIn}
        disabled={busy === "reveal"}
        onClick={() => void ask("reveal")}
        className="flex size-4.25 shrink-0 cursor-pointer items-center justify-center rounded-capsule bg-fill-active text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-disabled"
      >
        <ChevronRight className="size-2.5" />
      </button>
    </div>
  );
}

/** One clock per recording, turning on its whole seconds, that every view of it reads: the bar's and the pill's agree. */
type Clock = { seconds: number; subs: Set<() => void>; timer: number };
const clocks = new Map<number, Clock>();
const secondsSince = (since: number) => Math.max(0, Math.floor((Date.now() - since) / 1000));

function watch(since: number, on: () => void) {
  let clock = clocks.get(since);
  if (!clock) {
    const c: Clock = { seconds: secondsSince(since), subs: new Set(), timer: 0 };
    const tick = () => {
      const ms = Math.max(0, Date.now() - since);
      c.seconds = Math.floor(ms / 1000);
      c.subs.forEach((sub) => sub());
      c.timer = window.setTimeout(tick, 1000 - (ms % 1000));
    };
    clocks.set(since, (clock = c));
    c.timer = window.setTimeout(tick, 1000 - (Math.max(0, Date.now() - since) % 1000));
  }
  const c = clock;
  c.subs.add(on);
  return () => {
    c.subs.delete(on);
    if (c.subs.size) return;
    clearTimeout(c.timer);
    clocks.delete(since);
  };
}

/** A recording's running time, "0:03", an hour on "1:00:03", from when Rust started it; held where it was once not `live`. */
export function Elapsed({ since, live = true, className = "font-mono text-xs tabular-nums" }: { since: number; live?: boolean; className?: string }) {
  const held = useRef<number | null>(null);
  const subscribe = useCallback((on: () => void) => (live ? watch(since, on) : () => {}), [since, live]);
  const all = useSyncExternalStore(subscribe, () => (live ? (clocks.get(since)?.seconds ?? secondsSince(since)) : (held.current ?? secondsSince(since))));
  held.current = all;
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return <span className={className}>{h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`}</span>;
}
