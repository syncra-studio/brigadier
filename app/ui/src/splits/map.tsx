import type { Cols } from "./layout";

const [WIDTH, HEIGHT, GAP] = [18, 14, 1.5];

/** A split's own small map: a page per chat, the one `on` lit. */
export function SplitMap({ cols, share = 500, on, className }: { cols: Cols; share?: number; on?: string | undefined; className?: string }) {
  const first = cols.length < 2 ? WIDTH : ((WIDTH - GAP) * share) / 1000;
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} fill="currentColor" className={className}>
      {cols.flatMap((col, at) => {
        const height = (HEIGHT - GAP * (col.length - 1)) / col.length;
        return col.map((id, row) => <rect key={id} x={at ? first + GAP : 0} y={row * (height + GAP)} width={at ? WIDTH - GAP - first : first} height={height} rx={2} opacity={id === on ? 1 : 0.38} />);
      })}
    </svg>
  );
}
