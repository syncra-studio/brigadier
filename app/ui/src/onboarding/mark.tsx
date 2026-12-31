import { type RefObject, type SVGProps, useEffect, useId, useRef, useState } from "react";

import { barBox, columnsAt, COLUMN_GAP, CORE_ENTRIES, CORE_RADIUS, FIRST_COLUMN_X, LAST_COLUMN_X, REST, type Spin, SPECTRUM_STOPS, spectrumShift, spinStep, STRIPES } from "../../../shared/brand-mark";
import { PROJECT_SPECTRUM } from "../../../shared/projects";
import { cx } from "../components/cx";
import { easeInOut, easeOut, INTRO_BEAT, INTRO_DROP, INTRO_T, seg } from "./intro-canvas";

/*
 * Brigadier's mark, the old app's striped disc (brand-glyph.tsx): a solid core with bars through it and
 * fifteen thin strokes around it, on a 256-unit grid, in the current colour. With `spinOnHover` it spins
 * under the pointer: the columns drift rightward through the disc like a turning globe, each taking the
 * height of the column ahead, then coast to rest. With `spinning` it turns so for as long as that holds: the live line's
 * mark while the agent works [D187].
 */

function setRect(el: SVGRectElement | null, cx: number, width: number, height: number): void {
  if (!el) return;
  const box = barBox(cx, width, height);
  for (const [key, value] of Object.entries(box)) el.setAttribute(key, String(value));
}

/** Animates the SVG bars directly in the DOM on rAF (zero React re-renders), pausing when offscreen or hidden. */
function useDirectSpin(
  svgRef: RefObject<SVGSVGElement | null>,
  stripeRefs: RefObject<(SVGRectElement | null)[]>,
  coreRefs: RefObject<(SVGRectElement | null)[]>,
  gradRef: RefObject<SVGLinearGradientElement | null>,
  spinning: boolean,
  spectrum: boolean,
  round: boolean,
  enabled: boolean,
): void {
  const spinningRef = useRef(spinning);
  const visibleRef = useRef(true);
  const frame = useRef<number | null>(null);
  const state = useRef({ ...REST, last: 0 });

  useEffect(() => {
    spinningRef.current = spinning;
    if (!enabled || typeof document === "undefined") return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const apply = (s: Spin) => {
      columnsAt(s, spectrum, round).forEach(({ x, stripe, core }, i) => {
        setRect(stripeRefs.current[i] ?? null, x, 4.4, stripe);
        setRect(coreRefs.current[i] ?? null, x, 9.6, core);
      });
      if (spectrum && gradRef.current) gradRef.current.setAttribute("gradientTransform", spectrumShift(s));
    };

    const step = (now: number) => {
      frame.current = null;
      if (!visibleRef.current || document.hidden) return;
      const s = state.current;
      const dt = Math.min(now - s.last, 50) / 1000;
      s.last = now;
      if (!spinStep(s, dt, spinningRef.current)) return apply(REST);
      apply(s);
      frame.current = requestAnimationFrame(step);
    };

    const start = () => {
      if (frame.current !== null || !visibleRef.current || document.hidden) return;
      if (!spinningRef.current && state.current.at === 0) return;
      state.current.last = performance.now();
      frame.current = requestAnimationFrame(step);
    };

    const stop = () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };

    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVis);
    const el = svgRef.current;
    const io =
      el && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            visibleRef.current = !!entry?.isIntersecting;
            if (visibleRef.current) start();
            else stop();
          })
        : null;
    if (el && io) io.observe(el);
    start();

    return () => {
      document.removeEventListener("visibilitychange", onVis);
      io?.disconnect();
      stop();
    };
  }, [spinning, spectrum, round, enabled, svgRef, stripeRefs, coreRefs, gradRef]);
}

/** A vertical bar with round ends centred on (`cx`, 128); one shorter than it is wide narrows to a dot. */
const bar = (key: string, cx: number, width: number, height: number, fill: string, ref: (el: SVGRectElement | null) => void) => <rect key={key} ref={ref} fill={fill} {...barBox(cx, width, height)} />;

/**
 * The old app's small cut (small-mark.ts) for a mark drawn `size` px wide (even): under ~32 px the master's 4.4-unit
 * strokes are under a pixel and blur into a haze round the core, so here every stripe and gap is a whole pixel, the
 * middle stripe two, their tips on the master's outline, round a core half the mark wide [D658].
 */
