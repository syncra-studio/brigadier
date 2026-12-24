import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { cx } from "../../components/cx";
import { ROW_FILL } from "../../components/nav";
import { InfoTip } from "../../components/thread/tip";
import { Warning } from "../../icons";
import { HIDE_ON_HOVER } from "../../sidebar/row";

/** A card row, 28 tall at the sidebar row's radius, and its hover the sidebar row's (ROW_FILL). */
const ROW = "flex h-7 w-full min-w-0 items-center gap-2 rounded-row px-2 text-start text-label";

/**
 * One row of the card, 28 tall [D139]: an icon in a 20 wide slot, the words and what ends them.
 * `onClick` makes it a button with the row's hover. `action`: what shows over its end on hover (a Stop, a "…"),
 * the row keeping its hover meanwhile.
 */
export function Line({ icon, end, onClick, action, title, className, children }: { icon?: ReactNode; end?: ReactNode; onClick?: (event: MouseEvent<HTMLElement>) => void; action?: ReactNode; title?: string; className?: string; children: ReactNode }) {
  const Tag = onClick ? "button" : "div";
  const row = (
    <Tag
      {...(onClick && { type: "button" as const, onClick })}
      title={title}
      className={cx(
        ROW,
        onClick && cx("cursor-pointer", action ? "focus-visible:focus-ring" : ROW_FILL),
        className,
      )}
    >
      {icon && <span aria-hidden className="flex min-w-5 shrink-0 items-center justify-center svg:size-4">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end && (
        <span className={cx("flex shrink-0 items-center gap-1.5 text-label text-muted-foreground tabular-nums", Boolean(action) && HIDE_ON_HOVER)}>
          {end}
        </span>
      )}
    </Tag>
  );
  if (!action) return row;
  return (
    // The fill is the whole row's, its action beside the words in place of its end, as a sidebar row's.
    <div className="group/row relative flex min-w-0 items-center rounded-row hover:bg-fill has-data-popup-open:bg-fill">
      {row}
      {/* Out of sight, not `hidden`: Tab couldn't move from the row to it. */}
      <span data-slot="summary-row-action" className="sr-only shrink-0 group-hover/row:not-sr-only group-has-focus-visible/row:not-sr-only has-data-popup-open:not-sr-only">
        <span className="flex items-center gap-0.5 pe-1">{action}</span>
      </span>
    </div>
  );
}

/**
 * The list: the first 5, then "Show N more", 5 at a time [D139]. `fold`: the first that many, then all the rest
 * and "Show less" back to them, the one row taking turns, so it keeps the focus.
 */
export function Rows<T>({ items, fold, children }: { items: readonly T[]; fold?: number; children: (item: T, index: number) => ReactNode }) {
  const first = fold ?? 5;
  const [shown, setShown] = useState(first);
  const less = fold !== undefined && shown > fold && items.length > fold;
  return (
    <>
      {items.slice(0, shown).map(children)}
      {(less || items.length > shown) && (
        <Line
          onClick={({ currentTarget, detail }) => {
            flushSync(() => setShown(less ? first : fold ? Infinity : shown + 5));
            // A key (detail 0) keeps its focus in view; a click on more keeps the new rows under the pointer.
            if (less || detail === 0) currentTarget.scrollIntoView({ block: "nearest" });
          }}
          className="text-muted-foreground"
        >
          {less ? "Show less" : `Show ${items.length - shown} more`}
        </Line>
      )}
    </>
  );
}

/** "+62 −8": lines added and removed, each only when there are some. */
export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      {added > 0 && <span className="text-success">+{added}</span>}
      {added > 0 && removed > 0 ? " " : ""}
      {removed > 0 && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

/**
 * The card's one note line (main moved, waiting, merged on this machine, the checkout's truth): one line at most,
 * ending in an ellipsis and the kit's InfoTip when it doesn't fit [D1198]. `warn`: the user has something to do.
 */
export function Note({ text, warn = false }: { text: string; warn?: boolean }) {
  const words = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = words.current;
    if (element) setCut(element.scrollWidth > element.clientWidth);
  }, [text]);
  return (
    <p className={cx("flex min-w-0 items-center gap-1 pb-1 text-xs", warn ? "text-warning" : "text-muted-foreground")}>
      {warn && <Warning className="size-icon-xs shrink-0" />}
      <span ref={words} className="min-w-0 truncate">
        {text}
      </span>
      {cut && <InfoTip text={text} />}
    </p>
  );
}
