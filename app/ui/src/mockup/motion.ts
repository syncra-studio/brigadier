// Follows each frame's live page while its canvas shows: detects gone/broken servers and keeps picked element rects
// fresh. FramePage owns in-place reload on disk/version updates (`frame.at`) so every change reloads once.
import type { BoardFrame } from "../../../shared/mockup";
import { boardOf, onBoards, setView, viewOf, type Chip } from "./board";
import type { Rect } from "./engine";
import { seenRect, watchPage } from "./page";

/** A frame's thing in world places: its page's rect moved by the frame's place. */
export function worldRect(session: string, chip: Pick<Chip, "frame" | "selector">, feature?: number): Rect | null {
  const f = boardOf(session, feature)?.frames.find((each) => each.id === chip.frame);
  if (!f) return null;
  if (!chip.selector) return { x: f.x, y: f.y, w: f.w, h: f.h };
  const r = seenRect(session, chip);
  return r ? { x: f.x + r[0], y: f.y + r[1], w: r[2], h: r[3] } : null;
}

type Followed = { url: string; at: number };

/** Follows one feature's frames while its canvas shows; returns the stop. */
export function follow(session: string, feature: number | undefined, wanted: (frame: string) => string[]): () => void {
  let alive = true;
  const frames = new Map<string, Followed>();
  const frameOf = (id: string) => boardOf(session, feature)?.frames.find((f) => f.id === id) ?? null;

  const clearGone = (frame: string) => {
    if (viewOf(session).gone[frame]) setView(session, (view) => ({ gone: { ...view.gone, [frame]: false } }));
  };

  const start = (frame: BoardFrame) => {
    clearGone(frame.id);
    const seen: Followed = { url: frame.url, at: frame.at };
    frames.set(frame.id, seen);
    if (!frame.url) return;
    watchPage(
      session,
      frame.id,
      () => wanted(frame.id),
      ({ gone, broken }) => {
        if (viewOf(session).gone[frame.id] !== gone) setView(session, (view) => ({ gone: { ...view.gone, [frame.id]: gone } }));
        if (!!viewOf(session).broken[frame.id] !== broken) setView(session, (view) => ({ broken: { ...view.broken, [frame.id]: broken } }));
      },
      () => alive && frames.get(frame.id) === seen && frameOf(frame.id)?.url === seen.url,
    );
  };

  const update = () => {
    const board = boardOf(session, feature);
    if (!board || !alive) return;
    for (const frame of board.frames) {
      const seen = frames.get(frame.id);
      if (!seen || seen.url !== frame.url) {
        start(frame);
      } else if (frame.at !== seen.at) {
        seen.at = frame.at;
        clearGone(frame.id);
      }
    }
  };

  update();
  const off = onBoards(update);
  return () => {
    alive = false;
    off();
  };
}
