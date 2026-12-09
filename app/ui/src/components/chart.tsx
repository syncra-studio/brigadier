import { chart, chartHeight, chartWidth } from "../../../shared/a2ui/chart";

const ink = ["text-link", "text-success", "text-warning", "text-muted-foreground"];

export function Chart({ title, subtitle, data, kind }: { title: string; subtitle?: string; data: unknown; kind: "line" | "bar" | "sparkline" }) {
  const graph = chart(data, kind === "bar");
  if (!graph) return null;
  const miniature = kind === "sparkline";
  return (
    <figure className="flex min-w-0 flex-col gap-2 rounded-settings border border-divider bg-card p-3">
      {title && <figcaption className="text-sm font-medium">{title}</figcaption>}
      {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      {graph.series.some(series => series.label) && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {graph.series.map(series => <li key={series.label} className={ink[series.color]}>{series.label}</li>)}
        </ul>
      )}
      <svg viewBox={`0 0 ${chartWidth} ${miniature ? 126 : chartHeight}`} className="block w-full" role="img" aria-label={[title, graph.summary].filter(Boolean).join(". ")}>
        {!miniature && <path d={`M18 ${graph.origin} H462`} className="stroke-divider" />}
        {kind === "bar" ? graph.rectangles.map((bar, index) => (
          <rect key={index} x={bar.x} y={bar.top} width={bar.width} height={bar.height} rx={2} className={ink[bar.color]} fill="currentColor">
            <title>{bar.label}: {bar.value}</title>
          </rect>
        )) : graph.series.map(series => (
          <g key={series.label} className={ink[series.color]}>
            <path d={series.path} stroke="currentColor" fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
            {(!miniature || series.points.length === 1) && series.points.map(point => (
              <circle key={point.label} cx={point.x} cy={point.y} r={3} fill="currentColor"><title>{point.label}: {point.value}</title></circle>
            ))}
          </g>
        ))}
        {!miniature && graph.ticks.map(tick => (
          <text key={tick.x} x={tick.x} y={145} textAnchor="middle" className="fill-muted-foreground text-xs">{tick.label}</text>
        ))}
      </svg>
    </figure>
  );
}
