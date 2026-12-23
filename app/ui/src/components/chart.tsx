import { type KeyboardEvent, type PointerEvent, type ReactNode, useState } from "react";

import { amount, axis, chart } from "../../../shared/a2ui/chart";
import { records, scalar, string } from "../../../shared/a2ui/surface";
import { WIDGET_WORDS as W } from "../../../shared/a2ui/words";
import { Button } from "./button";
import { cx } from "./cx";
import { DrawBoundary } from "./thread/error-state";

type Graph = NonNullable<ReturnType<typeof chart>>;
/** Each series' colour, by its place. */
const FILL = ["bg-toggle-on", "bg-group-grey", "bg-group-pink", "bg-group-orange"];
const STROKE = ["stroke-toggle-on", "stroke-group-grey", "stroke-group-pink", "stroke-group-orange"];
const DOT = ["fill-toggle-on", "fill-group-grey", "fill-group-pink", "fill-group-orange"];
/** The height of a label's bars, by how many it has. */
const TALL = ["h-7", "h-12", "h-17", "h-22"];
const PLOT = "absolute inset-0 size-full overflow-visible";

const Key = ({ color, name, children }: { color: number; name: string; children?: ReactNode }) => (
  <li className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
    <span aria-hidden className={cx("h-0.5 w-3 shrink-0 rounded-capsule", FILL[color])} /><span className="wrap-anywhere">{name}</span>{children}
  </li>
);
const valueAt = (series: Graph["series"][number], label: string) => series.points.find((point) => point.label === label)?.value;

/** Bars from one side, each value at its bar's end. With a main one, it alone is blue. */
function Bars({ graph, name, unit }: { graph: Graph; name: string; unit: string }) {
  const [over, setOver] = useState<string>();
  const { series, labels, main } = graph;
  const ticks = axis(series.flatMap((each) => each.points.map((point) => point.value)), true);
  const [from, to] = [ticks[0]!, ticks.at(-1)!];
  const width = (value: number) => `${(value / (to - from)) * 100}%`;
  const longest = Math.max(...series.flatMap((each) => each.points.map((point) => amount(point.value, unit).length)));
  // Room for the longest value past the last line.
  const room = longest <= 8 ? "me-16" : longest <= 13 ? "me-24" : "me-32";
  const tall = TALL[series.length - 1];
  const several = series.length > 1;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {several && <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">{series.map((each) => <Key key={each.label} color={each.color} name={each.label} />)}</ul>}
      <div role="img" aria-label={[name, graph.summary].filter(Boolean).join(". ")} className="flex min-w-0 gap-x-4 text-label">
        <div className="max-w-40 shrink-0">
          {labels.map((label) => <div key={label} title={label} className={cx("flex items-center", tall, over === label ? "text-foreground" : "text-muted-foreground")}><span className="truncate">{label}</span></div>)}
        </div>
        <div className={cx("min-w-0 flex-1", room)}>
          <div className="relative">
            <div aria-hidden className="pointer-events-none absolute inset-0 flex justify-between">
              {ticks.map((tick) => <span key={tick} className="-me-px w-px border-s border-dotted border-input" />)}
            </div>
            {labels.map((label) => (
              <div key={label} onPointerEnter={() => setOver(label)} onPointerLeave={() => setOver(undefined)} className={cx("relative flex flex-col justify-center", tall)}>
                {series.map((each) => {
                  const value = valueAt(each, label);
                  if (value === undefined) return <div key={each.label} className="h-5" />;
                  return (
                    <div key={each.label} className={cx("flex items-center", several ? "h-5" : "h-7")}>
                      {from < 0 && <svg aria-hidden width={width(Math.min(0, value) - from)} height="1" className="shrink-0" />}
                      <svg aria-hidden width={width(Math.abs(value))} height="1"
                        className={cx("shrink-0 motion-safe:transition-width", several ? "h-3.5" : "h-4", value < 0 ? "rounded-s-badge" : "rounded-e-badge", main !== undefined && main !== label ? "bg-timeline-past" : FILL[each.color])} />
                      <span className={cx("shrink-0 ps-2 whitespace-nowrap tabular-nums", main === label ? "font-medium text-chat-foreground" : "text-foreground")}>{amount(value, unit)}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <svg aria-hidden width="100%" height="20" className="h-5 overflow-visible fill-faint-foreground text-2xs tabular-nums">
            {ticks.map((tick, at) => <text key={tick} x={width(tick - from)} y="17" textAnchor={at ? "middle" : "start"} className={cx(at % 2 === 1 && "@max-card-narrow:hidden")}>{amount(tick)}</text>)}
          </svg>
        </div>
      </div>
    </div>
  );
}

/** Each series over the same days or steps. Pointing at one, or the arrow keys, reads it out on the legend's line. */
function Lines({ graph, name, unit }: { graph: Graph; name: string; unit: string }) {
  const [at, setAt] = useState<number | null>(null);
  const { series, labels } = graph;
  const ticks = axis(series.flatMap((each) => each.points.map((point) => point.value)), false);
  const [from, to] = [ticks[0]!, ticks.at(-1)!];
  const last = labels.length - 1;
  const x = (index: number) => (last ? (index / last) * 100 : 50);
  const y = (value: number) => 100 - ((value - from) / (to - from)) * 100;
  // A point with none beside it is a dot.
  const path = (each: Graph["series"][number]) => labels.map((label, index) => {
    const value = valueAt(each, label);
    if (value === undefined) return "";
    const joined = index > 0 && valueAt(each, labels[index - 1]!) !== undefined;
    return `${joined ? "L" : "M"}${x(index)} ${y(value)}${joined ? "" : "h0"}`;
  }).join("");
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((event.clientX - box.left) / box.width) * last))));
  };
  const keys = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step) event.preventDefault(), setAt((now) => Math.max(0, Math.min(last, (now ?? last) + step)));
  };
  const shown = Math.min(at ?? last, last);
  const drawn = series.toReversed();
  // As many labels as fit a narrow reply.
  const every = Math.ceil((labels.length * (Math.max(...labels.map((label) => label.length)) + 2)) / 56);
  const anchor = (index: number) => labels[index]!.length <= 4 || !last ? "middle" : index === 0 ? "start" : index === last ? "end" : "middle";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ul aria-live="polite" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {series.map((each) => {
          const value = valueAt(each, labels[shown]!);
          return <Key key={each.label} color={each.color} name={each.label}><span className="min-w-7 font-medium text-foreground tabular-nums">{value === undefined ? W.noValue : amount(value, unit)}</span></Key>;
        })}
        <li className="ms-auto text-muted-foreground">{labels[shown]}</li>
      </ul>
      <div className="flex min-w-0 gap-x-3 text-2xs text-faint-foreground tabular-nums">
        <div aria-hidden className="flex h-40 min-w-5 shrink-0 flex-col justify-between">
          {ticks.toReversed().map((tick) => <span key={tick} className="flex h-0 items-center justify-end">{amount(tick)}</span>)}
        </div>
        <div className="me-2 min-w-0 flex-1">
          <div tabIndex={0} role="img" aria-label={[name, graph.summary].filter(Boolean).join(". ")} onPointerMove={point} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)} className="relative h-40 rounded-badge focus-visible:focus-ring">
            <div aria-hidden className="absolute inset-0 flex flex-col justify-between">
              {ticks.toReversed().map((tick) => <span key={tick} className={cx("-mb-px h-px border-t", tick ? "border-dotted border-input" : "border-border")} />)}
            </div>
            <svg aria-hidden className={PLOT}>
              {at !== null && <line x1={`${x(shown)}%`} x2={`${x(shown)}%`} y1="0" y2="100%" shapeRendering="crispEdges" className="stroke-scrim" />}
            </svg>
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={PLOT}>
              {drawn.map((each) => <path key={each.label} d={path(each)} vectorEffect="non-scaling-stroke" className={STROKE[each.color]} />)}
            </svg>
            <svg aria-hidden className={PLOT}>
              {drawn.map((each) => {
                const value = valueAt(each, labels[shown]!);
                return value !== undefined && <circle key={each.label} cx={`${x(shown)}%`} cy={`${y(value)}%`} r={5} strokeWidth={2} className={cx("stroke-background", DOT[each.color])} />;
              })}
            </svg>
          </div>
          <svg aria-hidden width="100%" height="24" className="h-6 overflow-visible">
            {labels.map((label, index) => index % every === 0 && <text key={label} x={`${x(index)}%`} y="21" textAnchor={anchor(index)} className={at === index ? "fill-foreground" : "fill-faint-foreground"}>{label}</text>)}
          </svg>
        </div>
      </div>
    </div>
  );
}

