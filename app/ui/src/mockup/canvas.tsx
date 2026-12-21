// The Mockups tab: an endless canvas with the board's frames as live pages, the floating chrome, pins, and play.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Board, BoardFrame } from "../../../shared/mockup";
import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { Comment, Cursor, Expand, HandRaised, Minus, Plus } from "../icons";
import { BoardSession, boardOf, canvasOf, pickEl, setView, useBoard, useSession, useView, viewOf, wholeFrame, type Chip } from "./board";
import {
  animateCam,
  attach,
  cam,
  camFor,
  clearEffects,
  clientToWorld,
  cursorOf,
  detach,
  onCam,
  onTick,
  panBy,
  placeOf,
  put,
  stageEl,
  startLoop,
  startMomentum,
  stopMomentum,
  zoomAt,
  type Cam,
  type Rect,
} from "./engine";
import { FeaturePill } from "./feature-pill";
import { canPlay, closePlay, FrameView, openPlay } from "./frame";
import { Minichat } from "./minichat";
import { follow, worldRect } from "./motion";
import { chainAt, pickSpot, type Spot } from "./page";
import { PlayLayer } from "./play";

/** Where the last fit put each canvas's camera: while it's still there, a new window size fits again. */
const homes = new Map<string, Cam>();
/** Every frame in view, labels too, the directions not chosen as well; `pick`: the chosen one and its build, as Build this flies there. */
export function fit(board: Board | null, animate = true, pick = false) {
  if (!board?.frames.length) return;
  const chosen = pick ? board.frames.find((f) => f.id === board.picked) : undefined;
  const frames = chosen ? [chosen, ...board.frames.filter((f) => f.kind === "built")] : board.frames;
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y)) - 60;
  const w = Math.max(...frames.map((f) => f.x + f.w)) - x;
  const h = Math.max(...frames.map((f) => f.y + f.h)) - y;
  const home = chosen ? camFor({ x, y, w, h }, 40, 1) : camFor({ x, y, w, h });
  homes.set(canvasOf(board.session), home);
  animateCam(home, animate ? (chosen ? 600 : 220) : 1);
}
function zoomTo100() {
  const r = stageEl()!.getBoundingClientRect();
  const c = clientToWorld(r.left + r.width / 2, r.top + r.height / 2);
  animateCam({ z: 1, x: r.width / 2 - c.x, y: r.height / 2 - c.y }, 220);
}
/** Everything selected, in view. */
function zoomToSelection(session: string) {
  const rects = viewOf(session).selection.flatMap((chip) => worldRect(session, chip) ?? []);
  if (!rects.length) return;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const w = Math.max(...rects.map((r) => r.x + r.w)) - x;
  const h = Math.max(...rects.map((r) => r.y + r.h)) - y;
  animateCam(camFor({ x, y, w, h }, 60, 1), 220);
}
/** In or out a step, around the stage's centre. */
function zoomBy(factor: number) {
  const r = stageEl()!.getBoundingClientRect();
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
  const size = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      onTick(() => {
        const r = rect();
        if (!r) return put(box.current, { o: 0 });
        put(box.current, { ...placeOf(r), o: 1 });
        if (size.current && !label) size.current.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
      }),
    [rect, label],
  );
  return (
    <div ref={box} className={cx("board-place", kind === "hover" ? "outline-hover" : "outline-selected")} data-o={0}>
      <span ref={size} className="outline-size">
        {label}
      </span>
    </div>
  );
}
function ChipOutline({ chip, kind }: { chip: Chip; kind: "hover" | "selected" }) {
  const session = useSession();
  const [rect] = useState(() => () => worldRect(session, chip));
  return <Outline rect={rect} kind={kind} />;
}

// ---------- cursors ----------
function Cursors() {
  const agents = useBoard((board) => board?.agents);
  return (
    <>
      {agents?.map((a) => (
        <div key={a.id} ref={(el) => cursorOf(a.id).bind(el)} className="agent-cursor" data-group-color={a.color}>
          <svg width="20" height="22" viewBox="0 0 20 22" aria-hidden>
            <path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z" />
          </svg>
          <span className="agent-pill">
            {a.model ? `${a.name} · ${a.model}` : a.name}
          </span>
          {a.state === "working" && a.line && (
            <span className="agent-line">
              <span className="shimmer">{a.line}</span>
            </span>
          )}
        </div>
      ))}
    </>
  );
}

/** Pointer travel before a Hand press becomes a pan, ignoring click jitter. */
const DRAG_PX = 5;

