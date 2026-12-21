import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { Input } from "../components/input";
import { NavFold } from "../components/nav";
import { ArrowLeft, ChevronRightAlt } from "../icons";
import { Search } from "../icons/tab";
import { HIDE_ON_HOVER } from "../sidebar/row";
import { Line } from "./source/rows";

/*
 * The summary as one card: a line for each thing the chat has, one open at a time with its first few rows, and the plan
 * at its foot. "Show all" turns the whole card into that one list, until Back.
 */

/** The line open in each session's card, by session: hiding the card unmounts it, and it comes back as it was left. */
const opened = new Map<string, string | null>();

type Faces = {
  open: string | null;
  toggle: (id: string) => void;
  /** The list the card shows whole, and the last one it did, drawn while the card folds back. */
  list: string | null;
  last: string | null;
  setList: (change: (list: string | null) => string | null) => void;
  showAll: (id: string) => void;
  query: string;
  setQuery: (query: string) => void;
  /** Where a whole list is drawn. */
  place: HTMLElement | null;
};
const FacesContext = createContext<Faces | null>(null);

/** Whether the card's line `id` is open, and its click. */
export function useCardOpen(id: string) {
  const { open, toggle } = useContext(FacesContext)!;
  return { open: open === id, toggle: () => toggle(id) };
}

/** What scrolls inside the card, fading at its ends while there's more. */
export const SCROLLS = "hide-scrollbar flex min-h-0 flex-col overflow-y-auto scroll-edge-fade edge-fade-group *:shrink-0";

/** One of the card's two faces, all its lines or one whole list: as one folds away the other opens. */
const Face = ({ shown, children }: { shown: boolean; children: ReactNode }) => (
  <div inert={!shown} className="min-h-0 fold-motion">
    <div className="flex min-h-0 flex-col overflow-hidden">{children}</div>
  </div>
);

/** `floating`: over the thread, so it lifts off it; else it lies on the page with the composer's quiet edge. */
export function CardFaces({ owner, floating, children }: { owner: string; floating: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => opened.get(owner) ?? null);
  const [list, setList] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLElement>(null);
  const toggle = (id: string) => {
    const next = open === id ? null : id;
    opened.set(owner, next);
    setOpen(next);
  };
  const showAll = (id: string) => (setList(id), setLast(id), setQuery(""));
  // The keyboard goes with the card: to Back, and from there to the row that opened it.
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (before.current === list) return;
    root.current?.querySelector<HTMLElement>(list ? "[data-back]" : `[data-all="${before.current}"] button`)?.focus({ preventScroll: true });
    before.current = list;
  }, [list]);
  return (
    <section
      ref={root}
      aria-label="Summary"
      onKeyDown={(event) => {
        // A menu's own Escape comes through here too, from outside the card.
        if (event.key !== "Escape" || !list || !event.currentTarget.contains(event.target as Node)) return;
        event.stopPropagation();
        setList(null);
      }}
      className={cx("pointer-events-auto flex max-h-full min-h-0 w-75 max-w-full flex-col rounded-composer p-2 glass", !floating && "shadow-composer")}
    >
      <FacesContext.Provider value={{ open, toggle, list, last, setList, showAll, query, setQuery, place }}>
        <Face shown={!list}>{children}</Face>
        <Face shown={list !== null}>
          <div ref={setPlace} className="contents" />
        </Face>
      </FacesContext.Provider>
    </section>
  );
}

/** Whether a line is open, shown while it's pointed at or open. */
export const Turn = ({ open }: { open: boolean }) => (
  <ChevronRightAlt aria-hidden className={cx("size-icon-xs shrink-0 text-muted-foreground chevron-motion", open ? "rotate-90" : "opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100")} />
);

/** What a line shows of a long list, and up to how many it shows whole. */
export const FEW = 4;
export const WHOLE = 6;
const few = <T,>(items: readonly T[]) => (items.length > WHOLE ? items.slice(0, FEW) : items);

/**
 * One of the card's lines: what it is, what it comes to (`sum`, giving way to `action` on hover), and its rows under it
 * when opened: `items` whole while few, else the first ones and "Show all". The whole list is searched by `named`.
 * `short` and `whole` draw their own rows in place of those; `after` ends the opened rows.
 */
