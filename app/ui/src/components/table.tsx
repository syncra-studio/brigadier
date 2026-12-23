import { useContext, useEffect, useState } from "react";

import { sorting, type TableProps, useTable } from "../../../shared/a2ui/table";
import { WIDGET_WORDS as W } from "../../../shared/a2ui/words";
import { TABLE_WORDS } from "../../../shared/words";
import { ArrowDown, ArrowDownUp, ArrowUp } from "../icons";
import { KeptHold } from "../thread/kept";
import { Anchor } from "../thread/markdown";
import { Badge } from "./badge";
import { Button } from "./button";
import { cx } from "./cx";
import { Input } from "./input";
import { Skeleton } from "./skeleton";

/** How many rows show before the rest is asked for. */
const FEW = 5;
/** From this many rows on it can be searched, unless it says otherwise. */
const MANY = 8;
/** A number with at most a short unit: "1,940 ms", "$12", "71%". */
const NUMERIC = /^[^\p{L}]*\d[^\p{L}]*\p{L}{0,3}$/u;

type Cell = TableProps["cells"][number][number];

function Shown({ cell }: { cell: Cell }) {
  const words = cell.text || cell.href || "";
  return (
    <span className="animate-fade-in motion-reduce:animate-none">
      {cell.href ? <Anchor href={cell.href} className="rounded-badge text-link hover:text-link-hover focus-visible:focus-ring">{words}</Anchor>
        : cell.tone && words ? <Badge variant={cell.tone}>{words}</Badge> : words}
      {cell.detail && <span className="block text-xs text-muted-foreground">{cell.detail}</span>}
      {cell.narrow && <span className="hidden text-xs text-muted-foreground @max-card-narrow:block">{cell.narrow}</span>}
    </span>
  );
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

/** A table on the page itself: a few rows, then the rest on request, in the chat's own scroll. */
export function Table({ label, columns, cells, searchable, sort, expected = 0 }: TableProps & {
  /** What its rows are, for its search: "crashes". */
  label: string;
  sort?: unknown;
  /** How many rows it will have once all have come. */
  expected?: number;
}) {
  const find = searchable ?? cells.length >= MANY;
  const table = useTable({ columns, cells, searchable: find, start: sorting(sort) });
  const [all, setAll] = useState(false);
  const hold = useContext(KeptHold);
  const coming = useComing(cells.length, expected);
  if (!columns.length) return null;
  const rows = all ? table.rows : table.rows.slice(0, FEW);
  const waiting = coming && !table.query ? Math.max(0, Math.min(expected, FEW) - rows.length) : 0;
  const numeric = columns.map((_, at) => {
    const filled = cells.map((row) => row[at]!).filter((cell) => cell.text);
    return filled.length > 0 && filled.every((cell) => cell.number !== undefined && cell.text.length <= 24 && NUMERIC.test(cell.text));
  });
  // With widths given it always fits; without, a wide one scrolls sideways.
  const fits = columns.some((column) => column.width);
  const place = (at: number) => cx("px-2 first:ps-0 last:pe-0 @max-card-narrow:px-1", numeric[at] ? "text-end tabular-nums" : "text-start", columns[at]!.wide && "@max-card-narrow:hidden");
  const search = label ? W.search(label) : TABLE_WORDS.search;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {find && <div className="w-56 max-w-full pb-1"><Input type="search" aria-label={search} placeholder={search} value={table.query} onValueChange={table.search} /></div>}
      <div className={cx("min-w-0", !fits && "overflow-x-auto")}>
        <table aria-label={label || undefined} aria-busy={waiting > 0} className={cx("w-full border-collapse text-sm", fits && "table-fixed")}>
          {fits && <colgroup>{columns.map(({ width, wide }, at) => <col key={at} width={width && `${width}%`} className={cx(wide && "@max-card-narrow:hidden")} />)}</colgroup>}
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              {columns.map(({ key, label: name, sortable }, at) => {
                const direction = table.sort?.key === key ? table.sort.direction : undefined;
                const Icon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowDownUp;
                return (
                  <th key={at} scope="col" aria-sort={direction} className={cx(place(at), "pb-2 font-normal")}>
                    {sortable ? (
                      <button type="button" aria-label={W.sortBy(name)} onClick={() => table.order(key, numeric[at] ? "descending" : "ascending")}
                        className={cx("group inline-flex max-w-full cursor-pointer items-center gap-1 rounded-badge whitespace-nowrap @max-card-narrow:gap-0.5 hover:text-foreground focus-visible:focus-ring", direction && "text-foreground")}>
                        <span className="min-w-0 truncate">{name}</span><Icon aria-hidden className={cx("size-icon-xs shrink-0", !direction && "text-row-chevron group-hover:text-foreground")} />
                      </button>
                    ) : name}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-b border-table-rule last:border-b-0">
                {row.map((cell, at) => <td key={at} className={cx(place(at), "py-2.5 align-top text-chat-foreground", fits ? "wrap-anywhere" : "wrap-break-word")}><Shown cell={cell} /></td>)}
              </tr>
            ))}
            {Array.from({ length: waiting }, (_, index) => (
              <tr key={`waiting-${index}`} aria-hidden className="border-b border-table-rule last:border-b-0">
                {columns.map((_, at) => (
                  <td key={at} className={cx(place(at), "py-2.5 align-top")}>
                    <div className={cx("flex h-5 items-center", numeric[at] && "justify-end")}><Skeleton className="h-3.5 w-14 max-w-full" /></div>
                    {cells.some((row) => row[at]!.detail) && <div className="flex h-4 items-center"><Skeleton className="h-3 w-24 max-w-full" /></div>}
                  </td>
                ))}
              </tr>
            ))}
            {!rows.length && !waiting && table.query && <tr><td colSpan={columns.length} className="py-2.5 text-muted-foreground"><span role="status">{TABLE_WORDS.empty}</span></td></tr>}
          </tbody>
        </table>
      </div>
      {table.rows.length > FEW && <Button variant="link-blue" size="inline" className="w-fit" aria-expanded={all} onClick={() => { hold(); setAll(!all); }}>{all ? W.showFewer : W.showAll(table.rows.length)}</Button>}
    </div>
  );
}
