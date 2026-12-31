import type { SplitNode } from "../../../shared/splits";
import { drawn } from "./layout";

const [WIDTH, HEIGHT, GAP] = [18, 14, 1.5];

/** A split's own small map: a page per pane, the one `on` lit. */
export function SplitMap({ layout, on, className }: { layout: SplitNode; on?: string | undefined; className?: string }) {
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} fill="currentColor" className={className}>
      {drawn(layout).panes.map(({ id, x, y, w, h }) => (
        <rect key={id} x={x * (WIDTH + GAP)} y={y * (HEIGHT + GAP)} width={w * (WIDTH + GAP) - GAP} height={h * (HEIGHT + GAP) - GAP} rx={2} opacity={id === on ? 1 : 0.38} />
      ))}
    </svg>
  );
}
