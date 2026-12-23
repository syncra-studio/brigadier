import { fields, scalar, string } from "./surface";

export const chartWidth = 480;
export const chartHeight = 154;
const MAX_POINTS = 24;
const MAX_SERIES = 4;

type Point = { label: string; value: number; x: number; y: number };
type Series = { label: string; points: Point[]; path: string; color: number };
type Bar = Point & { color: number; top: number; height: number; width: number };

export const percent = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
export const skeletonRows = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.min(6, Math.round(value))) : 3;
export const sparkData = (value: unknown) => Array.isArray(value) ? value.slice(-MAX_POINTS).map((y, index, window) => ({ x: value.length - window.length + index + 1, y })) : [];

/** Shared geometry for the desktop's SVG and the phone's native drawing. */
export function chart(value: unknown, bars: boolean) {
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
  const all = window.flatMap(([, points]) => names.flatMap(name => {
    const y = points.get(name);
    return y === undefined ? [] : [y];
  }));
  if (!all.length) return;
  const scale = Math.max(...all.map(Math.abs)) || 1;
  const numbers = all.map(value => value / scale);
  const minimum = Math.min(...numbers, ...(bars ? [0] : []));
  const maximum = Math.max(...numbers, ...(bars ? [0] : []));
  const y = (value: number) => maximum === minimum ? 68 : 124 - 112 * (value / scale - minimum) / (maximum - minimum);
  const origin = bars ? y(0) : 124;
  const slot = 428 / labels.length;
  const x = (index: number) => bars ? 26 + slot * (index + 0.5) : labels.length === 1 ? chartWidth / 2 : 26 + 428 * index / (labels.length - 1);
  const series: Series[] = [];
  const rectangles: Bar[] = [];
  const width = Math.min(38, slot * 0.76 / names.length);
  for (const [i, name] of names.entries()) {
    const points: Point[] = [];
    const segments: string[] = [];
    let next = "M";
    for (const [index, label] of labels.entries()) {
      const value = rows.get(label)?.get(name);
      if (value === undefined) {
        next = "M";
        continue;
      }
      const point = { label, value, x: x(index), y: y(value) };
      points.push(point);
      segments.push(`${next}${point.x} ${point.y}`);
      next = "L";
      if (bars) rectangles.push({ ...point, x: point.x + (i - names.length / 2) * width, color: i, top: Math.min(origin, point.y), height: Math.max(1, Math.abs(origin - point.y)), width: Math.max(1, width - 2) });
    }
    if (points.length) series.push({ label: name, points, path: segments.join(" "), color: i });
  }
  const ticks = labels.flatMap((label, index) => index % Math.ceil(labels.length / 7) === 0 || index === labels.length - 1
    ? [{ label: label.length > 10 ? label.slice(0, 9) + "…" : label, x: x(index) }] : []);
  const summary = series.map(each => [each.label, ...each.points.map(point => `${point.label}: ${point.value}`)].filter(Boolean).join(", ")).join(". ");
  return { series, rectangles, ticks, origin, summary, labels, main: main !== undefined && labels.includes(main) ? main : undefined };
}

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
