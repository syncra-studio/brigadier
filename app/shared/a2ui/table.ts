import { useState } from "react";
import { fields, httpsHref, records, scalar, string } from "./surface";

type Cell = { text: string; href?: string; number?: number };
type Column = { key: string; label: string; sortable: boolean };
export type TableData = { columns: Column[]; cells: Cell[][] };
export type TableProps = TableData & { title?: string; searchable?: boolean };

export function table(columns: unknown, rows: unknown): TableData {
  const headings = records(columns).slice(0, 12)
    .filter(column => typeof column.key === "string" && typeof column.label === "string")
    .map(column => ({ key: string(column.key), label: string(column.label), sortable: column.sortable === true }));
  return {
    columns: headings,
    cells: records(rows).map(row => headings.map(({ key }) => {
      const value = Object.hasOwn(row, key) ? row[key] : undefined;
      if (typeof value === "number") return { text: scalar(value), number: value };
      if (value && typeof value === "object") {
        const link = fields(value);
        return { text: string(link.text), href: httpsHref(link.href) };
      }
      return { text: scalar(value) };
    })),
  };
}

type Direction = "ascending" | "descending";
type Sort = { key: string; direction: Direction };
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
export function useTable({ columns, cells, searchable }: TableData & { searchable?: boolean }) {
  const [query, search] = useState("");
  const [sort, setSort] = useState<Sort>();
  const by = sort ? columns.findIndex(column => column.sortable && column.key === sort.key) : -1;
  const active = by === -1 ? undefined : sort;
  const tokens = searchable ? query.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  const rows = tokens.length ? cells.filter(row => tokens.every(token => row.some(cell => cell.text.toLowerCase().includes(token)))) : cells;
  return {
    query,
    search,
    sort: active,
    order: (key: string) => setSort(previous => previous?.key === key && previous.direction === "ascending"
      ? { key, direction: "descending" }
      : { key, direction: "ascending" }),
    rows: active ? rows.slice().sort((a, b) => compare(a[by]!, b[by]!, active.direction)) : rows,
  };
}
