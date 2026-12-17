import { useCallback, useRef, type RefObject } from "react";

import type { SimInput } from "../../../shared/device";
import { placed, unturn } from "./picture";

/** How far outside the screen a press still starts there, at its edge: a swipe in from the bezel (CSS pixels). */
const BEZEL = 24;
/** Chromium's EditContext (no types yet): the screen takes text as a text field does, input methods and dead keys too. */
type EditContext = EventTarget & { text: string; updateText(start: number, end: number, text: string): void; updateSelection(start: number, end: number): void };

type Press = (phase: "down" | "move" | "up", event: { clientX: number; clientY: number }) => void;

/**
 * The screen's own listeners, on its box (live.tsx): text, the wheel and presses from just outside it. Each calls what
 * the newest render passed.
 */
export function useScreenInput(send: (input: SimInput) => void, press: Press, pointing: boolean, shown: RefObject<{ rot: number }>, watch: RefObject<string | null>) {
  const latest = useRef({ send, press, pointing });
  latest.current = { send, press, pointing };
  return useCallback((box: HTMLDivElement | null) => {
    const view = box?.querySelector("canvas");
    if (!box || !view) return;
    const Edit = (window as unknown as { EditContext?: new () => EditContext }).EditContext;
    let composing = false;
    const edit = Edit && new Edit();
    const typed = (text: string) => {
      edit!.updateText(0, edit!.text.length, "");
      edit!.updateSelection(0, 0);
      if (text) latest.current.send({ text });
    };
    if (edit) {
      (view as unknown as { editContext: EditContext }).editContext = edit;
      edit.addEventListener("textupdate", (event) => composing || typed((event as unknown as { text: string }).text));
      edit.addEventListener("compositionstart", () => (composing = true));
      edit.addEventListener("compositionend", () => ((composing = false), typed(edit.text)));
    }
    // The wheel and two-finger scrolls drag a finger from the pointer, as Device Hub's and the emulator's windows do;
    // the Mac's own momentum carries it on, and it lifts as the scroll stops.
    // A notch's whole jump in one move reads as no drag at all, so the finger glides there over a few frames.
    let stroke: { u: number; v: number; to: [number, number]; at: number; tick: number } | undefined;
    const touch = (phase: "down" | "move" | "up", u: number, v: number) => {
      const [x, y] = unturn(u, v, shown.current.rot);
      latest.current.send({ press: { phase, x, y } });
    };
    const lift = () => {
      if (!stroke) return;
      clearInterval(stroke.tick);
      touch("up", stroke.u, stroke.v);
      stroke = undefined;
    };
    const glide = () => {
      if (!stroke) return;
      const [u, v] = stroke.to;
      const near = Math.abs(u - stroke.u) < 0.002 && Math.abs(v - stroke.v) < 0.002;
      if (!near || stroke.u !== u || stroke.v !== v) {
        [stroke.u, stroke.v] = near ? [u, v] : [stroke.u + (u - stroke.u) / 2, stroke.v + (v - stroke.v) / 2];
        touch("move", stroke.u, stroke.v);
      }
      // At the screen's edge the finger lifts, and the scroll goes on from the pointer again; else as the scroll stops.
      const edge = u <= 0.02 || u >= 0.98 || v <= 0.02 || v >= 0.98;
      if (near && (edge || Date.now() - stroke.at > 100)) lift();
    };
    const wheel = (event: WheelEvent) => {
      if (latest.current.pointing || event.ctrlKey || event.buttons) return;
      event.preventDefault();
      const at = placed(view);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? at.height : 1;
      const inner = (n: number) => Math.min(0.85, Math.max(0.15, n));
      if (!stroke) {
        const [u, v] = [inner((event.clientX - at.left) / at.width), inner((event.clientY - at.top) / at.height)];
        stroke = { u, v, to: [u, v], at: 0, tick: window.setInterval(glide, 16) };
        touch("down", u, v);
      }
      const keep = (n: number) => Math.min(0.98, Math.max(0.02, n));
      stroke.to = [keep(stroke.to[0] - (event.deltaX * unit) / at.width), keep(stroke.to[1] - (event.deltaY * unit) / at.height)];
      stroke.at = Date.now();
    };
    // A press just outside the screen starts at its edge, so a swipe in from the bezel is the device's edge swipe.
    const outside = (event: globalThis.PointerEvent) => {
      if (event.button !== 0 || event.target === view || latest.current.pointing || !watch.current) return;
      // Only the device's own bezel: not the PiP's handles, the Saved banner, nor the chat beside it.
      const on = event.target instanceof Element ? event.target : null;
      if (!on || !view.closest('[data-pane="device"]')?.contains(on) || on.closest("button, a, input, textarea, select, [role], [data-pip-drag], .capture-banner")) return;
      const at = placed(view);
      if (!at.width || !at.height) return;
      const near = (n: number, from: number, size: number) => n > from - BEZEL && n < from + size + BEZEL;
      if (!near(event.clientX, at.left, at.width) || !near(event.clientY, at.top, at.height)) return;
      event.preventDefault();
      lift();
      view.setPointerCapture(event.pointerId);
      view.focus({ preventScroll: true });
      latest.current.press("down", event);
    };
    box.addEventListener("wheel", wheel, { passive: false });
    view.addEventListener("pointerdown", lift);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      lift();
      box.removeEventListener("wheel", wheel);
      view.removeEventListener("pointerdown", lift);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, []);
}
