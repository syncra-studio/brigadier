// The user's Stop, drawn at once, for both apps: the open thread's running turn and its live rows read stopped till
// Rust's own end of the turn comes, or Rust refuses the Stop [D30, D693].
import type { Board } from "../mockup";
import { store } from "../store";
import type { Item, Session } from "../thread";

/** Whether a session's boards (`features`) are at work for it: its Stop stops them too. */
export const boardsAtWork = (all: readonly Board[]) => all.some((board) => board.agents.some((a) => a.state === "working" || a.state === "waiting") || board.frames.some((f) => f.state === "drawing"));

/** The Stop on its way: session `id`'s turn `turn`, stopped at `at`; `ended` once its thread has shown that end. Each app redraws its thread when it changes. */
export const stopping = store<{ id: string; turn: string; at: number; ended?: boolean } | null>(null);
let stopped: { from: Session; turn: string; view: Session } | null = null;

const stoppedOf = (held: Session, turn: string, at: number): Session => ({
  ...held,
  turns: held.turns.map((each) => (each.id === turn ? { ...each, status: "cancelled", endedAt: at, stopping: true } : each)),
  items: held.items.map((item) =>
    item.turnId !== turn
      ? item
      : "progress" in item && (item.progress === "running" || item.progress === "pending")
        ? ({ ...item, progress: "cancelled", endedAt: at } as Item)
        : "streaming" in item && item.streaming
          ? { ...item, streaming: false }
          : item,
  ),
});

/** Session `id`'s rows as drawn: Rust's, or its stopped turn's while Rust still runs it. */
export function asStopped(id: string | undefined, held: Session | null): Session | null {
  const now = stopping.get();
  const status = now?.id === id ? held?.turns.find((each) => each.id === now?.turn)?.status : undefined;
  if (!held || !now || !status) return held;
  // Ended once, it's Rust's from then on: carried on by a Resume, it shows running at once.
  if (status !== "running") now.ended = true;
  if (now.ended) return held;
  if (stopped?.from !== held || stopped.turn !== now.turn) stopped = { from: held, turn: now.turn, view: stoppedOf(held, now.turn, now.at) };
  return stopped.view;
}

/** Shows session `id`'s running turn in `held` stopped at once; what it returns takes whether Rust's Stop went. */
export function markStop(id: string, held: Session | null, redraw: () => void = () => {}): (ok: boolean) => void {
  const turn = held?.turns.at(-1);
  if (turn?.status !== "running") return () => {};
  const mine: NonNullable<ReturnType<typeof stopping.get>> = { id, turn: turn.id, at: Date.now() };
  stopping.set(mine);
  redraw();
  const drop = () => {
    if (stopping.get() !== mine) return;
    stopping.set(null);
    redraw();
  };
  // Rust's answer can come before the thread's own word that the turn ended, by more on a slow link or a long chat.
  // shortcut: a turn that never ends after its Stop went shows running again 5s on; a per-turn answer from Rust would end it exactly.
  return (ok) => void (ok ? setTimeout(drop, 5000) : drop());
}
