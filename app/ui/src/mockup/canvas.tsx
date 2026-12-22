// A Mockups tab for one app area (board feature): endless canvas with live interactive frames, pan/zoom/momentum,
// Point mode with plain-word names, full screen per drawing, and the shared session mini chat.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { featureId } from "../../../shared/board";
import type { Board, BoardFrame } from "../../../shared/mockup";
import { Banner } from "../browser/toolbar-parts";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { DrawBoundary } from "../components/thread/error-state";
import { useDaemonStatus, useThreadStatus } from "../daemon";
import { Expand, Grid, Minus, Plus, SidebarSpinner } from "../icons";
import { pressOf } from "../shortcuts";
import { BoardFeature, BoardSession, boardOf, canvasOf, pickEl, setView, useBoard, useFeature, useSession, useView, viewOf, wholeFrame, type Chip } from "./board";
import { animateCam, attach, cam, camFor, clientToWorld, detach, onCam, onTick, panBy, placeOf, put, stageEl, startLoop, startMomentum, stopMomentum, toScreen, zoomAt, type Cam, type Rect } from "./engine";
import { FrameView } from "./frame";
import { Minichat } from "./minichat";
import { follow, worldRect } from "./motion";
import { chainAt, leaveAllPages, onPageEscape, pageName, pickSpot, touchPage, type Spot } from "./page";
import { FullScreenLayer } from "./play";

/** Where the last fit put each canvas's camera: while it's still there, a new window size fits again. */
const homes = new Map<string, Cam>();

/** Fits every frame of this area's board in view, headers included. */
export function fit(board: Board | null, animate = true, feature?: number) {
  if (!board?.frames.length) return;
  const frames = board.frames;
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y)) - 56;
  const w = Math.max(...frames.map((f) => f.x + f.w)) - x;
  const h = Math.max(...frames.map((f) => f.y + f.h)) - y;
  const home = camFor({ x, y, w, h });
  homes.set(canvasOf(board.session, feature ?? featureId(board)), home);
  animateCam(home, animate ? 220 : 1);
}

function zoomTo100() {
  const r = stageEl()?.getBoundingClientRect();
  if (!r) return;
  const c = clientToWorld(r.left + r.width / 2, r.top + r.height / 2);
  animateCam({ z: 1, x: r.width / 2 - c.x, y: r.height / 2 - c.y }, 220);
}

function zoomToSelection(session: string, feature?: number) {
  const rects = viewOf(session).selection.flatMap((chip) => worldRect(session, chip, feature) ?? []);
  if (!rects.length) return;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const w = Math.max(...rects.map((r) => r.x + r.w)) - x;
  const h = Math.max(...rects.map((r) => r.y + r.h)) - y;
  animateCam(camFor({ x, y, w, h }, 60, 1), 220);
}

function zoomBy(factor: number) {
  const r = stageEl()?.getBoundingClientRect();
  if (!r) return;
  zoomAt(r.width / 2, r.height / 2, factor);
}

// ---------- picking ----------
type Hit = { frame: BoardFrame; at: [number, number] };
function frameAt(board: Board | null, cx: number, cy: number): Hit | null {
  const w = clientToWorld(cx, cy);
  const f = board?.frames.findLast((each) => w.x >= each.x && w.x <= each.x + each.w && w.y >= each.y && w.y <= each.y + each.h);
  return f ? { frame: f, at: [w.x - f.x, w.y - f.y] } : null;
}

/** The named things under a point, innermost first, without the page's own full-size wrappers. */
async function chainOf(session: string, hit: Hit): Promise<Spot[]> {
  const chain = await chainAt(session, hit.frame.id, hit.at);
  return chain.filter(({ rect: [, , w, h] }) => w * h < hit.frame.w * hit.frame.h * 0.9);
}

const chipOf = (frame: BoardFrame, spot: Spot | undefined): Chip => (spot ? { frame: frame.id, name: spot.name, selector: spot.selector } : wholeFrame(frame));

