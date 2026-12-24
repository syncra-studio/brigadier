import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { copyWords } from "../../../shared/code";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { Sheet } from "../components/dialog";
import { TooltipIconButton } from "../components/icon-button";
import { Expand } from "../icons";

/** The drawn table as plain cells, for a spreadsheet: each cell's words, a formula's as written. */
function cells(table: HTMLTableElement): string {
  const plain = document.createElement("table");
  for (const row of table.rows) {
    const to = plain.insertRow();
    for (const cell of row.cells) {
      const words = cell.cloneNode(true) as HTMLElement;
      for (const br of words.querySelectorAll("br")) br.replaceWith("\n");
      const at = to.appendChild(document.createElement(cell.localName));
      (words.textContent ?? "").split("\n").filter((line) => line.trim()).forEach((line, n) => at.append(...(n ? [document.createElement("br"), line.trim()] : [line.trim()])));
    }
  }
  return plain.outerHTML;
}

/** A box that scrolls sideways when what's in it is wider: its edges fade, and Tab reaches it so the arrow keys move it. */
function Scroller({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const at = box.current!;
    const observer = new ResizeObserver(() => setOver(at.scrollWidth > at.clientWidth + 1 || at.scrollHeight > at.clientHeight + 1));
    observer.observe(at);
    observer.observe(at.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} {...(over && { tabIndex: 0, role: "region", "aria-label": "Table" })} className={cx("scroll-edge-fade-x focus-visible:focus-ring", className)}>
      {children}
    </div>
  );
}

/**
 * A reply's table. Once written (`live` over) it offers Copy, as cells and as its Markdown (`source`), and Expand, in
 * the room its last header cell always keeps for them (markdown.css), so nothing moves as they come.
 */
export function Table({ children, source, live }: { children: ReactNode; source: string; live: boolean }) {
  const table = useRef<HTMLTableElement>(null);
  const [open, setOpen] = useState(false);
  const copy = <CopyButton text={source} write={() => navigator.clipboard.write([new ClipboardItem({ "text/plain": source, "text/html": cells(table.current!) })])} tooltip={copyWords(false)} copiedTooltip={copyWords(true)} size="icon-xs" />;
  return (
    <div className="table-frame group/table">
      <Scroller className="overflow-x-auto">
        <table ref={table}>{children}</table>
      </Scroller>
      {!live && (
        <div className="absolute end-0 top-1 flex rounded-icon-button bg-background opacity-0 transition-opacity group-focus-within/table:opacity-100 group-hover/table:opacity-100">
          {copy}
          <TooltipIconButton tooltip="Expand" size="icon-xs" onClick={() => setOpen(true)}>
            <Expand />
          </TooltipIconButton>
        </div>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="Table">
        <div className="flex h-12 shrink-0 items-center gap-2 ps-5">
          <span className="text-sm font-medium">Table</span>
          <span className="ms-auto">{copy}</span>
        </div>
        <Scroller className="markdown table-large min-h-0 flex-1 overflow-auto">
          <table>{children}</table>
        </Scroller>
      </Sheet>
    </div>
  );
}