// ---------- chrome ----------
function ToolRail() {
  const session = useSession();
  const tool = useView((view) => view.tool);
  const item = (id: typeof tool, icon: ReactNode, label: string, key: string) => (
    <button key={id} aria-label={label} title={`${label}  ${key}`} onClick={() => setView(session, { tool: id })} className={cx("tool-btn cursor-pointer", tool === id && "tool-on")}>
      {icon}
    </button>
  );
  return (
    <div data-tools className="canvas-chrome start-3 top-1/2 flex -translate-y-1/2 flex-col gap-1 p-1" onPointerDown={(e) => e.stopPropagation()}>
      {item("select", <Cursor />, "Select", "V")}
      {item("hand", <HandRaised />, "Hand", "H")}
      {item("comment", <Comment />, "Comment", "C")}
    </div>
  );
}
function ZoomPill() {
  const session = useSession();
  const [z, setZ] = useState(cam.z);
  useEffect(() => onCam(() => setZ(cam.z)), []);
  return (
    <div className="canvas-chrome end-3 bottom-3 flex items-center gap-0.5 p-1 text-xs" onPointerDown={(e) => e.stopPropagation()}>
      <button className="tool-btn size-7 cursor-pointer" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
        <Minus />
      </button>
      <button className="w-11 cursor-pointer text-center tabular-nums text-muted-foreground hover:text-foreground" title="100%  ⌘0" onClick={zoomTo100}>
        {Math.round(z * 100)}%
      </button>
      <button className="tool-btn size-7 cursor-pointer" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
        <Plus />
      </button>
      <span className="mx-0.5 h-4 w-px bg-divider" />
      <button className="tool-btn size-7 cursor-pointer" aria-label="Fit" title="Fit  ⇧1" onClick={() => fit(boardOf(session))}>
        <Expand />
      </button>
    </div>
  );
}

// ---------- the tab ----------
export function MockupsTab({ session, active }: { session: string; active: boolean }) {
  return (
    <BoardSession.Provider value={session}>
      <Canvas active={active} />
    </BoardSession.Provider>
  );
}