function SmallCut({ size }: { size: number }) {
  const unit = size / 256;
  const outline = (x: number) => {
    const at = (x / unit - FIRST_COLUMN_X) / COLUMN_GAP;
    const i = Math.max(0, Math.min(STRIPES.length - 2, Math.floor(at)));
    return Math.max(0, STRIPES[i]! * (1 - (at - i)) + STRIPES[i + 1]! * (at - i)) * unit;
  };
  const stripe = (x: number, width: number) => {
    const height = Math.min(size, Math.max(2, Math.round(outline(x + width / 2) / 2) * 2));
    return <rect key={x} x={x} y={(size - height) / 2} width={width} height={height} />;
  };
  const stripes = [stripe(size / 2 - 1, 2)];
  for (let x = size / 2 - 3; x >= 0; x -= 2) stripes.push(stripe(x, 1), stripe(size - 1 - x, 1));
  return (
    <g transform={`scale(${256 / size})`}>
      {stripes}
      <circle cx={size / 2} cy={size / 2} r={size / 4} />
    </g>
  );
}

/**
 * `pixels`: the size it's drawn at, when small, to draw the small cut for that grid instead of the master. `under2x`: the
 * same, only on screens under 2x (Windows and Linux at 100-150%), where a CSS pixel is not a whole number of device
 * pixels, so the cut is laid on the device's grid; at 2x and up the master draws. `round`: it stays a disc as it turns.
 */
