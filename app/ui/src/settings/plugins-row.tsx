import type { MouseEvent, ReactNode } from "react";

import { cx } from "../components/cx";
import { ChevronDown, Plugin as PluginIcon } from "../icons";
import { PluginMark } from "./plugins-marks";
import { holds, KIND, partOf, type Thing } from "./plugins-things";

/** The searched words, marked where they stand. */
export function Marked({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (!query.trim() || at < 0) return <>{text}</>;
  const end = at + query.trim().length;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-xs bg-find-match text-foreground">{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

export function Mark({ thing }: { thing: Thing }) {
  if (thing.kind === "plugin" && !thing.logo)
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-fill-subtle">
        <PluginIcon aria-hidden className="size-4.5 text-group-orange" />
      </span>
    );
  // From an open list or typed in, a maker's mark comes only from its own address: anyone can name a server "linear" [D437].
  return <PluginMark item={{ kind: thing.kind, name: thing.entry || thing.items.length ? thing.name : "", detail: thing.source, logo: thing.logo, icon: thing.icon }} exact={!thing.entry && !thing.items.length} />;
}

/** A click anywhere on a row opens it, but on its own controls; its name's button is the keyboard's and a screen reader's. */
const opensBy = (onOpen: () => void) => (event: MouseEvent) => {
  if (!(event.target instanceof Element && event.target.closest('button, input, [role="switch"]'))) onOpen();
};

/** Where a row stands in Browse's columns, one shelf to each. */
export type Place = { column: number; line: number };

/** One thing on one row, yours or new: what it is, what it does, and its one control. Its row opens it in place. */
export function Row({ thing, query, open, onOpen, action, end, warn, count, place }: { thing: Thing; query: string; open: boolean; onOpen: () => void; /** The one button that fixes it: a line of its own where the row is narrow. */ action?: ReactNode; end: ReactNode; warn?: ReactNode; /** Says how much a plugin holds. */ count?: boolean; place?: Place }) {
  const part = partOf(thing, query);
  return (
    <div
      data-row={thing.id}
      data-column={place?.column}
      data-line={place?.line}
      onClick={opensBy(onOpen)}
      className={cx("flex min-w-0 scroll-mt-24 cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 rounded-control px-3 py-2.75 transition-colors", open ? "bg-fill" : "hover:bg-fill-subtle", place && "@reading:shelf-cell")}
    >
      <button type="button" aria-expanded={open} onClick={onOpen} className={cx("flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-control text-start transition-opacity focus-visible:focus-ring", !thing.on && "opacity-disabled")}>
        <Mark thing={thing} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium">
              <Marked text={thing.name} query={query} />
            </span>
            <span className="shrink-0 text-xs text-faint-foreground">
              {KIND[thing.kind]}
              {count && <span className="hidden @card-one-row:inline"> with {holds(thing)}</span>}
            </span>
            <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 text-faint-foreground transition-all", open && "rotate-180")} />
          </span>
          <span className="truncate text-xs text-quiet-foreground">
            {part ? (
              <>
                {part.word}:{" "}
                <span className="text-foreground">
                  <Marked text={part.name} query={query} />
                </span>
                {part.line && (
                  <>
                    , <Marked text={part.line.charAt(0).toLowerCase() + part.line.slice(1)} query={query} />
                  </>
                )}
              </>
            ) : (
              <>
                {warn}
                {warn && thing.line && " · "}
                {thing.line}
              </>
            )}
          </span>
        </span>
      </button>
      {action && <span className="order-last flex basis-full items-center ps-12 @card-one-row:order-none @card-one-row:basis-auto @card-one-row:ps-0">{action}</span>}
      {end}
    </div>
  );
}
