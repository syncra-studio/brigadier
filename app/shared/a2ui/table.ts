import { useEffect, useState } from "react";
import { fields, httpsHref, records, scalar, string } from "./surface";

/** How many rows show before the rest is asked for. */
const FEW = 5;
/** From this many rows on it can be searched, unless it says otherwise. */
const MANY = 8;
/** A number with at most a short unit: "1,940 ms", "$12", "71%". */
const NUMERIC = /^[^\p{L}]*\d[^\p{L}]*\p{L}{0,3}$/u;

const TONES = ["secondary", "success", "warning", "destructive"] as const;
/** `detail`: a muted second line; `narrow`: one shown only where the `wide` columns are left out. `number` is what it sorts by. */
export type Cell = { text: string; href?: string; number?: number; detail?: string; narrow?: string; tone?: (typeof TONES)[number] };
/** `width`: its share of the table, in percent. */
type Column = { key: string; label: string; sortable: boolean; width?: number; wide?: boolean };
export type TableData = { columns: Column[]; cells: Cell[][] };
export type TableProps = TableData & {
  /** What its rows are, for its search: "crashes". */
  label: string;
  searchable?: boolean;
  sort?: unknown;
  /** How many rows it will have once all have come. */
  expected?: number;
};

export function table(columns: unknown, rows: unknown): TableData {
  const headings = records(columns).slice(0, 12)
    .filter(column => typeof column.key === "string" && typeof column.label === "string")
    .map(column => ({ key: string(column.key), label: string(column.label), sortable: column.sortable === true,
      width: typeof column.width === "number" && column.width > 0 && column.width <= 100 ? column.width : undefined, wide: column.wide === true }));
  return {
    columns: headings,
    cells: records(rows).map(row => headings.map(({ key }) => {
      const value = Object.hasOwn(row, key) ? row[key] : undefined;
      if (typeof value === "number") return { text: scalar(value), number: value };
      if (value && typeof value === "object") {
        const cell = fields(value);
        return {
          text: scalar(cell.text), href: httpsHref(cell.href), detail: string(cell.detail) || undefined, narrow: string(cell.narrow) || undefined,
          number: typeof cell.value === "number" ? cell.value : undefined,
          tone: TONES.find(tone => tone === cell.tone),
        };
      }
      return { text: scalar(value) };
    })),
  };
}

type Direction = "ascending" | "descending";
type Sort = { key: string; direction: Direction };

/** The column a table opens sorted by. */
function sorting(value: unknown): Sort | undefined {
  const { key, direction } = fields(value);
  return typeof key === "string" ? { key, direction: direction === "descending" ? "descending" : "ascending" } : undefined;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compare(a: Cell, b: Cell, direction: Direction) {
  if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
  const result = a.number !== undefined && b.number !== undefined
    ? a.number - b.number
    : a.number !== undefined || b.number !== undefined
      ? Number(a.number === undefined) - Number(b.number === undefined)
      : collator.compare(a.text, b.text);
  return direction === "ascending" ? result : -result;
}

/** Whether more rows are still on their way; it stops waiting a minute after the last one came. */
function useComing(count: number, expected: number) {
  const [gaveUp, giveUp] = useState<number>();
  const coming = count < expected && gaveUp !== count;
  useEffect(() => {
    if (!coming) return;
    const timer = setTimeout(() => giveUp(count), 60_000);
    return () => clearTimeout(timer);
  }, [coming, count]);
  return coming;
}

/**
 * Search and sort are local view state. The saved widget rows keep their original order and values. `all`: every row is
 * shown, not the first few; `more`: there are more than those; `waiting`: how many still to come hold their place.
 */
export function useTable({ columns, cells, searchable, sort: start, expected = 0, all }: TableProps & { all: boolean }) {
  const find = searchable ?? cells.length >= MANY;
  const [query, search] = useState("");
  const [sort, setSort] = useState(() => sorting(start));
  const coming = useComing(cells.length, expected);
  const by = sort ? columns.findIndex(column => column.sortable && column.key === sort.key) : -1;
  const active = by === -1 ? undefined : sort;
  const tokens = find ? query.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  const found = tokens.length ? cells.filter(row => tokens.every(token => row.some(cell => `${cell.text} ${cell.detail ?? ""}`.toLowerCase().includes(token)))) : cells;
  const sorted = active ? found.slice().sort((a, b) => compare(a[by]!, b[by]!, active.direction)) : found;
  const rows = all ? sorted : sorted.slice(0, FEW);
  const numeric = columns.map((_, at) => {
    const filled = cells.map(row => row[at]!).filter(cell => cell.text);
    return filled.length > 0 && filled.every(cell => cell.number !== undefined && cell.text.length <= 24 && NUMERIC.test(cell.text));
  });
  return {
    find,
    query,
    search,
    sort: active,
    /** Sorts by a column, numbers from the largest, then the other way round. */
    order: (at: number) => {
      const { key } = columns[at]!;
      setSort(previous => ({ key, direction: (previous?.key === key ? previous.direction === "ascending" : numeric[at]) ? "descending" : "ascending" }));
    },
    rows,
    count: sorted.length,
    more: sorted.length > FEW,
    waiting: coming && !query ? Math.max(0, Math.min(expected, FEW) - rows.length) : 0,
    numeric,
  };
}
