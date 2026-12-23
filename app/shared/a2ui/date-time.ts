import { string, type Fields } from "./surface";

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const pad = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/** "2026-12-24T09:00", or either half of it alone. */
function split(value: unknown) {
  const text = string(value);
  return { date: /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(text)?.[0] ?? "", time: /(?:^|T)(\d{2}:\d{2})$/.exec(text)?.[1] ?? "" };
}

/** "Dec 24, 2026, 09:00": the time as the picker shows it. */
export function dateTimeText(value: unknown) {
  const { date, time } = split(value);
  const at = new Date(`${date}T00:00`);
  return [date && (Number.isNaN(at.getTime()) ? date : day.format(at)), time].filter(Boolean).join(", ");
}

const range = (low: string, high: string) => (low && high ? `from ${low} to ${high}` : low ? `from ${low} on` : `up to ${high}`);

/** What a DateTimeInput's pickers show and allow. `from` and `to` are the times its limits leave on the picked day. */
export function dateTime(node: Fields, value: (value: unknown) => unknown) {
  const neither = value(node.enableDate) !== true && value(node.enableTime) !== true;
  const hasDate = neither || value(node.enableDate) === true;
  const hasTime = neither || value(node.enableTime) === true;
  const picked = split(value(node.value));
  const min = split(value(node.min));
  const max = split(value(node.max));
  const limit = (end: typeof min, date: string) => (hasTime && (!hasDate || !end.date || end.date === date) ? end.time : "");
  const date = hasDate ? picked.date : "";
  const time = hasTime ? picked.time : "";
  const from = limit(min, date);
  const to = limit(max, date);
  const outside = (at: string, low: string, high: string) => at !== "" && ((low !== "" && at < low) || (high !== "" && at > high));
  return {
    hasDate, hasTime, date, time, from, to, minDate: min.date, maxDate: max.date,
    error: outside(date, min.date, max.date) || outside(time, from, to) ? `Pick a ${hasDate ? "date" : "time"} ${range(dateTimeText(value(node.min)), dateTimeText(value(node.max)))}.` : undefined,
    /** Which times it takes, when not any. */
    times: from || to ? `Pick a time ${range(from, to)}.` : undefined,
    /** The new value once a half is picked: the other half, still empty, starts at today or the first time allowed. */
    pick: (next: { date?: string; time?: string }) => {
      if (!hasDate) return next.time ?? time;
      if (!hasTime) return next.date ?? date;
      const on = next.date ?? (date || min.date || today());
      return on && `${on}T${next.time ?? (time || limit(min, on) || "09:00")}`;
    },
  };
}
