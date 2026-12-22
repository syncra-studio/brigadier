// Full screen per drawing: fills the tab at 1:1 under a quiet header (Back to board, drawing name, version arrows,
// Build controls), keeping the mini chat, Point and Build this right here. The frame's live iframe never reloads.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { featureId } from "../../../shared/board";
import { Banner } from "../browser/toolbar-parts";
import { Button } from "../components/button";
import { OVERLAYS } from "../components/composer/decision-parts";
import { TooltipIconButton } from "../components/icon-button";
import { ArrowLeft, Reload } from "../icons";
import { pressOf } from "../shortcuts";
import { wakePage } from "./acts";
import { pickEl, setView, useBoard, useFeature, useSession, useView, viewOf, wholeFrame, type Chip } from "./board";
import { BuildControls, VersionControls } from "./controls";
import { put, type Rect } from "./engine";
import { chainAt, leaveAllPages, onPageEscape, pickSpot, type Spot } from "./page";

type Wake = { kind: "waking" | "done" } | { kind: "failed"; why: string };

export function FullScreenLayer({ frameId, offline }: { frameId: string; offline: boolean }) {
  const session = useSession();
  const feature = useFeature();
  const board = useBoard((each) => each);
  const fid = board ? featureId(board) : (feature ?? 0);
  const f = board?.frames.find((each) => each.id === frameId) ?? null;
  const gone = useView((view) => !!view.gone[frameId]);
  const broken = useView((view) => !!view.broken[frameId]);
  const tool = useView((view) => view.tool);
  const layer = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const pointBox = useRef<HTMLDivElement>(null);
  const hoverSeq = useRef(0);
  const [hover, setHover] = useState<{ chip: Chip; rect: Rect } | null>(null);

  const exit = () => {
    setView(session, (view) => ({ full: { ...view.full, [fid]: null }, focused: { ...view.focused, [fid]: null } }));
    leaveAllPages();
  };

  const picture = !!f && (!f.url || gone);
  const [wakes, setWakes] = useState<Record<string, Wake | undefined>>({});
  const woken = wakes[frameId];
  const failed = !picture ? "" : woken?.kind === "failed" ? woken.why : woken?.kind === "done" ? "This page's dev server stopped again." : "";
  const note = (id: string, next?: Wake) => setWakes((all) => ({ ...all, [id]: next }));
  const wake = async (id: string) => {
    note(id, { kind: "waking" });
    const why = await wakePage(session, id);
    note(id, why ? { kind: "failed", why } : { kind: "done" });
  };
  useEffect(() => {
    if (picture && woken === undefined) void wake(frameId);
  }, [picture, woken, frameId]);

  const reload = () => {
    if (picture) return void (woken?.kind !== "waking" && wake(frameId));
    note(frameId);
    setView(session, (view) => ({ reloads: { ...view.reloads, [frameId]: (view.reloads[frameId] ?? 0) + 1 } }));
  };

  useLayoutEffect(() => {
    const room = layer.current?.parentElement;
    const bar = head.current;
    if (!room || !bar) return;
    put(room, { top: bar.offsetHeight, device: "desktop" });
    const watch = new ResizeObserver(([entry]) => put(room, { top: entry!.borderBoxSize[0]!.blockSize }));
    watch.observe(bar);
    return () => watch.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!f) exit();
  }, [f]);

  useEffect(() => {
    if (tool !== "point") setHover(null);
  }, [tool]);

  const heeds = () => !!layer.current?.checkVisibility() && !layer.current.closest("[inert]") && !document.querySelector(OVERLAYS);

  // Escape inside the full-screen iframe steps back: Point -> open chat -> exit full screen.
  useEffect(
    () =>
      onPageEscape(() => {
        if (!heeds()) return;
        const view = viewOf(session);
        if (view.tool === "point") setView(session, { tool: "live" });
        else if (view.chat) setView(session, { chat: false });
        else exit();
      }),
    [session, fid],
  );

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !heeds()) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === "r" || e.code === "KeyR")) {
        e.preventDefault();
        reload();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  if (!f) return null;

  const spotAt = async (clientX: number, clientY: number, wider: boolean): Promise<{ chip: Chip; rect: Rect } | null> => {
    const box = pointBox.current?.getBoundingClientRect();
    if (!box) return null;
    const at: [number, number] = [clientX - box.left, clientY - box.top];
    const chain = (await chainAt(session, f.id, at)).filter(({ rect: [, , w, h] }) => w * h < box.width * box.height * 0.9);
    const spot: Spot | undefined = pickSpot(chain, viewOf(session).selection[0], f.id, wider);
    const chip: Chip = spot ? { frame: f.id, name: spot.name, selector: spot.selector } : wholeFrame(f);
    const rect: Rect = spot ? { x: spot.rect[0], y: spot.rect[1], w: spot.rect[2], h: spot.rect[3] } : { x: 0, y: 0, w: box.width, h: box.height };
    return { chip, rect };
  };

  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 z-20">
      <div ref={head} className="pointer-events-auto bg-card">
        <div className="flex h-panel-header shrink-0 items-center justify-between gap-3 border-b border-border px-3">
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="soft" onClick={exit}>
              <ArrowLeft className="size-3.5" />
              Back to board
            </Button>
            {picture && (
              <TooltipIconButton tooltip="Reload" shortcut={pressOf("CmdOrCtrl+R")} size="icon-sm" onClick={reload}>
                <Reload />
              </TooltipIconButton>
            )}
          </div>

          <div className="flex min-w-0 items-center gap-2.5">
            <span className="truncate text-sm font-medium text-foreground">{f.name}</span>
            <VersionControls frame={f} offline={offline} />
            {f.state === "drawing" && <span className="shrink-0 text-xs text-muted-foreground">Drawing</span>}
          </div>

          <BuildControls frame={f} broken={broken} offline={offline} />
        </div>
        {picture && <Banner text={failed ? `${failed}${f.shot ? " This is its saved picture." : ""}` : "Starting this page…"} />}
        {offline && <Banner text="Reconnecting to Brigadier… Changes are paused until it’s back." />}
      </div>

      {tool === "point" && (
        <div
          ref={pointBox}
          className="full-point-overlay pointer-events-auto absolute inset-x-0 bottom-0 cursor-crosshair overflow-clip"
          onPointerMove={(e) => {
            const seq = ++hoverSeq.current;
            void spotAt(e.clientX, e.clientY, e.metaKey || e.ctrlKey).then((found) => {
              if (seq === hoverSeq.current) setHover(found);
            });
          }}
          onPointerLeave={() => {
            hoverSeq.current++;
            setHover(null);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const keepOpen = e.shiftKey;
            void spotAt(e.clientX, e.clientY, e.metaKey || e.ctrlKey).then((found) => {
              if (!found) return;
              pickEl(session, found.chip, "add", keepOpen);
              if (!keepOpen) {
                setHover(null);
                setView(session, { tool: "live" });
              }
            });
          }}
        >
          {hover && (
            <div
              className="board-place outline-hover"
              data-x={hover.rect.x}
              data-y={hover.rect.y}
              data-w={hover.rect.w}
              data-h={hover.rect.h}
              data-o={1}
            >
              <span className="outline-size">{hover.chip.name}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
