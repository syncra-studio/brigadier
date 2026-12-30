// How a round's designs stand on the canvas, in both apps.

type Size = { w: number; h: number };

/** Room over the designs for their headers. */
export const HEAD = 56;
/** Between two designs, and between two rows of them at least: the theme's. */
export const GAP = 120, ROW = 300;
/** Between two rows on the screen: room for the lower one's names, which are the screen's size. */
const NAMES = 48;
/** How much larger more rows must show the designs than one row does: up to four desktop ones then keep their row as short drafts turn tall. */
const CLEARLY = 1.6;
/** How `count` designs, the tallest `tall`, stand in `room`: how many beside each other, 0 for all in one row, and what's between rows. */
export function gridOf(count: number, size: Size, tall: number, room: Size): { cols: number; row: number } {
  const zoom = (cols: number) => {
    const rows = Math.ceil(count / cols), high = rows * tall + HEAD;
    // One row shows its first screens, more are seen whole.
    const down = rows === 1 ? room.h / (size.h + HEAD) : Math.min(room.h / (high + (rows - 1) * ROW), (room.h - (rows - 1) * NAMES) / high);
    return Math.min(1, Math.max(0.02, Math.min(room.w / (cols * (size.w + GAP) - GAP), down)));
  };
  const best = Array.from({ length: count }, (_, at) => at + 1).reduce((most, cols) => (zoom(cols) > zoom(most) ? cols : most), 1);
  return zoom(best) > zoom(count) * CLEARLY ? { cols: best, row: Math.max(ROW, Math.ceil(NAMES / zoom(best))) } : { cols: 0, row: ROW };
}
