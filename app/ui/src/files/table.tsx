import { useMemo, useState } from "react";

import { isNumeric, parseTable } from "../../../shared/table";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { spacingPx } from "../components/tooltip";
import { FILE_WORDS } from "../../../shared/files";

/** A row's height in the theme's steps, as `h-7`. */
const ROW = 7;
/** Rows drawn past each edge of the view, so a quick scroll doesn't outrun them. */
const PAST = 20;
/** shortcut: only this many columns are drawn; window them too if wider tables turn up. */
const COLUMNS = 200;

/** A CSV or TSV as a table: its first row a header that stays, only the rows in view drawn. A cut file's last row, likely half of one, is left out. */
export function TableView({ text, path, truncated }: { text: string; path: string; truncated: boolean }) {
  const { head, rows, columns, all } = useMemo(() => {
    const [head = [], ...rows] = parseTable(text, path);
    if (truncated) rows.pop();
    const all = rows.reduce((most, row) => Math.max(most, row.length), head.length);
    // Some from all through it, as a count's last rows are its widest.
    const every = Math.ceil(rows.length / 500);
    const sample = rows.filter((_, at) => at % every === 0 || at === rows.length - 1);
    const columns = Array.from({ length: Math.min(all, COLUMNS) }, (_, at) => {
      const cells = sample.map((row) => row[at] ?? "");
      const longest = cells.reduce((most, cell) => Math.max(most, cell.length), (head[at] ?? "").length);
      // In the theme's steps: a digit's width a letter, and the cell's own padding.
      return { width: Math.ceil(Math.min(Math.max(longest, 5), 40) * 2.25) + 6, numeric: isNumeric(cells) };
    });
    return { head, rows, columns, all };
  }, [text, path, truncated]);
  const step = useMemo(spacingPx, []);
  const height = ROW * step;
  const [top, setTop] = useState(0);
  // The screen's height, not the view's: one the window grows into needs no measuring.
  const shown = Math.ceil(window.screen.height / height) + PAST * 2;
  const start = Math.max(0, Math.min(top - PAST, rows.length - shown));
  const end = Math.min(rows.length, start + shown);
  if (head.length === 0) return <EmptyState variant="centered" as="div" title={FILE_WORDS.empty} className="m-auto" />;
  const numbers = String(rows.length).length * 2 + 8;
  const cell = "truncate border-b border-border px-3";
  return (
    <>
      <div
        data-selectable
        tabIndex={0}
        role="region"
        aria-label="Table"
        onScroll={(event) => setTop(Math.floor(event.currentTarget.scrollTop / height))}
        className="min-h-0 flex-1 overflow-auto text-label outline-none focus-visible:focus-ring"
      >
        <table aria-rowcount={rows.length + 1} width={(numbers + columns.reduce((sum, { width }) => sum + width, 0)) * step} className="table-fixed border-separate border-spacing-0">
          <colgroup>
            <col width={numbers * step} />
            {columns.map(({ width }, at) => (
              // Columns never reorder.
              <col key={at} width={width * step} />
            ))}
          </colgroup>
          <thead>
            <tr aria-rowindex={1} className="h-8">
              <td className="sticky top-0 border-b border-border ground-fill" />
              {columns.map(({ numeric }, at) => (
                <th key={at} scope="col" title={head[at]} className={cx(cell, "sticky top-0 ground-fill font-medium text-foreground", numeric ? "text-end" : "text-start")}>
                  {head[at]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {start > 0 && (
              <tr aria-hidden>
                <td height={start * height} className="p-0" />
              </tr>
            )}
            {rows.slice(start, end).map((row, offset) => (
              <tr key={start + offset} aria-rowindex={start + offset + 2} className="h-7">
                <td className={cx(cell, "text-end text-xs text-muted-foreground tabular-nums select-none")}>{start + offset + 1}</td>
                {columns.map(({ numeric }, at) => (
                  <td key={at} title={row[at]} className={cx(cell, numeric && "text-end tabular-nums")}>
                    {row[at]}
                  </td>
                ))}
              </tr>
            ))}
            {end < rows.length && (
              <tr aria-hidden>
                <td height={(rows.length - end) * height} className="p-0" />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="shrink-0 border-t border-border px-4 py-1.5 text-xs text-muted-foreground tabular-nums">
        {rows.length.toLocaleString()} {rows.length === 1 ? "row" : "rows"} · {all.toLocaleString()} {all === 1 ? "column" : "columns"}
        {all > COLUMNS && `, the first ${COLUMNS} shown`}
      </p>
    </>
  );
}
