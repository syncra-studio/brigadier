// Brigadier's mark as both apps draw it [D187, D658]: the old app's striped disc (brand-glyph.tsx), a solid core with bars
// through it and fifteen thin strokes around it on a 256-unit grid, and its spin, where the columns drift rightward
// through the disc like a turning globe, each taking the height of the column ahead, then coast to rest.
import { PROJECT_SPECTRUM } from "./projects";

export const COLUMN_GAP = 14.4;
export const FIRST_COLUMN_X = 27.2;
/** Each column's thin stroke height; the core's bars stand in columns 2 to 12. */
export const STRIPES = [38.4, 108.8, 145.6, 171.2, 185.6, 198.4, 204.8, 211.2, 204.8, 198.4, 185.6, 171.2, 145.6, 108.8, 38.4];
/** The solid core's radius, round the middle (128, 128). */
export const CORE_RADIUS = 59;
export const CORE_BARS = [0, 0, 57.6, 97.6, 124.8, 144, 153.6, 156.8, 153.6, 144, 124.8, 97.6, 57.6, 0, 0];
/** Columns drawn at any moment: one more than at rest, entering from the left while spinning. */
export const COLUMNS = [-1, ...STRIPES.map((_, i) => i)];
export const LAST_COLUMN_X = FIRST_COLUMN_X + COLUMN_GAP * (STRIPES.length - 1);
export const CORE_ENTRIES = CORE_BARS.flatMap((height, column) => (height > 0 ? [{ column, x: FIRST_COLUMN_X + column * COLUMN_GAP, height }] : []));
/** Double-cycle spectrum so translating 0..-256 loops seamlessly across the 256-unit mark. */
export const SPECTRUM_STOPS = [...PROJECT_SPECTRUM, ...PROJECT_SPECTRUM, PROJECT_SPECTRUM[0]];

/** Grid units per second (a column every 0.4 s), reached this many seconds in. */
const SPIN_SPEED = 36;
const SPIN_RAMP_S = 0.3;
/** How hard a released spin brakes, in units per second², and the crawl it never drops below. */
const SPIN_BRAKE = 120;
const SPIN_CRAWL = 6;

/** A vertical bar with round ends centred on (`cx`, 128); one shorter than it is wide narrows to a dot, or nothing. */
export function barBox(cx: number, width: number, height: number) {
  const w = Math.min(width, height);
  return w > 0 ? { x: cx - w / 2, y: 128 - height / 2, width: w, height, rx: w / 2 } : { x: 0, y: 0, width: 0, height: 0, rx: 0 };
}

/** A spin's state: how far into a column it is, its speed, and its seconds turning. */
export type Spin = { at: number; speed: number; elapsed: number };

/** One frame `dt` seconds on: speeds up while `spinning`, else brakes to rest on the next column. False once at rest. */
export function spinStep(s: Spin, dt: number, spinning: boolean): boolean {
  s.elapsed += dt;
  if (spinning) s.speed = Math.min(SPIN_SPEED, s.speed + (SPIN_SPEED / SPIN_RAMP_S) * dt);
  else s.speed = Math.max(SPIN_CRAWL, Math.min(s.speed, Math.sqrt(2 * SPIN_BRAKE * (COLUMN_GAP - s.at))));
  s.at += s.speed * dt;
  if (!spinning && s.at >= COLUMN_GAP) {
    s.at = 0;
    s.speed = 0;
    return false;
  }
  s.at %= COLUMN_GAP;
  return true;
}

/** The circles the strokes' and the core's ends lie on, to a unit or two. */
const STRIPE_EDGE = 103;
const CORE_EDGE = 78.4;
const across = (x: number, radius: number) => 2 * Math.sqrt(Math.max(0, radius ** 2 - (x - 128) ** 2));

/** A column's height at `x`, cut from its circle: its drawn height at rest, and round, not pointed, on the way. */
function roundHeight(heights: readonly number[], radius: number, column: number, x: number, t: number) {
  const share = (at: number) => (heights[at] ? heights[at] / across(FIRST_COLUMN_X + at * COLUMN_GAP, radius) : undefined);
  const from = share(column) ?? share(column + 1) ?? 0;
  return across(x, radius) * (from * (1 - t) + (share(column + 1) ?? from) * t);
}

/** Each column's place and its stroke and core bar heights, `s.at` into its spin; with `spectrum` they wave as it turns. `round`: it stays a disc all the way, for small sizes. */
export function columnsAt(s: Spin, spectrum: boolean, round = false) {
  const t = s.at / COLUMN_GAP;
  if (round) {
    return COLUMNS.map((column) => {
      const x = FIRST_COLUMN_X + column * COLUMN_GAP + s.at;
      return { column, x, stripe: roundHeight(STRIPES, STRIPE_EDGE, column, x, t), core: roundHeight(CORE_BARS, CORE_EDGE, column, x, t) };
    });
  }
  const wave = spectrum ? Math.min(1, s.speed / SPIN_SPEED) : 0;
  return COLUMNS.map((column, i) => ({
    column,
    x: FIRST_COLUMN_X + column * COLUMN_GAP + s.at,
    stripe: ((STRIPES[column] ?? 0) * (1 - t) + (STRIPES[column + 1] ?? 0) * t) * (1 + wave * 0.22 * Math.sin(s.elapsed * 6.5 - i * 0.5)),
    core: ((CORE_BARS[column] ?? 0) * (1 - t) + (CORE_BARS[column + 1] ?? 0) * t) * (1 + wave * 0.1 * Math.sin(s.elapsed * 6.5 - i * 0.6 + 1.2)),
  }));
}

/** The spectrum's slide under a turning mark, as a gradient transform. */
export const spectrumShift = (s: Spin) => `translate(${-((s.elapsed * 96) % 256)} 0)`;

/** The mark at rest. */
export const REST: Spin = { at: 0, speed: 0, elapsed: 0 };