// ---------- outlines ----------
function Outline({ rect, kind, label }: { rect: () => Rect | null; kind: "hover" | "selected"; label?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      onTick(() => {
        const r = rect();
        if (!r) return put(box.current, { o: 0 });
        put(box.current, { ...placeOf(r), o: 1 });
      }),
    [rect],
  );
  return (
    <div ref={box} className={cx("board-place", kind === "hover" ? "outline-hover" : "outline-selected")} data-o={0}>
      {label && <span className="outline-size">{label}</span>}
    </div>
  );
}

function ChipOutline({ chip, kind }: { chip: Chip; kind: "hover" | "selected" }) {
  const session = useSession();
  const feature = useFeature();
  const [rect] = useState(() => () => worldRect(session, chip, feature));
  return <Outline rect={rect} kind={kind} label={kind === "hover" ? chip.name : undefined} />;
}

/** Pointer travel before a press becomes a pan, ignoring click jitter. */
const DRAG_PX = 5;

function ZoomPill() {
  const session = useSession();
  const feature = useFeature();
  const [z, setZ] = useState(cam.z);
  useEffect(() => onCam(() => setZ(cam.z)), []);
  return (
    <div className="canvas-chrome end-3 bottom-3 flex items-center gap-0.5 p-1 text-xs" onPointerDown={(e) => e.stopPropagation()}>
      <button className="tool-btn size-7 cursor-pointer" aria-label="Zoom out" title={`Zoom out  ${pressOf("CmdOrCtrl+-")}`} onClick={() => zoomBy(1 / 1.25)}>
        <Minus />
      </button>
      <button className="w-11 cursor-pointer text-center text-muted-foreground tabular-nums hover:text-foreground" title={`100%  ${pressOf("CmdOrCtrl+0")}`} onClick={zoomTo100}>
        {Math.round(z * 100)}%
      </button>
      <button className="tool-btn size-7 cursor-pointer" aria-label="Zoom in" title={`Zoom in  ${pressOf("CmdOrCtrl+=")}`} onClick={() => zoomBy(1.25)}>
        <Plus />
      </button>
      <span className="mx-0.5 h-4 w-px bg-divider" />
      <button className="tool-btn size-7 cursor-pointer" aria-label="Fit" title={`Fit  ${pressOf("Shift+1")}`} onClick={() => fit(boardOf(session, feature), true, feature)}>
        <Expand />
      </button>
    </div>
  );
}

// ---------- the tab ----------
export function MockupsTab({ session, feature, active }: { session: string; feature?: number; active: boolean }) {
  return (
    <DrawBoundary key={`${session}:${feature ?? ""}`} summary="This board couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
      <BoardSession.Provider value={session}>
        <BoardFeature.Provider value={feature}>
          <Canvas active={active} />
        </BoardFeature.Provider>
      </BoardSession.Provider>
    </DrawBoundary>
  );
}

