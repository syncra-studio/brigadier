import { cx } from "../components/cx";

/**
 * Workers' avatars: rank marks (chevrons, bars, pips, stars) on a 16-unit grid, each one path in one glyph colour.
 * A worker keeps the same one wherever it appears.
 */
interface Glyph {
  d: string;
  color: string;
}

const COLORS = [
  "text-glyph-1",
  "text-glyph-2",
  "text-glyph-3",
  "text-glyph-4",
  "text-glyph-5",
  "text-glyph-6",
  "text-glyph-7",
  "text-glyph-8",
] as const;

const SHAPES: readonly string[] = [
  // Recruit.
  "M1.5 12L8 7L14.5 12L14.5 9L8 4L1.5 9Z",
  // Lance.
  "M1.5 9.6L8 4.6L14.5 9.6L14.5 7L8 2L1.5 7ZM1.5 15.2L8 10.2L14.5 15.2L14.5 12.6L8 7.6L1.5 12.6Z",
  // Corporal.
  "M1.5 6.8L8 2.8L14.5 6.8L14.5 4.8L8 0.8L1.5 4.8ZM1.5 11L8 7L14.5 11L14.5 9L8 5L1.5 9ZM1.5 15.2L8 11.2L14.5 15.2L14.5 13.2L8 9.2L1.5 13.2Z",
  // Sergeant.
  "M1.5 5.3L8 2.1L14.5 5.3L14.5 3.7L8 0.5L1.5 3.7ZM1.5 8.6L8 5.4L14.5 8.6L14.5 7L8 3.8L1.5 7ZM1.5 11.9L8 8.7L14.5 11.9L14.5 10.3L8 7.1L1.5 10.3ZM2 12.3Q8 15.3 14 12.3V14.1Q8 17.1 2 14.1Z",
  // Staff.
  "M1.5 9.8L8 4.8L14.5 9.8L14.5 7L8 2L1.5 7ZM2.6 12H13.4A0.6 0.6 0 0 1 14 12.6V13.9A0.6 0.6 0 0 1 13.4 14.5H2.6A0.6 0.6 0 0 1 2 13.9V12.6A0.6 0.6 0 0 1 2.6 12Z",
  // Ensign.
  "M7.05 1H8.95A0.8 0.8 0 0 1 9.75 1.8V14.2A0.8 0.8 0 0 1 8.95 15H7.05A0.8 0.8 0 0 1 6.25 14.2V1.8A0.8 0.8 0 0 1 7.05 1Z",
  // Captain.
  "M3.8 1H5.7A0.8 0.8 0 0 1 6.5 1.8V14.2A0.8 0.8 0 0 1 5.7 15H3.8A0.8 0.8 0 0 1 3 14.2V1.8A0.8 0.8 0 0 1 3.8 1ZM10.3 1H12.2A0.8 0.8 0 0 1 13 1.8V14.2A0.8 0.8 0 0 1 12.2 15H10.3A0.8 0.8 0 0 1 9.5 14.2V1.8A0.8 0.8 0 0 1 10.3 1Z",
  // Stripes.
  "M2.2 2H13.8A0.7 0.7 0 0 1 14.5 2.7V4.3A0.7 0.7 0 0 1 13.8 5H2.2A0.7 0.7 0 0 1 1.5 4.3V2.7A0.7 0.7 0 0 1 2.2 2ZM2.2 6.5H13.8A0.7 0.7 0 0 1 14.5 7.2V8.8A0.7 0.7 0 0 1 13.8 9.5H2.2A0.7 0.7 0 0 1 1.5 8.8V7.2A0.7 0.7 0 0 1 2.2 6.5ZM2.2 11H13.8A0.7 0.7 0 0 1 14.5 11.7V13.3A0.7 0.7 0 0 1 13.8 14H2.2A0.7 0.7 0 0 1 1.5 13.3V11.7A0.7 0.7 0 0 1 2.2 11Z",
  // Pip.
  "M8 1L13.5 8L8 15L2.5 8Z",
  // Two pips.
  "M4.5 3L7.7 8L4.5 13L1.3 8ZM11.5 3L14.7 8L11.5 13L8.3 8Z",
  // Three pips.
  "M5.4 3.6a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0 -5.2 0ZM1.2 11.4a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0 -5.2 0ZM9.6 11.4a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0 -5.2 0Z",
  // Star.
  "M8 1.2L9.83 6.09L15.04 6.31L10.96 9.56L12.35 14.59L8 11.71L3.65 14.59L5.04 9.56L0.96 6.31L6.17 6.09Z",
  // Two stars.
  "M4.2 4.7L5.16 7.27L7.91 7.39L5.76 9.11L6.49 11.76L4.2 10.24L1.91 11.76L2.64 9.11L0.49 7.39L3.24 7.27ZM11.8 4.7L12.76 7.27L15.51 7.39L13.36 9.11L14.09 11.76L11.8 10.24L9.51 11.76L10.24 9.11L8.09 7.39L10.84 7.27Z",
  // Three stars.
  "M8 0.7L8.89 3.08L11.42 3.19L9.44 4.77L10.12 7.21L8 5.81L5.88 7.21L6.56 4.77L4.58 3.19L7.11 3.08ZM4 8L4.89 10.38L7.42 10.49L5.44 12.07L6.12 14.51L4 13.11L1.88 14.51L2.56 12.07L0.58 10.49L3.11 10.38ZM12 8L12.89 10.38L15.42 10.49L13.44 12.07L14.12 14.51L12 13.11L9.88 14.51L10.56 12.07L8.58 10.49L11.11 10.38Z",
  // Star and bar.
  "M8 0.4L9.38 4.1L13.33 4.27L10.24 6.73L11.29 10.53L8 8.35L4.71 10.53L5.76 6.73L2.67 4.27L6.62 4.1ZM2.6 12.5H13.4A0.6 0.6 0 0 1 14 13.1V14.4A0.6 0.6 0 0 1 13.4 15H2.6A0.6 0.6 0 0 1 2 14.4V13.1A0.6 0.6 0 0 1 2.6 12.5Z",
  // Star and chevron.
  "M8 0.3L8.96 2.87L11.71 2.99L9.56 4.71L10.29 7.36L8 5.84L5.71 7.36L6.44 4.71L4.29 2.99L7.04 2.87ZM1 15.4L8 11.4L15 15.4L15 12.8L8 8.8L1 12.8Z",
  // Down chevrons.
  "M1.5 1.5L8 6L14.5 1.5L14.5 4.1L8 8.6L1.5 4.1ZM1.5 8L8 12.5L14.5 8L14.5 10.6L8 15.1L1.5 10.6Z",
  // Senior.
  "M1.5 7L8 3L14.5 7L14.5 4.8L8 0.8L1.5 4.8ZM1.5 11L8 7L14.5 11L14.5 8.8L8 4.8L1.5 8.8ZM8 8.4L9.8 10.8L8 13.2L6.2 10.8Z",
  // Leaf.
  "M8 1C12.8 4.6 12.8 11.2 8 15C3.2 11.2 3.2 4.6 8 1ZM8 4.5H8A0.65 0.65 0 0 1 8.65 5.15V11.85A0.65 0.65 0 0 1 8 12.5H8A0.65 0.65 0 0 1 7.35 11.85V5.15A0.65 0.65 0 0 1 8 4.5Z",
  // Wreath.
  "M0.7 8a7.3 7.3 0 1 0 14.6 0a7.3 7.3 0 1 0 -14.6 0ZM2.2 8a5.8 5.8 0 1 0 11.6 0a5.8 5.8 0 1 0 -11.6 0ZM8 3.9L9.14 6.94L12.37 7.08L9.84 9.1L10.7 12.22L8 10.43L5.3 12.22L6.16 9.1L3.63 7.08L6.86 6.94Z",
  // Batons.
  "M1.25 3.09L3.09 1.25L8 6.16L12.91 1.25L14.75 3.09L9.84 8L14.75 12.91L12.91 14.75L8 9.84L3.09 14.75L1.25 12.91L6.16 8Z",
  // Star and bars.
  "M8 0.4L9.04 3.17L11.99 3.3L9.68 5.15L10.47 8L8 6.36L5.53 8L6.32 5.15L4.01 3.3L6.96 3.17ZM2.5 9.5H13.5A0.5 0.5 0 0 1 14 10V11.2A0.5 0.5 0 0 1 13.5 11.7H2.5A0.5 0.5 0 0 1 2 11.2V10A0.5 0.5 0 0 1 2.5 9.5ZM2.5 12.7H13.5A0.5 0.5 0 0 1 14 13.2V14.4A0.5 0.5 0 0 1 13.5 14.9H2.5A0.5 0.5 0 0 1 2 14.4V13.2A0.5 0.5 0 0 1 2.5 12.7Z",
  // Bar and pips.
  "M2.7 2H13.3A0.7 0.7 0 0 1 14 2.7V4.3A0.7 0.7 0 0 1 13.3 5H2.7A0.7 0.7 0 0 1 2 4.3V2.7A0.7 0.7 0 0 1 2.7 2ZM2.5 11a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0ZM8.9 11a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z",
  // Sunburst.
  "M8 0.4L9.75 3.79L13.37 2.63L12.21 6.25L15.6 8L12.21 9.75L13.37 13.37L9.75 12.21L8 15.6L6.25 12.21L2.63 13.37L3.79 9.75L0.4 8L3.79 6.25L2.63 2.63L6.25 3.79ZM5.7 8a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z",
];