/** A chart that couldn't be drawn, as its text. */
function Words({ data, unit, onRetry }: { data: unknown; unit: string; onRetry?: () => void }) {
  const lines = records(data).map(({ x, y, series }) => [[string(series), scalar(x)].filter(Boolean).join(", "), typeof y === "number" ? amount(y, unit) : scalar(y)] as const).filter(([label, value]) => label && value);
  if (!lines.length) return null;
  return (
    <div className="-mt-2 flex flex-col gap-2 text-chat text-chat-foreground">
      <ul className="ms-6 list-disc">{lines.map(([label, value], index) => <li key={index} className="ps-1 wrap-anywhere">{label}: {value}</li>)}</ul>
      <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">{W.chartFailed}{onRetry && <Button variant="link-blue" size="inline" onClick={onRetry}>Try again</Button>}</p>
    </div>
  );
}

function Drawn({ name, data, unit, kind }: { name: string; data: unknown; unit: string; kind: "line" | "bar" }) {
  const graph = chart(data, kind === "bar");
  if (!graph) return <Words data={data} unit={unit} />;
  return kind === "bar" ? <Bars graph={graph} name={name} unit={unit} /> : <Lines graph={graph} name={name} unit={unit} />;
}

export const Chart = (props: { name: string; data: unknown; unit: string; kind: "line" | "bar" }) => (
  <DrawBoundary summary={W.chartFailed} instead={(retry) => <Words data={props.data} unit={props.unit} onRetry={retry} />}><Drawn {...props} /></DrawBoundary>
);

/** A figure with its last stretch as a small line. */
export function Sparkline({ label, value, data }: { label: string; value: string; data: unknown }) {
  const graph = chart(data, false);
  if (!graph) return null;
  const line = graph.series[0]!;
  const values = line.points.map((point) => point.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const y = (each: number) => (high === low ? 50 : 100 - ((each - low) / (high - low)) * 100);
  const path = values.map((each, index) => `${index ? "L" : "M"}${values.length > 1 ? (index / (values.length - 1)) * 100 : 50} ${y(each)}${index ? "" : "h0"}`).join("");
  return (
    <div className="flex w-full min-w-0 items-center gap-4 text-sm">
      <span className="min-w-0 wrap-anywhere text-muted-foreground">{label}</span>
      {value && <span className="shrink-0 font-medium text-chat-foreground tabular-nums">{value}</span>}
      <svg role="img" aria-label={[label, graph.summary].filter(Boolean).join(". ")} viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="h-6 w-24 shrink-0 overflow-visible">
        <path d={path} vectorEffect="non-scaling-stroke" className="stroke-toggle-on" />
      </svg>
    </div>
  );
}
