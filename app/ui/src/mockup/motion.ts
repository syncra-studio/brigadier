// The agents' work as the canvas shows it, from what really happens: a frame's page changes and its agent's cursor flies
// there with a write flash; the step Rust pushed shows as "Generating: <step>", unless it's already the line by the cursor; a look shows as a read scan.
import type { Board, BoardFrame, BoardPin } from "../../../shared/mockup";
import { boardOf, onBoards, setView, viewOf, type Chip } from "./board";
import { cam, cursorOf, flash, wipe, type Rect } from "./engine";
import { seenRect, watchPage, type Spot } from "./page";

/** A frame's thing in world places: its page's rect moved by the frame's place. */
export function worldRect(session: string, chip: Pick<Chip, "frame" | "selector">): Rect | null {
  const f = boardOf(session)?.frames.find((each) => each.id === chip.frame);
  if (!f) return null;
  if (!chip.selector) return { x: f.x, y: f.y, w: f.w, h: f.h };
  const r = seenRect(session, chip);
  return r ? { x: f.x + r[0], y: f.y + r[1], w: r[2], h: r[3] } : null;
}
/** A pin's point in world places. */
export function pinPoint(board: Board, pin: Pick<BoardPin, "frame" | "x" | "y">) {
  const f = board.frames.find((each) => each.id === pin.frame);
  return f ? { x: f.x + pin.x, y: f.y + pin.y } : null;
}

/** Where a cursor rests on a thing: a little in from its top-left, as a hand would. */
const spot = (r: Rect) => ({ x: r.x + Math.min(r.w * 0.3, 90), y: r.y + Math.min(r.h * 0.45, 30) });
/** The rightmost place a cursor rests on a frame with its name and line still inside it, at this zoom. */
const rightmost = (f: BoardFrame) => f.x + Math.max(48, f.w - 290 / cam.z);
/** A page's rect kept inside its frame, at least `min` tall. */
function inside(r: Rect, f: BoardFrame, min = 0): Rect {
  const x = Math.max(8, Math.min(r.x, f.w - 48));
  const y = Math.max(8, Math.min(r.y, f.h - Math.max(min, 48)));
  return { x, y, w: Math.max(40, Math.min(r.x + r.w, f.w - 8) - x), h: Math.max(min, Math.min(r.y + r.h, f.h - 8) - y) };
}
const frameRect = (f: BoardFrame): Rect => ({ x: f.x, y: f.y, w: f.w, h: f.h });

type Followed = {
  url: string;
  step: string | null;
  close: (() => void) | null;
  /** What changed since the step began, in the page's places, and the lowest point drawn yet. */
  since: Rect | null;
  lowest: number;
  lookedAt: number | null;
  at: number;
  changedAt: number;
  /** When its drawer's hand last flew and flashed: once a flash is done, the next may start. */
  shownAt: number;
};

