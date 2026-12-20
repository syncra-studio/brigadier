// Play: a frame's page grows out of the canvas to fill the tab, to click through at a device's size.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { OVERLAYS } from "../components/composer/decision-parts";
import { Segmented } from "../components/segmented";
import { ArrowLeft, Cursor, Reload } from "../icons";
import { pickOnly, setMinichat, setView, useBoard, useSession, useView, viewOf, type Device } from "./board";
import { FramePage } from "./frame";
import { chainAt, pageName, type Spot } from "./page";

export function PlayLayer({ from, onLeaving, onGone }: { from: DOMRect | null; onLeaving: () => void; onGone: () => void }) {
  const session = useSession();
  const play = useView((view) => view.play)!;
  const f = useBoard((board) => board?.frames.find((each) => each.id === play.frame) ?? null);
  const layer = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Spot | null>(null);
  const leaving = useRef(false);
  const change = (next: Partial<NonNullable<typeof play>>) => setView(session, (view) => ({ play: view.play && { ...view.play, ...next } }));

  const morph = (reverse: boolean) => {
    const box = page.current;
    const host = layer.current;
    if (!box || !host || !from) return Promise.resolve();
    const to = box.getBoundingClientRect();
    const k = from.width / to.width;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const clipBottom = Math.max(0, to.height - from.height / k);
    const small = { transform: `translate(${dx}px, ${dy}px) scale(${k})`, clipPath: `inset(0 0 ${clipBottom}px 0 round ${8 / k}px)` };
    const big = { transform: "none", clipPath: "inset(0 0 0 0 round 0px)" };
    const a = box.animate(reverse ? [big, small] : [small, big], { duration: 500, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" });
    host.querySelectorAll<HTMLElement>("[data-play-fade]").forEach((el) =>
      el.animate([{ opacity: reverse ? 1 : 0 }, { opacity: reverse ? 0 : 1 }], { duration: 300, delay: reverse ? 0 : 200, easing: "ease-out", fill: "both" }),
    );
    return a.finished.then(() => undefined);
  };
  useLayoutEffect(() => {
    void morph(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const leave = async () => {
    if (leaving.current) return;
    leaving.current = true;
    if (viewOf(session).play?.device !== "desktop") change({ device: "desktop" });
    await new Promise((done) => requestAnimationFrame(done));
    onLeaving();
    await morph(true);
    onGone();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Hidden tabs must not react to Escape, and open popovers/menus/dialogs or the minichat take it first.
      if (!layer.current?.checkVisibility() || layer.current.closest("[inert]")) return;
      if (document.querySelector(OVERLAYS)) return;
      if ((e.target instanceof Element && e.target.closest("[data-minichat]")) || document.activeElement?.closest("[data-minichat]")) return;
      e.stopPropagation();
      if (viewOf(session).play?.pick) change({ pick: false });
      else void leave();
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
  return (
    <div ref={layer} className="absolute inset-0 z-20 flex flex-col">
      <div data-play-fade className="absolute inset-0 bg-mockup-stage" />
      <div data-play-fade className="@container relative z-10 flex h-11 shrink-0 items-center gap-2 border-b border-divider bg-background px-3">
        <Button size="sm" variant="ghost" aria-label="Back to canvas" className="shrink-0" onClick={() => void leave()}>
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
        <Button size="icon-sm" variant="ghost" aria-label="Reload" className="shrink-0" onClick={() => change({ key: play.key + 1 })}>
          <Reload />
        </Button>
        <Button size="sm" variant={play.pick ? "secondary" : "ghost"} aria-label="Pick" className="shrink-0" onClick={() => change({ pick: !play.pick })}>
          <Cursor />
          <span className="@max-lg:hidden">Pick</span>
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={page} data-device={play.device} className="play-page relative mx-auto h-full overflow-hidden bg-background">
          <FramePage frame={f} name={pageName(session, f.id, true)} reload={play.key} />
          {play.pick && (
            <div
              className="absolute inset-0 z-30 cursor-crosshair"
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
            <div className="board-place outline-hover z-30" data-x={hover.rect[0]} data-y={hover.rect[1]} data-w={hover.rect[2]} data-h={hover.rect[3]}>
              <span className="outline-size">{hover.name}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
