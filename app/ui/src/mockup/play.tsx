// Play: a frame's own live page fills the tab, to click through at a device's size, with the canvas's own pills in its
// corners; the dark stage around it, Back or Escape puts it back on the canvas at once.
import { useEffect, useRef, useState } from "react";

import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { ArrowLeft, ChevronLeft, ChevronRight, Reload } from "../icons";
import { pickOnly, setMinichat, setView, useBoard, useSession, useView, viewOf, type Device } from "./board";
import { canPlay, closePlay } from "./frame";
import { chainAt, type Spot } from "./page";

const DEVICES: [Device, string][] = [
  ["desktop", "Desktop"],
  ["tablet", "Tablet"],
  ["phone", "Phone"],
];
const pill = "canvas-chrome pointer-events-auto flex items-center gap-0.5 p-1 text-xs";
const word = "h-7 cursor-pointer rounded-full px-2.5 text-muted-foreground hover:text-foreground";

export function PlayLayer() {
  const session = useSession();
  const play = useView((view) => view.play)!;
  const f = useBoard((board) => board?.frames.find((each) => each.id === play.frame) ?? null);
  const layer = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Spot | null>(null);
  const change = (next: Partial<NonNullable<typeof play>>) => setView(session, (view) => ({ play: view.play && { ...view.play, ...next } }));
  // The frames to play, in the board's order: the arrows step through them, each on its own live page.
  const broken = useView((view) => view.broken);
  const frames = useBoard((board) => board?.frames.filter((each) => canPlay(board, broken, each)).map((each) => each.id).join(",") ?? "").split(",");
  const at = frames.indexOf(play.frame);
  const step = (by: number) => at >= 0 && frames.length > 1 && change({ frame: frames[(at + by + frames.length) % frames.length]! });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Hidden tabs must not react to keys, and open popovers/menus/dialogs or the minichat take them first.
      if (!layer.current?.checkVisibility() || layer.current.closest("[inert]")) return;
      if (document.querySelector(OVERLAYS)) return;
      if ((e.target instanceof Element && e.target.closest("[data-minichat]")) || document.activeElement?.closest("[data-minichat]")) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (viewOf(session).play?.pick) change({ pick: false });
        else closePlay(session);
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element).closest?.("input, textarea, [contenteditable]")) {
        if (e.key === "h") change({ pick: false });
        if (e.key === "v") change({ pick: true });
        if (e.key === "ArrowLeft") step(-1);
        if (e.key === "ArrowRight") step(1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  // The deepest named thing under the pointer, from the page itself.
  const pickAt = async (e: { clientX: number; clientY: number }) => {
    const box = page.current?.getBoundingClientRect();
    if (!box) return null;
    const chain = await chainAt(session, play.frame, [e.clientX - box.left, e.clientY - box.top], true);
    return chain.at(-1) ?? null;
  };
  if (!f) return null;
  // The page itself is the canvas's own frame, set in this place (theme's .play-spot); the canvas's tool rail stays where
  // it was, as use the page and pick. Only the corners' pills are here.
  return (
    <div ref={layer} className="play-layer pointer-events-none absolute inset-0 z-20">
      <div className={cx(pill, "start-3 top-3 max-w-1/2")}>
        <button aria-label="Back to canvas" title="Back to canvas  Esc" className={cx(word, "flex min-w-0 items-center gap-1.5 ps-2 pe-3")} onClick={() => closePlay(session)}>
          <ArrowLeft className="size-4 shrink-0" />
          <span className="truncate">{f.name}</span>
        </button>
      </div>
      <div className={cx(pill, "end-3 top-3")} role="radiogroup" aria-label="Device">
        {DEVICES.map(([device, label]) => (
          <button key={device} role="radio" aria-checked={play.device === device} className={cx(word, play.device === device && "bg-fill text-foreground")} onClick={() => change({ device })}>
            {label}
          </button>
        ))}
      </div>
      <div className={cx(pill, "end-3 bottom-3")}>
        {frames.length > 1 && at >= 0 && (
          <>
            <button className="tool-btn size-7 cursor-pointer" aria-label="Previous direction" title="Previous  ←" onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <span className="w-9 text-center tabular-nums text-muted-foreground">
              {at + 1} / {frames.length}
            </span>
            <button className="tool-btn size-7 cursor-pointer" aria-label="Next direction" title="Next  →" onClick={() => step(1)}>
              <ChevronRight />
            </button>
            <span className="mx-0.5 h-4 w-px bg-divider" />
          </>
        )}
        <button className="tool-btn size-7 cursor-pointer" aria-label="Reload" title="Reload" onClick={() => setView(session, (view) => ({ reloads: { ...view.reloads, [f.id]: (view.reloads[f.id] ?? 0) + 1 } }))}>
          <Reload />
        </button>
      </div>
      <div ref={page} data-device={play.device} className="play-spot play-page">
        {play.pick && (
          <div
            className="pointer-events-auto absolute inset-0 cursor-crosshair"
            onPointerMove={(e) => void pickAt(e).then(setHover)}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => {
              const how = e.shiftKey ? "add" : "replace";
              void pickAt(e).then((hit) => {
                pickOnly(session, hit ? { frame: f.id, name: hit.name, selector: hit.selector } : { frame: f.id, name: f.name, selector: "" }, how);
                setMinichat(session, { size: "card" });
              });
            }}
          />
        )}
        {play.pick && hover && (
          <div className="board-place outline-hover" data-x={hover.rect[0]} data-y={hover.rect[1]} data-w={hover.rect[2]} data-h={hover.rect[3]}>
            <span className="outline-size">{hover.name}</span>
          </div>
        )}
      </div>
    </div>
  );
}