export function CardLine<T>({ id, icon, label, sum, action, items, row, named, short, whole, hug = false, after }: {
  id: string;
  icon: ReactNode;
  label: string;
  sum: ReactNode;
  action?: ReactNode;
  items: readonly T[];
  row: (item: T) => ReactNode;
  named: (item: T) => string;
  short?: ReactNode;
  /** The whole list's rows, of those the search found; `searching` while it has words. */
  whole?: (found: readonly T[], searching: boolean) => ReactNode;
  /** Its whole list only as tall as its rows, for one mostly folded away. */
  hug?: boolean;
  after?: ReactNode;
}) {
  const { list, last, setList, showAll, query, setQuery, place } = useContext(FacesContext)!;
  const { open, toggle } = useCardOpen(id);
  // Gone while its list is up, the card goes back to its lines.
  useEffect(() => () => setList((now) => (now === id ? null : now)), [id, setList]);
  const words = query.trim().toLowerCase();
  const found = words && last === id ? items.filter((item) => named(item).toLowerCase().includes(words)) : items;
  return (
    <div>
      <div className="group/row flex min-w-0 items-center rounded-row hover:bg-fill has-data-popup-open:bg-fill">
        <button type="button" aria-expanded={open} onClick={toggle} className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row px-2 text-start text-label text-foreground focus-visible:focus-ring">
          <span aria-hidden className="flex w-5 shrink-0 items-center justify-center text-muted-foreground svg:size-4">
            {icon}
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <span className="truncate">{label}</span>
            <Turn open={open} />
          </span>
          <span className={cx("flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums", Boolean(action) && HIDE_ON_HOVER)}>{sum}</span>
        </button>
        {action && <span className="hidden shrink-0 items-center pe-1 group-hover/row:flex group-has-focus-visible/row:flex has-data-popup-open:flex">{action}</span>}
      </div>
      <NavFold open={open}>
        <div className="flex flex-col ps-7 pb-1.5">
          {short ?? few(items).map(row)}
          {items.length > WHOLE && (
            <div data-all={id}>
              <Line onClick={() => showAll(id)} className="text-muted-foreground">
                Show all {items.length}
              </Line>
            </div>
          )}
          {after}
        </div>
      </NavFold>
      {place &&
        last === id &&
        createPortal(
          <List label={label} count={items.length} hug={hug} action={action} query={query} onQuery={setQuery} onBack={() => setList(() => null)}>
            {found.length > 0 ? (whole?.(found, Boolean(words)) ?? found.map(row)) : <p className="px-2 py-1.5 text-label wrap-anywhere text-muted-foreground">Nothing matches “{query.trim()}”</p>}
          </List>,
          place,
        )}
    </div>
  );
}

/** From how many rows a list gets a search field, and keeps one height while it's searched. */
const LONG = 8;

/** One line's whole list, in the card's place: Back with its name, a search once it's long, and its rows scrolling. */
function List({ label, count, action, hug, query, onQuery, onBack, children }: { label: string; count: number; action?: ReactNode; hug: boolean; query: string; onQuery: (query: string) => void; onBack: () => void; children: ReactNode }) {
  const long = count > LONG;
  return (
    <>
      <div className="flex shrink-0 items-center rounded-row pe-1 hover:bg-fill has-data-popup-open:bg-fill">
        <button type="button" data-back aria-label={`Back from ${label}`} onClick={onBack} className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row px-2 text-start text-label focus-visible:focus-ring">
          <span aria-hidden className="flex w-5 shrink-0 items-center justify-center text-muted-foreground svg:size-4">
            <ArrowLeft />
          </span>
          <span className="truncate font-medium text-foreground">{label}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">{count}</span>
        </button>
        {action}
      </div>
      {long && (
        <div className="relative mx-1 my-1.5 shrink-0">
          <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-icon-sm -translate-y-1/2 text-quiet-foreground" />
          <Input value={query} onChange={(event) => onQuery(event.currentTarget.value)} placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} spellCheck={false} autoComplete="off" className="ps-8" />
        </div>
      )}
      <div className={cx(SCROLLS, long && (hug ? "max-h-96" : "h-96"))}>{children}</div>
    </>
  );
}
