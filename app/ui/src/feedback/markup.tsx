import { useEffect, useRef, useState, type PointerEvent } from "react";
import { arrowHead, boxOf, finishMark, markTools, redact, type Mark, type Point, type Tool } from "../../../shared/feedback";
import { Button } from "../components/button";
import { ArrowUpRight, Pencil, X } from "../icons";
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
export function Markup({ shot, marks, add, undo }: { shot: Snapshot; marks: Mark[]; add: (m: Mark) => void; undo: () => void }) {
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
  const hints = {
    Point: "Click an element or drag to select an area.",
    Arrow: "Drag from the tail to the point of the arrow.",
    Box: "Drag around the part you want to highlight.",
    Note: "Tap the screenshot where your note belongs.",
    Hide: "Drag over anything you want to hide.",
  };
  return (
    <>
      <div className="figure">
        <div className="capture interactive">
          <canvas
            ref={canvas}
            width={shot.width}
            height={shot.height}
            aria-label="Window screenshot"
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
          {pending && (
            <form
              className="note-form"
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
      <div className="tools" role="toolbar" aria-label="Screenshot markup">
        {markTools.map((t) => (
          <Button variant="ghost" size="sm" aria-pressed={tool === t} key={t} onClick={() => choose(t)}>
            {t === "Arrow" ? <ArrowUpRight /> : t === "Note" ? <Pencil /> : t === "Point" ? <span aria-hidden>⌖</span> : null}
            {t}
          </Button>
        ))}
        <Button variant="ghost" size="sm" disabled={!marks.length} onClick={undo}>
          Undo
        </Button>
      </div>
      <p className="hint">{hints[tool]}</p>
    </>
  );
}
