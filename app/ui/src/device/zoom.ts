import { createContext, type RefObject, useContext, useState } from "react";

import { bodyAt, type Shape } from "./frame";
import type { Place, Zoom } from "./tab";
import { pipFits, sizePip, useViews } from "./views";

const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3];

/**
 * A PiP's width as drawn (places.tsx): while dragged, or narrowed beside the one across, it isn't its saved width;
 * and narrowed, the most it may be drawn at.
 */
/** `bar`: where its buttons go, beside it or, with no room either side, inside it; `bubble`, shrunk to one, `toBubble` shrinks or opens it. */
export const PipWidth = createContext<{ width: number; most?: number; bar?: "before" | "after" | "inside"; bubble?: boolean; toBubble?: (bubble: boolean) => void } | undefined>(undefined);

/**
 * A view's zoom (tab.tsx): the screen's width at Point accurate, in device points, from its native pixels over their
 * scale (shape.rs) as DeviceFrame turns it, and the steps in and out. In a PiP, Point and Pixel accurate size the PiP
 * itself, kept as its width as a drag's is, and only where that fits the chat's area (`fits`); one drawn at another
 * width since (resized, being resized, or narrowed), or with no room for it now, shows at Fit.
 */
export function useZoom(shape: Shape | undefined, turns: number, place: Place, device: string | undefined, canvas: RefObject<HTMLCanvasElement | null>) {
  const [zoom, setZoom] = useState<Zoom>("fit");
  const { views } = useViews();
  const pixels = shape?.pixels;
  const physical = pixels && shape.scale ? (turns % 2 ? pixels.h : pixels.w) / shape.scale : undefined;
  // The whole body's size with its screen at Point or Pixel accurate.
  const accurate = (to: Zoom) => ((to === 1 || to === "pixel") && physical && shape ? bodyAt(shape, turns, physical * (to === "pixel" ? (shape.scale ?? 1) / devicePixelRatio : 1)) : undefined);
  const drawn = useContext(PipWidth);
  const fits = (to: 1 | "pixel") => pipFits(canvas.current, accurate(to)) && (accurate(to)?.w ?? 0) <= (drawn?.most ?? Infinity);
  const width = drawn?.width ?? views.pips.find((each) => each.device === device)?.width;
  const shown = place !== "pip" || ((zoom === 1 || zoom === "pixel") && Math.round(accurate(zoom)?.w ?? 0) === Math.round(width ?? 0) && fits(zoom)) ? zoom : "fit";
  const zoomTo = (to: Zoom | "in" | "out") => {
    if (place === "pip") {
      const box = (to === 1 || to === "pixel") && fits(to) ? accurate(to) : undefined;
      return void (box && device && (setZoom(to as 1 | "pixel"), sizePip(device, box.w)));
    }
    if (to !== "in" && to !== "out") return setZoom(to);
    // From fit, the steps start at the size the frame shows now.
    const frame = canvas.current?.parentElement?.parentElement;
    const now = typeof zoom === "number" ? zoom : zoom === "pixel" ? (shape?.scale ?? 1) / devicePixelRatio : frame && physical ? frame.getBoundingClientRect().width / physical : 1;
    const next = to === "in" ? STEPS.find((step) => step > now + 0.01) : STEPS.findLast((step) => step < now - 0.01);
    if (next) setZoom(next);
  };
  return { zoom: shown, physical, zoomTo, fits };
}