export function BrigadierMark({
  spinOnHover = false,
  spinning = false,
  spectrum = false,
  round = false,
  pixels,
  under2x,
  ...props
}: SVGProps<SVGSVGElement> & { spinOnHover?: boolean; spinning?: boolean; spectrum?: boolean; round?: boolean; pixels?: number; under2x?: number }) {
  // shortcut: read at render, so a window dragged to a screen of another scale redraws it on its next render.
  const ratio = typeof window !== "undefined" && typeof window.devicePixelRatio === "number" ? window.devicePixelRatio : 2;
  const small = pixels ?? (ratio < 2 ? under2x : undefined);
  const grid = small && (ratio < 2 ? Math.max(2, Math.round((small * ratio) / 2) * 2) : small);
  const extent = grid && ratio < 2 ? grid / ratio : undefined;
  const [hovered, setHovered] = useState(false);
  const gradId = `bm-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gradRef = useRef<SVGLinearGradientElement | null>(null);
  const stripeRefs = useRef<(SVGRectElement | null)[]>([]);
  const coreRefs = useRef<(SVGRectElement | null)[]>([]);
  useDirectSpin(svgRef, stripeRefs, coreRefs, gradRef, spinning || (spinOnHover && hovered), spectrum, round, !grid);
  const fill = spectrum ? `url(#${gradId})` : "currentColor";
  const mark = (
    <svg
      ref={svgRef}
      viewBox="0 0 256 256"
      fill={fill}
      aria-hidden
      onPointerEnter={spinOnHover ? () => setHovered(true) : undefined}
      onPointerLeave={spinOnHover ? () => setHovered(false) : undefined}
      {...props}
      {...(extent && { width: extent, height: extent, className: "size-auto shrink-0" })}
    >
      {spectrum && (
        <defs>
          <linearGradient ref={gradRef} id={gradId} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={512} y2={0}>
            {SPECTRUM_STOPS.map((colour, index) => (
              <stop key={`${colour}-${index}`} offset={index / (SPECTRUM_STOPS.length - 1)} stopColor={`var(--color-tile-${colour.toLowerCase()})`} />
            ))}
          </linearGradient>
        </defs>
      )}
      {grid ? (
        <SmallCut size={grid} />
      ) : (
        <>
          {columnsAt(REST, false).map(({ column, x, stripe }, i) => bar(`s${column}`, x, 4.4, stripe, fill, (el) => { stripeRefs.current[i] = el; }))}
          <circle cx={128} cy={128} r={CORE_RADIUS} fill={fill} />
          {columnsAt(REST, false).map(({ column, x, core }, i) => bar(`c${column}`, x, 9.6, core, fill, (el) => { coreRefs.current[i] = el; }))}
        </>
      )}
    </svg>
  );
  // Keep the cut at its physical size instead of squeezing its stripes back into the caller's box.
  return extent ? <span className={cx("inline-flex items-center justify-center", props.className)}>{mark}</span> : mark;
}


/**
 * The intro's Brigadier mark: its fifteen thin stripes and eleven core bars round its solid core, waving on the drop
 * and lighting up left to right across the ten project colours one beat later (89 BPM), brightening
 * on each beat, then draining back to white as the mark glides up. `loop` is Home's: its colours sweep
 * in and stay, it waves a while and stands still, and waves again each time the user comes back. With
 * `keepRunning` (the tour's) the colours sweep in, hold and drain out, again, waving only while they are in.
 */
const LOOP_S = 4.6;
// After the last column finishes draining (LOOP_S/2 + 0.45 + 0.2), a looping mark rests until the next cycle.
const LOOP_REST_S = LOOP_S / 2 + 0.65;
/** How long Home's mark waves, its last 1.5 s easing down to still. */
const WAVE_S = 7;
/** Home's colours have come in, and stay in for as long as the window lives. */
let coloured = false;
let pausedLoopMarks = 0;
const loopListeners = new Set<() => void>();

/** Pauses background looping marks (Home's behind the tour veil) so they rest instead of repainting under blur. */
export function pauseLoopMarks(on: boolean): void {
  pausedLoopMarks = Math.max(0, pausedLoopMarks + (on ? 1 : -1));
  loopListeners.forEach((fn) => fn());
}

function setBarHeight(el: SVGRectElement | null, height: number): void {
  if (!el) return;
  el.setAttribute("y", String(128 - height / 2));
  el.setAttribute("height", String(height));
}

export function IntroMark({
  clock,
  settled,
  still,
  loop,
  keepRunning,
  className,
}: {
  clock: (() => number) | null;
  settled: boolean;
  still: boolean;
  loop?: boolean;
  /** Runs even while `pauseLoopMarks` holds background marks (the tour's own mark during lights). */
  keepRunning?: boolean;
  className?: string;
}) {
  const id = useId();
  const gradId = `${id}-spectrum`;
  const maskId = `${id}-mask`;
  const thinRefs = useRef<(SVGRectElement | null)[]>([]);
  const fatRefs = useRef<(SVGRectElement | null)[]>([]);
  const stripRefs = useRef<(SVGRectElement | null)[]>([]);
  const home = Boolean(loop) && !keepRunning;

  useEffect(() => {
    let atRest = false;
    // Start dirty so an effect restart mid-wave always resets the SVG back to rest on its first rest().
    const prevThin = STRIPES.map(() => -1);
    const prevFat = CORE_ENTRIES.map(() => -1);
    const prevLit = STRIPES.map(() => -1);

    const rest = () => {
      if (atRest) return;
      atRest = true;
      if (home) coloured = true;
      const lit = home ? 1 : 0;
      STRIPES.forEach((height, i) => {
        if (prevThin[i] !== height) {
          prevThin[i] = height;
          setBarHeight(thinRefs.current[i] ?? null, height);
        }
      });
      CORE_ENTRIES.forEach(({ height }, j) => {
        if (prevFat[j] !== height) {
          prevFat[j] = height;
          setBarHeight(fatRefs.current[j] ?? null, height);
        }
      });
      prevLit.forEach((was, i) => {
        if (was !== lit) {
          prevLit[i] = lit;
          stripRefs.current[i]?.setAttribute("fill-opacity", String(lit));
        }
      });
    };

    if (settled || still || !clock) {
      rest();
      return;
    }

    let raf = 0;
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let waveStart: number | undefined;
    const stop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (wakeTimer !== undefined) {
        clearTimeout(wakeTimer);
        wakeTimer = undefined;
      }
    };
    const blocked = () => document.hidden || done || (home && pausedLoopMarks > 0);
    const schedule = () => {
      if (blocked() || raf) return;
      raf = requestAnimationFrame(step);
    };
    const wake = (ms: number) => {
      wakeTimer = setTimeout(() => {
        wakeTimer = undefined;
        schedule();
      }, ms);
    };
    // Home's comes to rest with nothing scheduled; the next onState starts a new wave.
    const restHome = () => {
      waveStart = undefined;
      rest();
    };
    const step = () => {
      raf = 0;
      if (blocked()) {
        if (home) restHome();
        return;
      }
      // Its colours come in once, so not under the launch screen (splash.tsx).
      if (home && document.getElementById("splash")) return wake(100);
      const t = clock();
      const waved = t - (waveStart ??= t);
      if (home && waved >= WAVE_S) return restHome();
      if (!loop && t >= INTRO_T.markUp[1]) {
        done = true;
        rest();
        return;
      }
      if (keepRunning) {
        const turn = t % LOOP_S;
        if (turn >= LOOP_REST_S) {
          rest();
          wake(Math.max(16, Math.ceil((LOOP_S - turn) * 1000)));
          return;
        }
      }
      if (loop || t >= INTRO_T.markIn[0]) {
        atRest = false;
        const mi = loop ? 1 : easeOut(seg(t, INTRO_T.markIn));
        const mu = loop ? 0 : easeInOut(seg(t, INTRO_T.markUp));
        const amount = mi * (1 - mu);

        const phase = ((t - INTRO_DROP) / INTRO_BEAT) % 1;
        const beat = !loop && t >= INTRO_DROP && phase >= 0 ? Math.exp(-phase * 4) : 0;
        const turn = t % LOOP_S;
        const last = STRIPES.length - 1;
        const swept = STRIPES.map((_, i) => seg(waved, [(i / last) * 0.45, (i / last) * 0.45 + 0.2]));
        const lit = STRIPES.map((_, i) => {
          if (home) return coloured ? 1 : swept[i]!;
          const pos = i / last;
          const sweepStart = loop ? pos * 0.45 : INTRO_DROP + INTRO_BEAT + pos * 0.45;
          const drain = LOOP_S / 2 + pos * 0.45;
          return loop ? seg(turn, [sweepStart, sweepStart + 0.2]) * (1 - seg(turn, [drain, drain + 0.2])) : seg(t, [sweepStart, sweepStart + 0.2]) * (1 - mu);
        });
        if (home && swept[last] === 1) coloured = true;
        const fade = 1 - easeInOut(seg(waved, [WAVE_S - 1.5, WAVE_S]));
        // Home's wave comes in with its sweep; the tour's waves only where it's coloured, so the plain mark stands still.
        const wave = (column: number) => (home ? swept[column]! * fade : loop ? lit[column]! : amount);

        STRIPES.forEach((height, i) => {
          const next = height * (1 + wave(i) * 0.22 * Math.sin(t * 6.5 - i * 0.5));
          if (next !== prevThin[i]) {
            prevThin[i] = next;
            setBarHeight(thinRefs.current[i] ?? null, next);
          }
        });
        CORE_ENTRIES.forEach(({ column, height }, j) => {
          const next = height * (1 + wave(column) * 0.1 * Math.sin(t * 6.5 - j * 0.6 + 1.2));
          if (next !== prevFat[j]) {
            prevFat[j] = next;
            setBarHeight(fatRefs.current[j] ?? null, next);
          }
        });
        lit.forEach((on, i) => {
          const next = on * (1 - 0.25 * beat);
          if (next !== prevLit[i]) {
            prevLit[i] = next;
            stripRefs.current[i]?.setAttribute("fill-opacity", String(next));
          }
        });
      }
      // Home's waves often, so it draws at the working mark's pace (message.tsx), not at every refresh of a fast screen.
      if (home) wake(document.hasFocus() ? 34 - (performance.now() % (100 / 3)) : 100);
      else raf = requestAnimationFrame(step);
    };
    const onState = () => {
      if (blocked()) {
        stop();
        if (home) restHome();
      } else if (!raf && wakeTimer === undefined) {
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onState);
    if (home) {
      window.addEventListener("focus", onState);
      loopListeners.add(onState);
    }
    onState();
    return () => {
      document.removeEventListener("visibilitychange", onState);
      window.removeEventListener("focus", onState);
      loopListeners.delete(onState);
      stop();
    };
  }, [clock, settled, still, loop, keepRunning, home]);

  return (
    <svg viewBox="0 0 256 256" aria-hidden className={className}>
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1={FIRST_COLUMN_X} y1={0} x2={LAST_COLUMN_X} y2={0}>
          {PROJECT_SPECTRUM.map((colour, index) => (
            <stop key={colour} offset={index / (PROJECT_SPECTRUM.length - 1)} stopColor={`var(--color-tile-${colour.toLowerCase()})`} />
          ))}
        </linearGradient>
        <mask id={maskId} className="mask-type-alpha" maskUnits="userSpaceOnUse" x={-16} y={-16} width={288} height={288}>
          {STRIPES.map((height, i) => (
            <rect
              key={`t${i}`}
              ref={(el) => { thinRefs.current[i] = el; }}
              fill="currentColor"
              x={FIRST_COLUMN_X + i * COLUMN_GAP - 2.2}
              y={128 - height / 2}
              width={4.4}
              height={height}
              rx={2.2}
            />
          ))}
          {CORE_ENTRIES.map(({ x, height }, j) => (
            <rect
              key={`f${j}`}
              ref={(el) => { fatRefs.current[j] = el; }}
              fill="currentColor"
              x={x - 4.8}
              y={128 - height / 2}
              width={9.6}
              height={height}
              rx={4.8}
            />
          ))}
          <circle cx={128} cy={128} r={CORE_RADIUS} fill="currentColor" />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <rect x={-16} y={-16} width={288} height={288} fill="currentColor" />
        {STRIPES.map((_, i) => {
          const left = i === 0 ? -16 : FIRST_COLUMN_X + i * COLUMN_GAP - COLUMN_GAP / 2;
          const right = i === STRIPES.length - 1 ? 272 : FIRST_COLUMN_X + i * COLUMN_GAP + COLUMN_GAP / 2;
          return (
            <rect
              key={`c${i}`}
              ref={(el) => { stripRefs.current[i] = el; }}
              x={left}
              y={-16}
              width={right - left}
              height={288}
              // On whole pixels, so no seam shows between two strips across the core.
              shapeRendering="crispEdges"
              fill={`url(#${gradId})`}
              fillOpacity={home && (still || coloured) ? 1 : 0}
            />
          );
        })}
      </g>
    </svg>
  );
}
