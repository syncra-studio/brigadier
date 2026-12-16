import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { DEVICE_WORDS as W } from "../../../shared/device";
import { fileManager } from "../../../shared/files";
import { store } from "../../../shared/store";
import { showToast } from "../components/toast";
import { ChevronRight } from "../icons";
import { attachInto } from "../session/files";

/*
 * Device Hub's "Saved" banner: a screenshot or recording just saved to the Desktop shows centred at the foot of the
 * device view for 3 s, kept while the pointer is on it or its menu is open. It grows in sharp from a blur and shrinks
 * back out. Its thumbnail, its title and "Show in Finder" beside a round arrow that reveals the file and closes it.
 * A drag takes the file out; a right-click opens the Mac's own menu (captures.ts) with Device Hub's items, plus Send to
 * Chat in a chat's panel. A newer capture takes its place. A capture that failed gets the Mac's alert instead.
 */

/** A capture saved from a device; `seconds` is a recording's length. */
type Capture = { id: number; device: string; name: string; url: string; seconds?: number; leaving?: boolean };
const captures = store<Capture[]>([]);
let last = 0;
const SHOWN_MS = 3000;
const LEAVE_MS = 150;

/** A screenshot or recording live.tsx just saved from the device, at `path`. */
export function captured(device: string, path: string, seconds?: number): void {
  const name = path.split(/[/\\]/).pop() ?? path;
  const others = captures.get().filter((each) => each.device !== device);
  captures.set([...others, { id: ++last, device, name, url: `/capture/${encodeURIComponent(name)}`, seconds }]);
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
  const ask = (what: "drag" | "reveal" | "menu") =>
    window.brigadier
      ?.capture(what, capture.url, what === "menu" && Boolean(owner))
      .then((outcome) => {
        if (outcome === "send") void toChat();
        else if (outcome === "close") leave(capture.id);
      })
      .catch(() => undefined);
  // Into the chat's composer, as a file dropped there would be.
  const toChat = () =>
    fetch(capture.url)
      .then((reply) => reply.blob())
      .then((blob) => {
        if (owner && attachInto(owner, [new File([blob], capture.name, { type: blob.type })])) leave(capture.id);
      })
      .catch(() => showToast(W.fileGone, { tone: "error" }));
  const thumb = "size-7 shrink-0 rounded-xs object-cover object-top ring-1 ring-border";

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
      className="glass capture-banner pointer-events-auto flex h-12 max-w-full items-center gap-2.5 rounded-content-card ps-2.5 pe-3.5 select-none"
    >
      {video ? <video src={`${capture.url}#t=0.001`} muted playsInline preload="auto" className={thumb} /> : <img src={capture.url} alt="" draggable={false} className={thumb} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label leading-4 font-semibold capture-banner-title">{W.saved(video)}</span>
        <span className="truncate text-2xs leading-3.5 text-muted-foreground">{showIn}</span>
      </div>
      <button
        type="button"
        aria-label={showIn}
        onClick={() => void ask("reveal")}
        className="flex size-4.25 shrink-0 cursor-pointer items-center justify-center rounded-capsule bg-fill-active text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
