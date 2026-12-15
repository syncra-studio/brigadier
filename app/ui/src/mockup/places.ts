// Where the pins of a live mockup are as its page scrolls (main's browser/mockupPins.ts measures it).
import { useEffect, useRef, useState } from "react";

import type { MockupPin } from "./notes";

type Point = { x: number; y: number };
type Place = [x: number, y: number] | null;
/** What's at a point of a live mockup's frame, and where those things are now, in its page's pixels. */
export type AskPins = {
  (frame: string, ask: { at: [number, number]; settle?: boolean }): Promise<{ anchor: string; rest: Place } | null>;
  (frame: string, ask: { anchors: string[]; last: Place[] }): Promise<Place[] | null>;
};
/** The live page showing: its iframe's name, and the width it's laid out at. */
export type LiveFrame = { name: string; width: number };

/** What a pin dropped at `point` is on. `settle` waits for a page still loading, as its saved picture did. */
export async function anchorAt({ name, width }: LiveFrame, point: Point, settle?: boolean): Promise<Pick<MockupPin, "anchor" | "rest"> | null> {
  const on = await window.brigadierShell?.mockupPins?.(name, { at: [point.x * width, point.y * width], settle }).catch(() => null);
  return on ? { anchor: on.anchor, rest: on.rest && { x: on.rest[0] / width, y: on.rest[1] / width } } : null;
}

/** Each pin's place in the live page now, null out of sight; none is asked for without a live page or a pin. */
export function usePinPlaces(live: LiveFrame | null, own: readonly MockupPin[], onAnchor: (id: string, anchor: string) => void) {
  const [places, setPlaces] = useState<Readonly<Record<string, Point | null>>>({});
  const latest = useRef({ own, onAnchor });
  latest.current = { own, onAnchor };
  const name = live?.name;
  const width = live?.width ?? 0;
  const pins = own.map((pin) => `${pin.id}:${pin.anchor ? 1 : 0}`).join();

  useEffect(() => () => setPlaces({}), [name]);
  useEffect(() => {
    const ask = window.brigadierShell?.mockupPins;
    if (!name || !pins || !ask) return;
    let on = true;
    const pause = () => new Promise((later) => setTimeout(later, 250));
    // A pin dropped on a picture gets its element from the page it opens on, while the others are followed.
    void (async () => {
      for (let loose; on && (loose = latest.current.own.find((pin) => !pin.anchor)); await pause()) {
        const found = await anchorAt({ name, width }, loose, true);
        if (on && found) return latest.current.onAnchor(loose.id, found.anchor!);
      }
    })();
    void (async () => {
      const held = latest.current.own.flatMap(({ id, anchor }) => (anchor ? [{ id, anchor }] : []));
      let last: Place[] = [];
      while (on && held.length) {
        const now = await ask(name, { anchors: held.map((pin) => pin.anchor), last }).catch(() => null);
        if (!on) return;
        setPlaces(Object.fromEntries(held.map(({ id }, index) => [id, now?.[index] ? { x: now[index][0] / width, y: now[index][1] / width } : null])));
        last = now ?? [];
        if (!now) await pause();
      }
    })();
    return () => void (on = false);
  }, [name, width, pins]);

  /** A pin's place: the live page's, an unanchored pin's own, or the saved picture's. */
  const placeOf = (pin: MockupPin): Point | null => {
    if (!pin.anchor) return pin;
    if (live) return places[pin.id] ?? null;
    return pin.rest === undefined ? pin : pin.rest;
  };
  return { placeOf, seed: (id: string, point: Point) => setPlaces((now) => ({ ...now, [id]: point })) };
}
