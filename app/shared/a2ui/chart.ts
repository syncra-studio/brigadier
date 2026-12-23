import { fields, records, scalar, string } from "./surface";

const MAX_POINTS = 24;
const MAX_SERIES = 4;

type Series = { label: string; points: { label: string; value: number }[]; color: number };
export type Graph = NonNullable<ReturnType<typeof chart>>;

export const percent = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
export const skeletonRows = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.min(6, Math.round(value))) : 3;
export const sparkData = (value: unknown) => Array.isArray(value) ? value.slice(-MAX_POINTS).map((y, index, window) => ({ x: value.length - window.length + index + 1, y })) : [];

/** What a chart holds, for the desktop's drawing and the phone's. */
export function chart(value: unknown) {
  const rows = new Map<string, Map<string, number>>();
  let main: string | undefined;
  for (const entry of Array.isArray(value) ? value : []) {
    const row = fields(entry);
    const label = scalar(row.x);
    const name = string(row.series);
    const y = row.y;
    if (!label || typeof y !== "number" || !Number.isFinite(y)) continue;
    const points = rows.get(label) ?? new Map();
    points.set(name, y);
    if (row.highlight === true) main = label;
    rows.set(label, points);
  }
  const window = [...rows.entries()].slice(-MAX_POINTS);
  const labels = window.map(([label]) => label);
  const names = [...new Set(window.flatMap(([, points]) => [...points.keys()]))].slice(0, MAX_SERIES);
  const series = names.flatMap((name, color): Series[] => {
    const points = window.flatMap(([label, values]) => {
      const value = values.get(name);
      return value === undefined ? [] : [{ label, value }];
    });
    return points.length ? [{ label: name, points, color }] : [];
  });
  if (!series.length) return;
  const summary = series.map(each => [each.label, ...each.points.map(point => `${point.label}: ${point.value}`)].filter(Boolean).join(", ")).join(". ");
  return { series, summary, labels, main: main !== undefined && labels.includes(main) ? main : undefined };
}

export const valueAt = (series: Series, label: string) => series.points.find(point => point.label === label)?.value;

/** A line through its values, broken where one is missing; one with none beside it is a dot. */
export const linePath = (values: readonly (number | undefined)[], x: (index: number) => number, y: (value: number) => number) => values.map((value, index) => {
  if (value === undefined) return "";
  const joined = index > 0 && values[index - 1] !== undefined;
  return `${joined ? "L" : "M"}${x(index)} ${y(value)}${joined ? "" : "h0"}`;
}).join("");

/** A chart's data as text, for one that can't be drawn. */
export const chartLines = (data: unknown, unit: string) => records(data)
  .map(({ x, y, series }) => ({ label: [string(series), scalar(x)].filter(Boolean).join(", "), value: typeof y === "number" ? amount(y, unit) : scalar(y) }))
  .filter(({ label, value }) => label && value);

/** Round numbers around every value, about four steps apart: from zero for bars, and for lines whose values aren't all far from it. */
export function axis(values: readonly number[], bars: boolean) {
  let [from, to] = [Math.min(...values), Math.max(...values)];
  if (bars || from === to || (from > 0 && from < to * 0.6)) [from, to] = [Math.min(0, from), Math.max(0, to)];
  if (from === to) to = 1;
  const least = (to - from) / 4;
  const power = 10 ** Math.floor(Math.log10(least));
  const step = ([1, 2, 5].find(each => each * power >= least) ?? 10) * power;
  const first = Math.floor(from / step);
  return Array.from({ length: Math.ceil(to / step) - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

/** A number with its unit: "1,940 ms", "71%", "$12". */
export function amount(value: number, unit = "") {
  const text = Math.abs(value).toLocaleString(undefined, { maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 });
  const sign = value < 0 ? "−" : "";
  return /^[$€£¥]$/.test(unit) ? `${sign}${unit}${text}` : `${sign}${text}${unit && !/^[%°]/.test(unit) ? " " : ""}${unit}`;
}
