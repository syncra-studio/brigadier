import { type RefObject, type SVGProps, useEffect, useId, useRef, useState } from "react";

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

const COLUMN_GAP = 14.4;
const FIRST_COLUMN_X = 27.2;
/** Each column's thin stroke height; the core's bars stand in columns 2 to 12. */
const STRIPES = [38.4, 108.8, 145.6, 171.2, 185.6, 198.4, 204.8, 211.2, 204.8, 198.4, 185.6, 171.2, 145.6, 108.8, 38.4];
const CORE_BARS = [0, 0, 57.6, 97.6, 124.8, 144, 153.6, 156.8, 153.6, 144, 124.8, 97.6, 57.6, 0, 0];
/** Columns drawn at any moment: one more than at rest, entering from the left while spinning. */
const COLUMNS = [-1, ...STRIPES.keys()];

/** Grid units per second (a column every 0.4 s), reached this many seconds in. */
const SPIN_SPEED = 36;
const SPIN_RAMP_S = 0.3;
/** How hard a released spin brakes, in units per second², and the crawl it never drops below. */
const SPIN_BRAKE = 120;
const SPIN_CRAWL = 6;

function setRect(el: SVGRectElement | null, cx: number, width: number, height: number): void {
  if (!el) return;
  const w = Math.min(width, height);
  if (w <= 0) {
    el.setAttribute("width", "0");
    el.setAttribute("height", "0");
    return;
  }
  el.setAttribute("x", String(cx - w / 2));
  el.setAttribute("y", String(128 - height / 2));
  el.setAttribute("width", String(w));
  el.setAttribute("height", String(height));
  el.setAttribute("rx", String(w / 2));
}

/** Double-cycle spectrum so translating 0..-256 loops seamlessly across the 256-unit mark. */
const SPECTRUM_STOPS = [...PROJECT_SPECTRUM, ...PROJECT_SPECTRUM, PROJECT_SPECTRUM[0]];

