import { useEffect, useRef, type PointerEvent } from "react";

import type { SimInput } from "../../../shared/device";
import { placed, unturn } from "./picture";

/*
 * Two fingers from one pointer, as serve-sim's view does: with Option held, the second finger mirrors the first about the
 * screen's centre, so dragging outward pinches out and round the centre twists; with Shift too at the press, both keep
 * their distance and move together (a two-finger pan). Two faint rings show where they are while Option is down, moved
 * on the DOM, so the view doesn't render at each pointer move. Each contact goes as `touches` (sim/live.rs).
 */

type Point = [number, number];
const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function useTwoFingers(send: (input: SimInput) => void, rot: () => number) {
  const rings = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  // The stroke under way: Shift's fixed offset from the first finger to the second, if it pans.
  const stroke = useRef<{ offset?: Point } | undefined>(undefined);
  const last = useRef<{ canvas: HTMLCanvasElement; x: number; y: number } | undefined>(undefined);

  const fingers = (canvas: HTMLCanvasElement, x: number, y: number): Point[] => {
    const at = placed(canvas);
    const [u, v] = [(x - at.left) / at.width, (y - at.top) / at.height];
    const offset = stroke.current?.offset;
    if (!offset) return [[clamp(u), clamp(v)], [1 - clamp(u), 1 - clamp(v)]];
    // Panning, the pair moves as one and stops where either finger meets an edge, so their distance holds.
    const fit = (n: number, d: number) => Math.min(1 - Math.max(0, d), Math.max(-Math.min(0, d), n));
    const one: Point = [fit(u, offset[0]), fit(v, offset[1])];
    return [one, [one[0] + offset[0], one[1] + offset[1]]];
  };
  const show = (canvas: HTMLCanvasElement, points?: Point[]) =>
    rings.forEach((ring, i) => {
      const [el, p] = [ring.current, points?.[i]];
      if (!el) return;
      el.hidden = !p;
      if (!p) return;
      const at = placed(canvas);
      el.dataset.x = String(at.left - at.box.left + p[0] * at.width);
      el.dataset.y = String(at.top - at.box.top + p[1] * at.height);
    });
  const touch = (points: Point[], down: boolean) =>
    send({
      touches: points.map(([u, v], id) => {
        const [x, y] = unturn(u, v, rot());
        return { id, x, y, down };
      }),
    });

  // Option pressed or let go over the screen shows or hides the rings where the pointer is.
  useEffect(() => {
    const alt = (event: KeyboardEvent) => {
      const was = last.current;
      if (event.key !== "Alt" || !was || stroke.current) return;
      show(was.canvas, event.type === "keydown" && was.canvas.matches(":hover") ? fingers(was.canvas, was.x, was.y) : undefined);
    };
    window.addEventListener("keydown", alt);
    window.addEventListener("keyup", alt);
    return () => (window.removeEventListener("keydown", alt), window.removeEventListener("keyup", alt));
  }, []);

  return {
    /** A press with Option starts two fingers; whether it did. */
    down(event: PointerEvent<HTMLCanvasElement>) {
      if (!event.altKey) return false;
      const canvas = event.currentTarget;
      stroke.current = {};
      const [one, two] = fingers(canvas, event.clientX, event.clientY);
      if (event.shiftKey) stroke.current.offset = [two![0] - one![0], two![1] - one![1]];
      touch([one!, two!], true);
      show(canvas, [one!, two!]);
      return true;
    },
    /** Moves the fingers of a stroke under way, or the rings while Option is held; whether it was two fingers'. */
    move(event: PointerEvent<HTMLCanvasElement>) {
      const canvas = event.currentTarget;
      last.current = { canvas, x: event.clientX, y: event.clientY };
      const points = fingers(canvas, event.clientX, event.clientY);
      if (!stroke.current) {
        show(canvas, event.altKey ? points : undefined);
        return false;
      }
      touch(points, true);
      show(canvas, points);
      return true;
    },
    /** Lifts both; whether a two-finger stroke was under way. */
    up(event: PointerEvent<HTMLCanvasElement>) {
      if (!stroke.current) return false;
      const canvas = event.currentTarget;
      touch(fingers(canvas, event.clientX, event.clientY), false);
      stroke.current = undefined;
      show(canvas, event.altKey ? fingers(canvas, event.clientX, event.clientY) : undefined);
      return true;
    },
    rings: rings.map((ring, i) => <div key={i} ref={ring} hidden className="brigadier-agent-press opacity-60" />),
  };
}