const GLYPHS: readonly Glyph[] = SHAPES.map((d, index) => ({
  d,
  color: COLORS[index % COLORS.length] ?? COLORS[0],
}));

/** The glyph for an id: `h = (h * 31 + c) % 2147483647` over its characters, then `h % N`. */
function glyphFor(id: string): Glyph {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 2147483647;
  return GLYPHS[hash % GLYPHS.length] ?? (GLYPHS[0] as Glyph);
}

/**
 * A worker's own avatar, the same wherever it appears: 1em square in its own colour unless sized or coloured
 * by the caller. `outline` draws the same shapes stroked, not filled: an agent CLI's subagent, never a worker.
 */
export function WorkerGlyph({ id, outline = false, className }: { id: string; outline?: boolean; className?: string }) {
  const glyph = glyphFor(id);
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      data-outline={outline || undefined}
      {...(outline ? { fill: "none", stroke: "currentColor", strokeWidth: 1.25, strokeLinejoin: "round" as const } : { fill: "currentColor" })}
      className={cx("shrink-0 overflow-visible", glyph.color, className ?? "size-icon-md")}
    >
      <path d={glyph.d} fillRule="evenodd" />
    </svg>
  );
}

/** The Workers and Subagents tabs' icon: one worker glyph [D83]. */
export const TeamGlyph = ({ className }: { className?: string }) => <WorkerGlyph id="workers" className={className} />;