function Canvas({ active }: { active: boolean }) {
  const session = useSession();
  const feature = useFeature();
  const offline = useDaemonStatus().daemon === null;
  const threadStatus = useThreadStatus();
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const board = useBoard((each) => each);
  const fid = board ? featureId(board) : (feature ?? 0);
  const canvas = canvasOf(session, fid);
  const ids = board?.frames.map((f) => f.id).join(",") ?? "";
  const tool = useView((view) => view.tool);
  const selection = useView((view) => view.selection);
  const hoverChip = useView((view) => view.hover);
  const full = useView((view) => view.full[fid] ?? null);
  const [hover, setHover] = useState<{ chip: Chip; rect: Rect } | null>(null);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const hoverSeq = useRef(0);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const fitted = useRef(false);
  const spaceRef = useRef(false);
  spaceRef.current = space;
  const cancelPan = useRef<(() => void) | null>(null);

  // Only the shown area's canvas owns the camera and the rAF loop.
  useLayoutEffect(() => {
    if (!active) return;
    fitted.current = !attach(canvas, stage.current, world.current, overlay.current);
    startLoop();
    const stop = follow(session, feature, (frame) => {
      const view = viewOf(session);
      const chips = [...view.selection, view.hover];
      return [...new Set(chips.filter((chip) => chip?.frame === frame && chip.selector).map((chip) => chip!.selector))];
    });
    return () => {
      cancelPan.current?.();
      stop();
      detach(canvas);
    };
  }, [canvas, session, feature, active]);

  // First shown, fit the frames once there are some; reopened, keep where the camera was left.
  useEffect(() => {
    if (!active || fitted.current || !ids) return;
    fitted.current = true;
    fit(boardOf(session, feature), false, feature);
  }, [ids, canvas, session, feature, active]);

  // Keep fitted when resizing if the user hasn't moved off the home camera.
  useEffect(() => {
    if (!active || !stage.current) return;
    const seen = new ResizeObserver(() => {
      const home = homes.get(canvas);
      if (home && Math.hypot(cam.x - home.x, cam.y - home.y) < 1 && Math.abs(cam.z / home.z - 1) < 0.001) fit(boardOf(session, feature), false, feature);
    });
    seen.observe(stage.current);
    return () => seen.disconnect();
  }, [canvas, session, feature, active]);

  // Wheel on empty canvas or while Hand/Point/Space: pan; pinch or ⌘ zooms to the pointer.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest("[data-scrolls]")) return;
      e.preventDefault();
      if (viewOf(session).full[fid]) return;
      stopMomentum();
      const r = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp((-e.deltaY * unit) / 100));
      else panBy(-e.deltaX * unit, -e.deltaY * unit);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [session, fid]);

  // Wheel, pinch and focus forwarded from live iframes on this canvas (main's browser/mockupBoard.ts).
  useEffect(() => {
    if (!active) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data;
      if (!data || typeof data !== "object") return;
      const kind = (data as { brigadierBoard?: unknown }).brigadierBoard;
      if (kind !== "wheel" && kind !== "focus") return;
      const frames = [...(stage.current?.querySelectorAll("iframe") ?? [])];
      const iframe = frames.find((each) => each.contentWindow === e.source);
      if (!iframe) return;
      const b = boardOf(session, feature);
      const frame = b?.frames.find((each) => pageName(session, each.id) === iframe.name);
      if (!frame) return;
      if (kind === "focus") {
        touchPage(iframe.name);
        setView(session, (view) => (view.focused[fid] === frame.id ? {} : { focused: { ...view.focused, [fid]: frame.id } }));
        return;
      }
      if (viewOf(session).full[fid]) return;
      const { dx, dy, mode, zoom, x, y } = data as { dx: number; dy: number; mode: number; zoom: boolean; x: number; y: number };
      if (![dx, dy, x, y].every(Number.isFinite)) return;
      stopMomentum();
      const unit = mode === 1 ? 16 : 1;
      if (zoom) {
        const pt = toScreen(frame.x + x, frame.y + y);
        zoomAt(pt.x, pt.y, Math.exp((-dy * unit) / 100));
      } else {
        panBy(-dx * unit, -dy * unit);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [active, session, feature, fid]);

  // Escape inside a live drawing on the canvas leaves it; clicking outside any iframe leaves it too.
  useEffect(() => {
    if (!active || full) return;
    const leave = () => {
      const at = document.activeElement;
      // Only a live drawing in use is left: any other click moves no focus.
      if (!viewOf(session).focused[fid] && at?.tagName !== "IFRAME") return;
      if (at instanceof HTMLIFrameElement) at.blur();
      window.focus();
      setView(session, (view) => ({ focused: { ...view.focused, [fid]: null } }));
      leaveAllPages();
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('[aria-label="Point"]') && viewOf(session).tool !== "point") leave();
    };
    const offEsc = onPageEscape(leave);
    window.addEventListener("pointerdown", onDown, true);
    return () => (offEsc?.(), window.removeEventListener("pointerdown", onDown, true));
  }, [active, full, session, fid]);

  const clearHover = () => ((hoverSeq.current++, (pointer.current = null)), setHover(null));
  const refreshHover = (cx: number, cy: number, wider: boolean) => {
    const seq = ++hoverSeq.current;
    const hit = frameAt(boardOf(session, feature), cx, cy);
    if (!hit) return setHover(null);
    void chainOf(session, hit).then((chain) => {
      if (seq !== hoverSeq.current) return;
      const spot = pickSpot(chain, viewOf(session).selection[0], hit.frame.id, wider);
      const f = hit.frame;
      setHover({ chip: chipOf(f, spot), rect: spot ? { x: f.x + spot.rect[0], y: f.y + spot.rect[1], w: spot.rect[2], h: spot.rect[3] } : { x: f.x, y: f.y, w: f.w, h: f.h } });
    });
  };

  // Keys while this area's tab shows.
  useEffect(() => {
    if (!active) return;
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement).closest?.("input, textarea, [contenteditable], [data-minichat]");
    const rehover = (wider: boolean) => {
      const at = pointer.current;
      const view = viewOf(session);
      if (at && !spaceRef.current && view.tool === "point" && !view.full[fid]) refreshHover(at.x, at.y, wider);
    };
    const down = (e: KeyboardEvent) => {
      const view = viewOf(session);
      const inFull = !!view.full[fid];
      if (!inFull && (e.key === "Meta" || e.key === "Control")) rehover(true);
      if (!inFull && e.key === " " && !typing(e)) {
        e.preventDefault();
        setSpace(true);
      }
      if (typing(e)) return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "p") return void setView(session, (now) => ({ tool: now.tool === "point" ? "live" : "point" }));
        if (!inFull && key === "h") return void setView(session, (now) => ({ tool: now.tool === "hand" ? "live" : "hand" }));
      }
      if (inFull) return;
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (e.code === "Digit1" || e.key === "!")) fit(boardOf(session, feature), true, feature);
      else if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (e.code === "Digit2" || e.key === "@")) zoomToSelection(session, feature);
      else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "0" || e.code === "Digit0")) {
        e.preventDefault();
        zoomTo100();
      } else if (!e.altKey && ["=", "+", "-", "_"].includes(e.key)) {
        if (e.metaKey || e.ctrlKey) e.preventDefault();
        zoomBy(e.key === "=" || e.key === "+" ? 1.25 : 1 / 1.25);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === " ") setSpace(false);
      if (e.key === "Meta" || e.key === "Control") rehover(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => (window.removeEventListener("keydown", down), window.removeEventListener("keyup", up));
  }, [active, session, feature, fid]);

  const pan = space || tool === "hand";
  const interactive = tool === "live" && !space && !dragging;

  const panFrom = (e: React.PointerEvent) => {
    cancelPan.current?.();
    const el = e.currentTarget;
    const id = e.pointerId;
    const start = { x: e.clientX, y: e.clientY };
    el.setPointerCapture(id);
    let moved = false;
    let last = { x: e.clientX, y: e.clientY, t: performance.now() };
    let v = { x: 0, y: 0 };
    const cleanup = () => {
      cancelPan.current = null;
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      if (!moved) {
        if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_PX) return;
        moved = true;
        setDragging(true);
      }
      const now = performance.now();
      const dt = Math.max(1, now - last.t);
      const dx = m.clientX - last.x;
      const dy = m.clientY - last.y;
      v = { x: v.x * 0.6 + (dx / dt) * 0.4, y: v.y * 0.6 + (dy / dt) * 0.4 };
      last = { x: m.clientX, y: m.clientY, t: now };
      panBy(dx, dy);
    };
    const up = (u: PointerEvent) => {
      if (u.pointerId !== id) return;
      cleanup();
      if (moved && performance.now() - last.t < 60) startMomentum(v.x, v.y);
    };
    const cancel = (c: PointerEvent) => {
      if (c.pointerId === id) cleanup();
    };
    cancelPan.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (full) return;
    stopMomentum();
    if (pan || e.button === 1) return panFrom(e);
    const hit = frameAt(boardOf(session, feature), e.clientX, e.clientY);
    // Point mode: click adds a chip and turns Point off; Shift keeps Point on to add more. Never moves the view.
    if (tool === "point") {
      if (!hit) return panFrom(e);
      const wider = e.metaKey || e.ctrlKey;
      const keepOpen = e.shiftKey;
      void chainOf(session, hit).then((chain) => {
        const spot = pickSpot(chain, viewOf(session).selection[0], hit.frame.id, wider);
        pickEl(session, chipOf(hit.frame, spot), "add", keepOpen);
        if (!keepOpen) {
          clearHover();
          setView(session, { tool: "live" });
        } else if (wider && pointer.current) {
          refreshHover(pointer.current.x, pointer.current.y, true);
        }
      });
      return;
    }
    // Live mode: clicking empty canvas leaves any focused drawing; dragging empty canvas pans too.
    if (!hit) {
      (document.activeElement as HTMLElement | null)?.blur();
      setView(session, (view) => (view.focused[fid] ? { focused: { ...view.focused, [fid]: null } } : {}));
      return panFrom(e);
    }
    // Dragging over a non-live frame (drawing / failed / broken) still pans cleanly.
    panFrom(e);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (pan || dragging || tool !== "point" || full) return clearHover();
    pointer.current = { x: e.clientX, y: e.clientY };
    refreshHover(e.clientX, e.clientY, e.metaKey || e.ctrlKey);
  };

  const picked = (chip: Chip) => selection.some((each) => each.frame === chip.frame && each.selector === chip.selector);
  const frameIds = ids.split(",").filter(Boolean);
  const loading = !board && threadStatus === `${session}\0loading`;
  const failedLoad = !board && (threadStatus === `${session}\0error` || threadStatus === `${session}\0missing`);

  return (
    <div className="play-spot absolute inset-0 overflow-clip">
      <div
        ref={stage}
        className={cx(
          "board-stage absolute inset-0 bg-mockup-stage",
          full ? "cursor-default" : pan ? (dragging ? "cursor-grabbing" : "cursor-grab") : tool === "point" && "cursor-crosshair",
        )}
        data-playing={!!full || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={clearHover}
      >
        <div ref={world} className="board-world">
          {frameIds.map((id) => (
            <FrameView key={id} id={id} interactive={interactive} offline={offline} />
          ))}
        </div>
        <div ref={overlay} className="pointer-events-none absolute inset-0 overflow-clip">
          {hover && !picked(hover.chip) && <Outline key={`${hover.rect.x},${hover.rect.y},${hover.rect.w},${hover.rect.h}`} rect={() => hover.rect} kind="hover" label={hover.chip.name} />}
          {hoverChip && board?.frames.some((f) => f.id === hoverChip.frame) && <ChipOutline key={`h:${hoverChip.frame}:${hoverChip.selector}`} chip={hoverChip} kind="hover" />}
          {selection
            .filter((chip) => board?.frames.some((f) => f.id === chip.frame))
            .map((chip) => (
              <ChipOutline key={`${chip.frame}:${chip.selector}`} chip={chip} kind="selected" />
            ))}
        </div>
        {frameIds.length > 0 && <ZoomPill />}
      </div>

      {!full && offline && (
        <div className="pointer-events-auto absolute inset-x-0 top-0 z-10">
          <Banner text="Reconnecting to Brigadier… Changes are paused until it’s back." />
        </div>
      )}

      {!full && frameIds.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center pb-24">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <SidebarSpinner className="size-4 motion-safe:animate-row-spin" />
              <span>Loading mockups…</span>
            </div>
          ) : failedLoad ? (
            <EmptyState variant="centered" icon={Grid} title="Couldn’t load mockups" detail="Try again once Brigadier reconnects." />
          ) : (
            <EmptyState variant="centered" icon={Grid} title="No mockups yet" detail="Ask in the chat to draw a screen, and it will appear here." />
          )}
        </div>
      )}

      {full && <FullScreenLayer key={full} frameId={full} offline={offline} />}
      <Minichat active={active} full={!!full} />
    </div>
  );
}
