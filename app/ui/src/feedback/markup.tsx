import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { arrowHead, boxOf, finishMark, markTools, redact, type Mark, type Point, type Tool } from "../../../shared/feedback";
import { Button } from "../components/button";
import { Segmented } from "../components/segmented";
import { ArrowUpRight, Cursor, EyeOff, StickyNote, Undo, X } from "../icons";
import { loadImage, type Snapshot } from "./snapshot";

function paint(canvas: HTMLCanvasElement, image: HTMLImageElement, marks: Mark[]) {
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const colors = getComputedStyle(document.documentElement);
  const tone = (name: string) => colors.getPropertyValue("--color-" + name).trim();
  const scale = Math.max(1, canvas.width / 800);
  ctx.lineWidth = 2.5 * scale;
  for (const m of marks) {
    const r = boxOf(m);
    ctx.strokeStyle = tone("link");
    ctx.setLineDash([]);
    if (m.tool === "Hide") {
      ctx.fillStyle = tone("background");
      ctx.fillRect(r.x, r.y, r.width, r.height);
    } else if (m.tool === "Arrow") {
      const [a, b] = arrowHead(m, 12 * scale);
      ctx.beginPath();
      ctx.moveTo(m.start.x, m.start.y);
      ctx.lineTo(m.end.x, m.end.y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(m.end.x, m.end.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    } else if (m.tool === "Note") {
      const label = redact(m.label || "");
      ctx.font = `600 ${14 * scale}px system-ui`;
      const w = Math.min(canvas.width, ctx.measureText(label).width + 20 * scale),
        x = Math.min(r.x, canvas.width - w),
        y = Math.min(r.y, canvas.height - 30 * scale);
      ctx.fillStyle = tone("mockup-pin");
      ctx.beginPath();
      ctx.roundRect(x, y, w, 30 * scale, 6 * scale);
      ctx.fill();
      ctx.fillStyle = tone("primary");
      ctx.fillText(label, x + 10 * scale, y + 20 * scale, w - 20 * scale);
    } else {
      if (m.tool === "Point") ctx.setLineDash([6 * scale, 3 * scale]);
      ctx.strokeRect(r.x, r.y, r.width, r.height);
    }
  }
}
export async function pngOf(shot: Snapshot, marks: Mark[]) {
  const canvas = document.createElement("canvas");
  canvas.width = shot.width;
  canvas.height = shot.height;
  paint(canvas, await loadImage(shot.image), marks);
  return canvas.toDataURL("image/png");
}
const ICONS: Partial<Record<Tool, ReactNode>> = { Point: <Cursor />, Arrow: <ArrowUpRight />, Note: <StickyNote />, Hide: <EyeOff /> };
const HINTS: Record<Tool, string> = {
  Point: "Click a part of the window, or drag around it.",
  Arrow: "Drag from the tail to the point of the arrow.",
  Box: "Drag around the part you want to show.",
  Note: "Click where your note belongs.",
  Hide: "Drag over anything you want to hide.",
};

/** The screenshot opened from its chip, in the bar: the tools on top, the marks drawn over it. */
export function Markup({ shot, marks, add, undo, done }: { shot: Snapshot; marks: Mark[]; add: (m: Mark) => void; undo: () => void; done: () => void }) {
  const [tool, choose] = useState<Tool>("Point"),
    [draft, setDraft] = useState<Mark | null>(null);
  const [pending, setPending] = useState<Point | null>(null),
    [note, setNote] = useState("");
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    void loadImage(shot.image).then((i) => {
      if (active) setImage(i);
    });
    return () => {
      active = false;
    };
  }, [shot]);
  useEffect(() => {
    if (canvas.current && image) paint(canvas.current, image, draft ? [...marks, draft] : marks);
  }, [marks, draft, image]);
  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(shot.width, ((e.clientX - r.left) * shot.width) / r.width)),
      y: Math.max(0, Math.min(shot.height, ((e.clientY - r.top) * shot.height) / r.height)),
    };
  };
  const finish = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!draft) return;
    const end = point(e);
    setDraft(null);
    if (tool === "Note") {
      setPending(end);
      setNote("");
      return;
    }
    const mark = finishMark(draft, end, shot.targets);
    if (mark) add(mark);
  };
  return (
    <div className="flex flex-col">
      <div className="flex h-12 items-center gap-2 px-3">
        <Segmented
          label="Screenshot markup"
          value={tool}
          onChange={choose}
          options={markTools.map((t) => ({ value: t, label: <span className="flex items-center gap-1 svg:size-icon-sm">{ICONS[t]}{t}</span> }))}
        />
        <Button size="sm" variant="ghost" disabled={!marks.length} onClick={undo}>
          <Undo />
          Undo
        </Button>
        <span className="ms-2 truncate text-xs text-muted-foreground">{HINTS[tool]}</span>
        <Button size="sm" variant="outline" className="ms-auto" onClick={done}>
          Done
        </Button>
      </div>
      <div className="feedback-shot relative overflow-hidden rounded-surface">
        <canvas
          ref={canvas}
          width={shot.width}
          height={shot.height}
          aria-label="Window screenshot"
          className="block h-auto w-full cursor-crosshair"
          onPointerDown={(e) => {
            if (pending) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const p = point(e);
            setDraft({ tool, start: p, end: p });
          }}
          onPointerMove={(e) => {
            if (draft) setDraft({ ...draft, end: point(e) });
          }}
          onPointerUp={finish}
          onPointerCancel={() => setDraft(null)}
        />
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-surface ring-1 ring-border ring-inset" />
        {pending && (
          <form
            className="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-surface bg-popover p-1.5 ps-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (note.trim()) {
                add({ tool: "Note", start: pending, end: pending, label: redact(note.trim()) });
                setPending(null);
              }
            }}
          >
            <input
              autoFocus
              maxLength={68}
              aria-label="Screenshot note"
              placeholder="Add a short note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            <Button size="sm" type="submit" disabled={!note.trim()}>
              Add note
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Cancel note" onClick={() => setPending(null)}>
              <X />
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