/** Animates the SVG bars directly in the DOM on rAF (zero React re-renders), pausing when offscreen or hidden. */
function useDirectSpin(
  svgRef: RefObject<SVGSVGElement | null>,
  stripeRefs: RefObject<(SVGRectElement | null)[]>,
  coreRefs: RefObject<(SVGRectElement | null)[]>,
  gradRef: RefObject<SVGLinearGradientElement | null>,
  spinning: boolean,
  spectrum: boolean,
  enabled: boolean,
): void {
  const spinningRef = useRef(spinning);
  const visibleRef = useRef(true);
  const frame = useRef<number | null>(null);
  const state = useRef({ at: 0, speed: 0, last: 0, elapsed: 0 });

  useEffect(() => {
    spinningRef.current = spinning;
    if (!enabled || typeof document === "undefined") return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const apply = (offset: number, elapsed: number) => {
      const t = offset / COLUMN_GAP;
      const wave = spectrum ? Math.min(1, state.current.speed / SPIN_SPEED) : 0;
      for (let i = 0; i < COLUMNS.length; i++) {
        const column = COLUMNS[i]!;
        const x = FIRST_COLUMN_X + column * COLUMN_GAP + offset;
        const sh = ((STRIPES[column] ?? 0) * (1 - t) + (STRIPES[column + 1] ?? 0) * t) * (1 + wave * 0.22 * Math.sin(elapsed * 6.5 - i * 0.5));
        const ch = ((CORE_BARS[column] ?? 0) * (1 - t) + (CORE_BARS[column + 1] ?? 0) * t) * (1 + wave * 0.1 * Math.sin(elapsed * 6.5 - i * 0.6 + 1.2));
        setRect(stripeRefs.current[i] ?? null, x, 4.4, sh);
        setRect(coreRefs.current[i] ?? null, x, 9.6, ch);
      }
      if (spectrum && gradRef.current) {
        gradRef.current.setAttribute("gradientTransform", `translate(${-((elapsed * 96) % 256)} 0)`);
      }
    };

    const step = (now: number) => {
      frame.current = null;
      if (!visibleRef.current || document.hidden) return;
      const s = state.current;
      const dt = Math.min(now - s.last, 50) / 1000;
      s.last = now;
      s.elapsed += dt;
      if (spinningRef.current) s.speed = Math.min(SPIN_SPEED, s.speed + (SPIN_SPEED / SPIN_RAMP_S) * dt);
      else s.speed = Math.max(SPIN_CRAWL, Math.min(s.speed, Math.sqrt(2 * SPIN_BRAKE * (COLUMN_GAP - s.at))));
      s.at += s.speed * dt;
      if (!spinningRef.current && s.at >= COLUMN_GAP) {
        s.at = 0;
        s.speed = 0;
        apply(0, 0);
        return;
      }
      s.at %= COLUMN_GAP;
      apply(s.at, s.elapsed);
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
  }, [spinning, spectrum, enabled, svgRef, stripeRefs, coreRefs, gradRef]);
}

/** A vertical bar with round ends centred on (`cx`, 128); one shorter than it is wide narrows to a dot. */
const bar = (key: string, cx: number, width: number, height: number, fill: string, ref: (el: SVGRectElement | null) => void) => {
  const w = Math.min(width, height);
  return <rect key={key} ref={ref} fill={fill} x={w > 0 ? cx - w / 2 : 0} y={w > 0 ? 128 - height / 2 : 0} width={w > 0 ? w : 0} height={w > 0 ? height : 0} rx={w > 0 ? w / 2 : 0} />;
};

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
 * pixels, so the cut is laid on the device's grid; at 2x and up the master draws.
 */
export function BrigadierMark({
  spinOnHover = false,
  spinning = false,
  spectrum = false,
  pixels,
  under2x,
  ...props
}: SVGProps<SVGSVGElement> & { spinOnHover?: boolean; spinning?: boolean; spectrum?: boolean; pixels?: number; under2x?: number }) {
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
  useDirectSpin(svgRef, stripeRefs, coreRefs, gradRef, spinning || (spinOnHover && hovered), spectrum, !grid);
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
          {COLUMNS.map((column, i) => bar(`s${column}`, FIRST_COLUMN_X + column * COLUMN_GAP, 4.4, STRIPES[column] ?? 0, fill, (el) => { stripeRefs.current[i] = el; }))}
          <circle cx={128} cy={128} r={59} fill={fill} />
          {COLUMNS.map((column, i) => bar(`c${column}`, FIRST_COLUMN_X + column * COLUMN_GAP, 9.6, CORE_BARS[column] ?? 0, fill, (el) => { coreRefs.current[i] = el; }))}
        </>
      )}
    </svg>
  );
  // Keep the cut at its physical size instead of squeezing its stripes back into the caller's box.
  return extent ? <span className={cx("inline-flex items-center justify-center", props.className)}>{mark}</span> : mark;
}

const LAST_COLUMN_X = FIRST_COLUMN_X + COLUMN_GAP * (STRIPES.length - 1);
const CORE_ENTRIES = CORE_BARS.flatMap((height, column) => (height > 0 ? [{ column, x: FIRST_COLUMN_X + column * COLUMN_GAP, height }] : []));

/**
 * The intro's Brigadier mark: its fifteen thin stripes and eleven core bars, waving on the drop
 * and lighting up left to right across the ten project colours one beat later (89 BPM), brightening
 * on each beat, then draining back to white as the mark glides up. `loop`: never done (Home's), its
 * colours sweep in, hold and drain out the same way, again, and it waves only while they are in.
 */