function Canvas({ active }: { active: boolean }) {
  const session = useSession();
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const canvas = useBoard(() => canvasOf(session));
  const ids = useBoard((board) => board?.frames.map((f) => f.id).join(",") ?? "");
  const tool = useView((view) => view.tool);
  const selection = useView((view) => view.selection);
  const hoverChip = useView((view) => view.hover);
  const play = useView((view) => view.play);
  const [hover, setHover] = useState<{ chip: Chip; rect: Rect } | null>(null);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Latest pointer over the stage and sequence id for async hover lookups, so ⌘ updates the outline live and stale asks drop.
  const hoverSeq = useRef(0);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  // The last press that picked: a second one on the same spot at once is a double click's, which steps outward instead.
  const pressed = useRef({ at: 0, x: 0, y: 0 });
  const fitted = useRef(false);
  const spaceRef = useRef(false);
  spaceRef.current = space;
  const cancelPan = useRef<(() => void) | null>(null);
  const wheelMoved = useRef(false);

  // Only the shown board owns the camera and the motion loop.
  useLayoutEffect(() => {
    if (!active) return;
    fitted.current = !attach(canvas, stage.current, world.current, overlay.current);
    startLoop();
    // The pages' changes move the agents' cursors; what's picked or pinned keeps its place fresh.
    const stop = follow(session, (frame) => {
      const view = viewOf(session);
      const chips = [...view.selection, view.hover, ...(boardOf(session)?.pins.map((pin) => pin.el) ?? [])];
      return [...new Set(chips.filter((chip) => chip?.frame === frame && chip.selector).map((chip) => chip!.selector))];
    });
    return () => {
      cancelPan.current?.();
      stop();
      clearEffects();
      detach(canvas);
    };
  }, [canvas, session, active]);
  // First shown, it fits the frames once there are some; reopened, the camera is where it was left.
  useEffect(() => {
    if (!active || fitted.current || !ids) return;
    fitted.current = true;
    fit(boardOf(session), false);
  }, [ids, canvas, session, active]);
  useEffect(() => {
    if (!active) return;
    const seen = new ResizeObserver(() => {
      const home = homes.get(canvas);
      if (home && Math.hypot(cam.x - home.x, cam.y - home.y) < 1 && Math.abs(cam.z / home.z - 1) < 0.001) fit(boardOf(session), false);
    });
    seen.observe(stage.current!);
    return () => seen.disconnect();
  }, [canvas, session, active]);
  // Build this: the camera flies to the pick and its build; what's selected stays so.
  const chosen = useBoard((board) => board?.picked ?? "");
  const shownPick = useRef({ canvas, chosen });
  useEffect(() => {
    const was = shownPick.current;
    if (!active || (was.canvas === canvas && was.chosen === chosen)) return;
    shownPick.current = { canvas, chosen };
    // Another feature shown isn't a pick.
    if (was.canvas === canvas) fit(boardOf(session), true, true);
  }, [chosen, canvas, session, active]);
  // Wheel: pan; pinch or ⌘ zooms to the pointer.
  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest("[data-scrolls]")) return;
      e.preventDefault();
      if (viewOf(session).play) return;
      stopMomentum();
      wheelMoved.current = true;
      const r = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp((-e.deltaY * unit) / 100));
      else panBy(-e.deltaX * unit, -e.deltaY * unit);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [session]);

  const clearHover = () => ((hoverSeq.current++, (pointer.current = null)), setHover(null));
  const refreshHover = (cx: number, cy: number, wider: boolean) => {
    const seq = ++hoverSeq.current;
    const hit = frameAt(boardOf(session), cx, cy);
    if (!hit) return setHover(null);
    void chainOf(session, hit).then((chain) => {
      if (seq !== hoverSeq.current) return;
      const spot = pickSpot(chain, viewOf(session).selection[0], hit.frame.id, wider);
      const f = hit.frame;
      setHover({ chip: chipOf(f, spot), rect: spot ? { x: f.x + spot.rect[0], y: f.y + spot.rect[1], w: spot.rect[2], h: spot.rect[3] } : { x: f.x, y: f.y, w: f.w, h: f.h } });
    });
  };
  // Keys, while this tab shows.
  useEffect(() => {
    if (!active) return;
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement).closest?.("input, textarea, [contenteditable], [data-minichat]");
    const rehover = (wider: boolean) => {
      const at = pointer.current;
      const view = viewOf(session);
      if (at && !spaceRef.current && view.tool === "select" && !view.play) refreshHover(at.x, at.y, wider);
    };
    const down = (e: KeyboardEvent) => {
      const view = viewOf(session);
      if (view.play) return;
      if (e.key === "Meta" || e.key === "Control") rehover(true);
      if (e.key === " " && !typing(e)) {
        e.preventDefault();
        setSpace(true);
      }
      if (typing(e)) return;
      if (e.shiftKey && (e.code === "Digit1" || e.key === "!")) fit(boardOf(session));
      else if (e.shiftKey && (e.code === "Digit2" || e.key === "@")) zoomToSelection(session);
      else if (["=", "+", "-", "_"].includes(e.key)) {
        if (e.metaKey || e.ctrlKey) e.preventDefault(); // With ⌘ it would zoom the whole window.
        zoomBy(e.key === "=" || e.key === "+" ? 1.25 : 1 / 1.25);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        zoomTo100();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        const first = view.selection[0];
        if (first) openPlay(session, first.frame);
      } else if (e.key === "Escape") {
        setView(session, { compare: null, draft: null });
        pickEl(session, null, "drop");
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "v") setView(session, { tool: "select" });
        if (key === "h") setView(session, { tool: "hand" });
        if (key === "c") setView(session, { tool: "comment" });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === " ") setSpace(false);
      if (e.key === "Meta" || e.key === "Control") rehover(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => (window.removeEventListener("keydown", down), window.removeEventListener("keyup", up));
  }, [active, session]);

  const pan = space || tool === "hand";
  const handOpen = tool === "hand" && !space && !dragging;
  const panFrom = (e: React.PointerEvent) => {
    cancelPan.current?.();
    wheelMoved.current = false;
    const el = e.currentTarget;
    const id = e.pointerId;
    const mayOpen = tool === "hand" && !space && e.button === 0;
    const target = e.target as Element;
    const downTitle = mayOpen ? target.closest("[data-frame-title]")?.getAttribute("data-frame-title") ?? null : null;
    const downHit = mayOpen && !downTitle && !target.closest(".frame-fail") ? frameAt(boardOf(session), e.clientX, e.clientY) : null;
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
      if (moved) {
        if (performance.now() - last.t < 60) startMomentum(v.x, v.y);
        return;
      }
      if (wheelMoved.current || (!downTitle && !downHit) || spaceRef.current) return;
      const board = boardOf(session);
      const view = viewOf(session);
      if (view.tool !== "hand" || view.play) return;
      const at = document.elementFromPoint(u.clientX, u.clientY);
      if (downTitle) {
        if (at?.closest("[data-frame-title]")?.getAttribute("data-frame-title") !== downTitle) return;
        const frame = board?.frames.find((f) => f.id === downTitle);
        if (frame && canPlay(board, view.broken, frame)) openPlay(session, frame.id);
        return;
      }
      if (at?.closest(".frame-fail")) return;
      const hit = frameAt(board, u.clientX, u.clientY);
      if (hit && hit.frame.id === downHit!.frame.id && canPlay(board, view.broken, hit.frame)) openPlay(session, hit.frame.id);
    };
    const cancel = (c: PointerEvent) => {
      if (c.pointerId !== id) return;
      cleanup();
    };
    cancelPan.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    // In play the stage's only part to press is the dark stage around the page: back to the canvas, unless a menu is open.
    if (play) {
      if (e.button === 0 && !(e.target as Element).closest(".frame-box") && !document.querySelector(OVERLAYS)) closePlay(session);
      return;
    }
    stopMomentum();
    if (pan || e.button === 1) return panFrom(e);
    const hit = frameAt(boardOf(session), e.clientX, e.clientY);
    const wider = e.metaKey || e.ctrlKey;
    if (tool === "comment") {
      if (!hit) return;
      const [x, y] = hit.at;
      setView(session, { compare: null, draft: { frame: hit.frame.id, x, y, el: null } });
      void chainOf(session, hit).then((chain) => {
        const el = pickSpot(chain, undefined, hit.frame.id, wider);
        const draft = viewOf(session).draft;
        if (el && draft?.x === x && draft.y === y) setView(session, { draft: { ...draft, el: chipOf(hit.frame, el) } });
      });
      return;
    }
    if (!hit) {
      setView(session, { compare: null });
      pickEl(session, null, "drop");
      return;
    }
    const was = pressed.current;
    pressed.current = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    if (!wider && e.timeStamp - was.at < 500 && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 5) return;
    void chainOf(session, hit).then((chain) => {
      const spot = pickSpot(chain, viewOf(session).selection[0], hit.frame.id, wider);
      // Every click adds its chip; Shift keeps the others selected too.
      pickEl(session, chipOf(hit.frame, spot), "add", e.shiftKey);
      if (wider && pointer.current) refreshHover(pointer.current.x, pointer.current.y, true);
    });
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== "select" || pan || play || e.metaKey || e.ctrlKey) return;
    const hit = frameAt(boardOf(session), e.clientX, e.clientY);
    const sel = viewOf(session).selection[0];
    if (!hit || !sel || sel.frame !== hit.frame.id || !sel.selector) return;
    void chainOf(session, hit).then((chain) => {
      const next = pickSpot(chain, sel, hit.frame.id, true);
      pickEl(session, chipOf(hit.frame, next), "replace");
    });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (pan || dragging || tool !== "select" || play) return clearHover();
    pointer.current = { x: e.clientX, y: e.clientY };
    refreshHover(e.clientX, e.clientY, e.metaKey || e.ctrlKey);
  };
  const picked = (chip: Chip) => selection.some((each) => each.frame === chip.frame && each.selector === chip.selector);

  return (
    <div className="play-spot absolute inset-0 overflow-clip">
      <div
        ref={stage}
        className={cx(
          "board-stage absolute inset-0 bg-mockup-stage",
          play ? "cursor-zoom-out" : pan ? (dragging ? "cursor-grabbing" : "cursor-grab") : tool === "comment" && "cursor-crosshair",
        )}
        data-playing={!!play || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={clearHover}
        onDoubleClick={onDoubleClick}
      >
        <div ref={world} className="board-world">
          {ids
            .split(",")
            .filter(Boolean)
            .map((id) => (
              <FrameView key={id} id={id} handOpen={handOpen} />
            ))}
        </div>
        <div ref={overlay} className="pointer-events-none absolute inset-0 overflow-clip">
          {hover && !picked(hover.chip) && <Outline key={`${hover.rect.x},${hover.rect.y},${hover.rect.w},${hover.rect.h}`} rect={() => hover.rect} kind="hover" />}
          {hoverChip && <ChipOutline key={`h:${hoverChip.frame}:${hoverChip.selector}`} chip={hoverChip} kind="hover" />}
          {selection.map((chip) => (
            <ChipOutline key={`${chip.frame}:${chip.selector}`} chip={chip} kind="selected" />
          ))}
          <Cursors />
        </div>
        {!play && <ToolRail />}
        <ZoomPill />
      </div>
      {!play && <FeaturePill />}
      {play && <PlayLayer key={play.frame} />}
      {!play && <Minichat active={active} />}
    </div>
  );
}
