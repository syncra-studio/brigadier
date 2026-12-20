// Play: a frame's own live page fills the tab, to click through at a device's size; the dark edge around it, Back or
// Escape puts it back on the canvas at once.
import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { OVERLAYS } from "../components/composer/decision-parts";
import { Segmented } from "../components/segmented";
import { ArrowLeft, Cursor, Reload } from "../icons";
import { pickOnly, setMinichat, setView, useBoard, useSession, useView, viewOf, type Device } from "./board";
import { closePlay } from "./frame";
import { chainAt, type Spot } from "./page";

export function PlayLayer() {
  const session = useSession();
  const play = useView((view) => view.play)!;
  const f = useBoard((board) => board?.frames.find((each) => each.id === play.frame) ?? null);
  const layer = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Spot | null>(null);
  const change = (next: Partial<NonNullable<typeof play>>) => setView(session, (view) => ({ play: view.play && { ...view.play, ...next } }));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Hidden tabs must not react to Escape, and open popovers/menus/dialogs or the minichat take it first.
      if (!layer.current?.checkVisibility() || layer.current.closest("[inert]")) return;
      if (document.querySelector(OVERLAYS)) return;
      if ((e.target instanceof Element && e.target.closest("[data-minichat]")) || document.activeElement?.closest("[data-minichat]")) return;
      e.stopPropagation();
      if (viewOf(session).play?.pick) change({ pick: false });
      else closePlay(session);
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
  // The page itself is the canvas's own frame, set in this place (theme's .play-spot): only the chrome is here.
  return (
    <div ref={layer} className="play-layer pointer-events-none absolute inset-0 z-20">
      <div className="@container pointer-events-auto flex h-11 items-center gap-2 border-b border-divider bg-background px-3">
        <Button size="sm" variant="ghost" aria-label="Back to canvas" className="shrink-0" onClick={() => closePlay(session)}>
          <ArrowLeft />
          <span className="@max-xl:hidden">Back to canvas</span>
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{f.name}</span>
        <Segmented<Device>
          label="Device"
          value={play.device}
          onChange={(device) => change({ device })}
          options={[
            { value: "desktop", label: "Desktop" },
            { value: "tablet", label: "Tablet" },
            { value: "phone", label: "Phone" },
          ]}
          fill
          className="w-auto! shrink-0"
        />
        <Button size="icon-sm" variant="ghost" aria-label="Reload" className="shrink-0" onClick={() => setView(session, (view) => ({ reloads: { ...view.reloads, [f.id]: (view.reloads[f.id] ?? 0) + 1 } }))}>
          <Reload />
        </Button>
        <Button size="sm" variant={play.pick ? "secondary" : "ghost"} aria-label="Pick" className="shrink-0" onClick={() => change({ pick: !play.pick })}>
          <Cursor />
          <span className="@max-lg:hidden">Pick</span>
        </Button>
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
