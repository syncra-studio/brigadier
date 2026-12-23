import { type ReactNode, createContext, useContext, useLayoutEffect, useRef, useState } from "react";

/** The running turn whose live line a row is part of: its icon and words change in place (`Swap`). None: they change at once. */
export const LiveTurn = createContext<string | undefined>(undefined);

type Shown = { /** What tells it from another: its words, or its icon. */ name: unknown; children: ReactNode };
/** What a turn's live line showed as its row left the page, for the row drawn in its place to go on from. */
const left = new Map<string, Shown & { turn: string; at: number }>();
/** Two rows drawn in one go swap within this; later, it's another place in the thread. */
const HANDOVER = 50;

/**
 * One part of the live line, `slot`: a new `name` fades in as the old one fades out in its place, in its own row or in the
 * one that takes its place (Thinking, a run of steps, a lone step). `wipe`: it comes in from its start under the shimmer
 * instead. Only a `live` one fades in with nothing before it, so a row scrolled back into view stands still.
 */
export function Swap({ turn, slot, name, live, wipe, children }: Shown & { turn: string; slot: string; live: boolean; wipe?: (was: unknown) => boolean }) {
  // How it came in, kept once the old one is gone, or the fade would start again.
  const how = (was: Shown) => (wipe?.(was.name) ? "swap-wipe" : "swap-in");
  const [state, setState] = useState<{ now: Shown; was?: Shown; at: number; how?: string }>({ now: { name, children }, at: 0, how: live ? "swap-in" : undefined });
  const latest = useRef({ name, children, live });
  const shown = state.now.name === name ? state : { now: { name, children }, was: { ...state.now, children: latest.current.children }, at: state.at + 1, how: how(state.now) };
  if (shown !== state) setState(shown);
  useLayoutEffect(() => {
    latest.current = { name, children, live };
  });
  useLayoutEffect(() => {
    const was = left.get(slot);
    left.delete(slot);
    // The same words go on as they are, with no fade; others fade from what stood here.
    if (was?.turn === turn && performance.now() - was.at < HANDOVER) setState((state) => (was.name === state.now.name ? { ...state, how: undefined } : { ...state, was, at: state.at + 1, how: how(was) }));
    return () => {
      const { live, ...now } = latest.current;
      if (live) left.set(slot, { ...now, turn, at: performance.now() });
    };
  }, [turn, slot]);
  return (
    <span className="grid min-w-0 *:col-start-1 *:row-start-1 *:flex *:min-w-0">
      {shown.was && (
        <span key={`${shown.at}:was`} aria-hidden className="swap-out" onAnimationEnd={(event) => event.target === event.currentTarget && setState((state) => ({ ...state, was: undefined }))}>
          {shown.was.children}
        </span>
      )}
      <span key={shown.at} className={shown.how}>
        {children}
      </span>
    </span>
  );
}

/** A row's icon in the live line. */
export function SwapIcon({ name, live = false, children }: { name: unknown; live?: boolean; children: ReactNode }) {
  const turn = useContext(LiveTurn);
  return turn === undefined ? children : <Swap turn={turn} slot="icon" name={name} live={live}>{children}</Swap>;
}