/** Follows a session's board while its canvas shows; returns the stop. */
export function follow(session: string, wanted: (frame: string) => string[]): () => void {
  let alive = true;
  const frames = new Map<string, Followed>();
  const pins = new Map<number, BoardPin["state"]>();
  const working = new Set<string>();
  let first = true;

  const frameOf = (id: string) => boardOf(session)?.frames.find((f) => f.id === id) ?? null;
  // Who draws into a frame's page: its designer or builder, not the reviewer looking at it.
  const drawer = (board: Board, frame: string) =>
    board.agents.find((a) => a.frame === frame && a.state === "working" && a.role !== "reviewer") ?? null;

  const changed = (frame: BoardFrame, seen: Followed, spots: Spot[]) => {
    seen.changedAt = Date.now();
    const board = boardOf(session);
    const agent = board && drawer(board, frame.id);
    for (const { rect } of spots) {
      const [x, y, w, h] = rect;
      if (y > frame.h || x > frame.w || y + h < 0) continue;
      seen.lowest = Math.max(seen.lowest, Math.min(frame.h, y + h));
      seen.since = seen.since ? union(seen.since, { x, y, w, h }) : { x, y, w, h };
    }
    if (!agent || !spots.length || Date.now() - seen.shownAt < 900) return;
    seen.shownAt = Date.now();
    // The deepest last change is where the hand was; up to two more flash with it, none inside another.
    const shown: Rect[] = [];
    for (const { rect } of [...spots].reverse()) {
      const [x, y, w, h] = rect;
      if (shown.length < 3 && !shown.some((r) => x < r.x + r.w && r.x < x + w && y < r.y + r.h && r.y < y + h)) shown.push({ x, y, w, h });
    }
    const last = inside(shown[0], frame);
    const target = { x: frame.x + last.x, y: frame.y + last.y, w: last.w, h: last.h };
    const cursor = cursorOf(agent.id);
    const to = spot(target);
    void cursor.moveTo(Math.min(to.x, rightmost(frame)), to.y).then(() => cursor.squish());
    for (const { x, y, w, h } of shown) {
      const f = () => frameOf(frame.id) ?? frame;
      void flash(() => ({ x: f().x + x, y: f().y + y, w, h }), agent.color, "write", () => frameRect(f()));
    }
  };

  // A new page, or one written again: its server is asked afresh, and a drawing step's box moves to it.
  const retry = (frame: string) => {
    if (viewOf(session).gone[frame]) setView(session, (view) => ({ gone: { ...view.gone, [frame]: false } }));
  };
  const start = (frame: BoardFrame) => {
    frames.get(frame.id)?.close?.();
    retry(frame.id);
    const was = frames.get(frame.id);
    const seen: Followed = { url: frame.url, step: null, close: null, since: null, lowest: was?.lowest ?? 0, lookedAt: frame.lookedAt ?? null, at: frame.at, changedAt: 0, shownAt: was?.shownAt ?? 0 };
    frames.set(frame.id, seen);
    if (!frame.url) return;
    watchPage(
      session,
      frame.id,
      () => wanted(frame.id),
      ({ changed: spots, gone, broken }) => {
        if (viewOf(session).gone[frame.id] !== gone) setView(session, (view) => ({ gone: { ...view.gone, [frame.id]: gone } }));
        if (!!viewOf(session).broken[frame.id] !== broken) setView(session, (view) => ({ broken: { ...view.broken, [frame.id]: broken } }));
        const now = frameOf(frame.id);
        if (now && spots.length) changed(now, seen, spots);
      },
      () => alive && frames.get(frame.id) === seen && frameOf(frame.id)?.url === seen.url,
    );
  };

  const update = () => {
    const board = boardOf(session);
    if (!board || !alive) return;
    for (const frame of board.frames) {
      let seen = frames.get(frame.id);
      // Every frame is followed from the start; its page is watched once it has one.
      if (!seen || seen.url !== frame.url) start(frame);
      seen = frames.get(frame.id);
      if (!seen) continue;
      const agent = drawer(board, frame.id);
      // The step being drawn: a dashed box where it's going, the changes since it began or the room below what's drawn.
      const step = frame.state === "drawing" ? (frame.step ?? null) : null;
      if (step !== seen.step) {
        seen.close?.();
        seen.close = null;
        seen.step = step;
        seen.since = null;
        if (step && agent) {
          const mine = seen;
          seen.close = wipe(() => {
            const f = frameOf(frame.id) ?? frame;
            const r = inside(mine.since ?? { x: 40, y: mine.lowest + 24, w: f.w - 80, h: 140 }, f, 64);
            return { x: f.x + r.x, y: f.y + r.y, w: r.w, h: r.h };
          }, agent.color, step === agent.line ? undefined : step, () => frameRect(frameOf(frame.id) ?? frame)).close;
        }
      }
      // A look: the agent reads the page.
      if ((frame.lookedAt ?? null) !== seen.lookedAt) {
        seen.lookedAt = frame.lookedAt ?? null;
        const looker = board.agents.find((a) => a.frame === frame.id && a.state === "working");
        if (looker && !first && seen.lookedAt !== null) {
          const cursor = cursorOf(looker.id);
          void cursor.moveTo(frame.x + frame.w * 0.3, frame.y + 60);
          void flash(() => worldRect(session, { frame: frame.id, selector: "" }) ?? frame, looker.color, "read", () => frameRect(frameOf(frame.id) ?? frame));
        }
      }
      // A page without hot reload: changed on disk, but it drew nothing since, so it's loaded again.
      if (frame.at !== seen.at) {
        seen.at = frame.at;
        retry(frame.id);
        const asked = Date.now();
        setTimeout(() => {
          if (alive && seen.changedAt < asked) setView(session, (view) => ({ reloads: { ...view.reloads, [frame.id]: (view.reloads[frame.id] ?? 0) + 1 } }));
        }, 1200);
      }
    }
    // Cursors come with their agents' work and go 5s after it ends.
    for (const agent of board.agents) {
      const on = agent.state === "working";
      const cursor = cursorOf(agent.id);
      if (on && !working.has(agent.id)) {
        const f = board.frames.find((each) => each.id === agent.frame);
        if (f) cursor.show(f.x + Math.min(f.w * 0.3, 240), f.y + 96);
      }
      if (!on && (working.has(agent.id) || cursor.active)) cursor.end();
      if (on) working.add(agent.id);
      else working.delete(agent.id);
    }
    // A finding marked, or a fix begun: the reviewer or the builder goes to its pin.
    for (const pin of board.pins) {
      const was = pins.get(pin.n);
      pins.set(pin.n, pin.state);
      if (first || was === pin.state) continue;
      const role = was === undefined && pin.kind === "finding" ? "reviewer" : pin.state === "working" ? (pin.kind === "finding" ? "builder" : "designer") : null;
      const agent = role && board.agents.find((a) => a.role === role && (role !== "designer" || a.frame === pin.frame));
      const at = pinPoint(board, pin);
      if (!agent || !at) continue;
      const cursor = cursorOf(agent.id);
      if (!cursor.active) cursor.show(at.x - 200, at.y - 120);
      void cursor.moveTo(at.x - 10, at.y).then(() => cursor.squish());
    }
    first = false;
  };

  // While nothing new shows on a frame, its drawer's hand still works over where it draws next.
  const roam = setInterval(() => {
    const board = boardOf(session);
    if (!board) return;
    for (const frame of board.frames) {
      const seen = frames.get(frame.id);
      const agent = frame.state === "drawing" && drawer(board, frame.id);
      if (!agent || !seen || Date.now() - seen.changedAt < 2500) continue;
      const y = Math.min(frame.h - 96, Math.max(64, seen.lowest + 40 + Math.random() * 160));
      void cursorOf(agent.id).moveTo(frame.x + 48 + Math.random() * (rightmost(frame) - frame.x - 48), frame.y + y);
    }
  }, 2600);

  update();
  const off = onBoards(update);
  return () => {
    alive = false;
    clearInterval(roam);
    off();
    for (const seen of frames.values()) seen.close?.();
  };
}

const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
