import { useState } from "react";
import { fields, httpsHref, records, scalar, string } from "./surface";

const TONES = ["secondary", "success", "warning", "destructive"] as const;
/** `detail`: a muted second line; `narrow`: one shown only where the `wide` columns are left out. `number` is what it sorts by. */
type Cell = { text: string; href?: string; number?: number; detail?: string; narrow?: string; tone?: (typeof TONES)[number] };
/** `width`: its share of the table, in percent. */
type Column = { key: string; label: string; sortable: boolean; width?: number; wide?: boolean };
export type TableData = { columns: Column[]; cells: Cell[][] };
export type TableProps = TableData & { title?: string; searchable?: boolean };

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
export type Sort = { key: string; direction: Direction };

/** The column a table opens sorted by. */
export function sorting(value: unknown): Sort | undefined {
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

/** Search and sort are local view state. The saved widget rows keep their original order and values. */
export function useTable({ columns, cells, searchable, start }: TableData & { searchable?: boolean; start?: Sort }) {
  const [query, search] = useState("");
  const [sort, setSort] = useState(start);
  const by = sort ? columns.findIndex(column => column.sortable && column.key === sort.key) : -1;
  const active = by === -1 ? undefined : sort;
  const tokens = searchable ? query.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  const rows = tokens.length ? cells.filter(row => tokens.every(token => row.some(cell => `${cell.text} ${cell.detail ?? ""}`.toLowerCase().includes(token)))) : cells;
  return {
    query,
    search,
    sort: active,
    order: (key: string, first: Direction = "ascending") => setSort(previous => previous?.key === key
      ? { key, direction: previous.direction === "ascending" ? "descending" : "ascending" }
      : { key, direction: first }),
    rows: active ? rows.slice().sort((a, b) => compare(a[by]!, b[by]!, active.direction)) : rows,
  };
}