const LOOP_S = 4.6;
export function IntroMark({
  clock,
  settled,
  still,
  loop,
  className,
}: {
  clock: (() => number) | null;
  settled: boolean;
  still: boolean;
  loop?: boolean;
  className?: string;
}) {
  const id = useId();
  const gradId = `${id}-spectrum`;
  const maskId = `${id}-mask`;
  const thinRefs = useRef<(SVGRectElement | null)[]>([]);
  const fatRefs = useRef<(SVGRectElement | null)[]>([]);
  const stripRefs = useRef<(SVGRectElement | null)[]>([]);

  useEffect(() => {
    const rest = () => {
      STRIPES.forEach((height, i) => setRect(thinRefs.current[i] ?? null, FIRST_COLUMN_X + i * COLUMN_GAP, 4.4, height));
      CORE_ENTRIES.forEach(({ x, height }, j) => setRect(fatRefs.current[j] ?? null, x, 9.6, height));
      stripRefs.current.forEach((el) => el?.setAttribute("fill-opacity", "0"));
    };

    if (settled || still || !clock) {
      rest();
      return;
    }

    let raf = 0;
    let done = false;
    const step = () => {
      raf = 0;
      if (document.hidden || done) return;
      const t = clock();
      if (!loop && t >= INTRO_T.markUp[1]) {
        done = true;
        rest();
        return;
      }
      if (loop || t >= INTRO_T.markIn[0]) {
        const mi = loop ? 1 : easeOut(seg(t, INTRO_T.markIn));
        const mu = loop ? 0 : easeInOut(seg(t, INTRO_T.markUp));
        const amount = mi * (1 - mu);

        const phase = ((t - INTRO_DROP) / INTRO_BEAT) % 1;
        const beat = !loop && t >= INTRO_DROP && phase >= 0 ? Math.exp(-phase * 4) : 0;
        const turn = t % LOOP_S;
        const last = STRIPES.length - 1;
        const lit = STRIPES.map((_, i) => {
          const pos = i / last;
          const sweepStart = loop ? pos * 0.45 : INTRO_DROP + INTRO_BEAT + pos * 0.45;
          const drain = LOOP_S / 2 + pos * 0.45;
          return loop ? seg(turn, [sweepStart, sweepStart + 0.2]) * (1 - seg(turn, [drain, drain + 0.2])) : seg(t, [sweepStart, sweepStart + 0.2]) * (1 - mu);
        });
        // Home's waves only where it's coloured, so the plain mark stands still.
        const wave = (column: number) => (loop ? lit[column]! : amount);

        STRIPES.forEach((height, i) => {
          const x = FIRST_COLUMN_X + i * COLUMN_GAP;
          setRect(thinRefs.current[i] ?? null, x, 4.4, height * (1 + wave(i) * 0.22 * Math.sin(t * 6.5 - i * 0.5)));
        });
        CORE_ENTRIES.forEach(({ column, x, height }, j) => {
          setRect(fatRefs.current[j] ?? null, x, 9.6, height * (1 + wave(column) * 0.1 * Math.sin(t * 6.5 - j * 0.6 + 1.2)));
        });
        lit.forEach((on, i) => stripRefs.current[i]?.setAttribute("fill-opacity", String(on * (1 - 0.25 * beat))));
      }
      raf = requestAnimationFrame(step);
    };
    const onVis = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!done && !raf) {
        raf = requestAnimationFrame(step);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    raf = requestAnimationFrame(step);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [clock, settled, still, loop]);

  return (
    <svg viewBox="0 0 256 256" aria-hidden className={className}>
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1={FIRST_COLUMN_X} y1={0} x2={LAST_COLUMN_X} y2={0}>
          {PROJECT_SPECTRUM.map((colour, index) => (
            <stop key={colour} offset={index / (PROJECT_SPECTRUM.length - 1)} stopColor={`var(--color-tile-${colour.toLowerCase()})`} />
          ))}
        </linearGradient>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={-16} y={-16} width={288} height={288}>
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
              fill={`url(#${gradId})`}
              fillOpacity={0}
            />
          );
        })}
      </g>
    </svg>
  );
}
