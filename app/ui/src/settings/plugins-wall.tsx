import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { Segmented } from "../components/segmented";
import { DotsHorizontal, Globe, ListBullets, MagnifyingGlassSearch, PauseCircle, Play, Plus, Spinner, Trash, XCircleFilled } from "../icons";
import { useProjects } from "../projects/projects";
import { ProjectBadge } from "../sidebar/row";
import { needs, PAD, type Panel as PanelOf, pack } from "./plugins-groups";
import { AddonMark } from "./plugins-marks";
import type { Show } from "./plugins-nav";
import { isOn, needsYou, type Own, partsOf, someOn, type Thing } from "./plugins-things";

/* The Add-ons page's wall: what your agents can do, each a panel of the add-ons that let them. */

export const NAME: Record<Show, string> = { all: "All", plugin: "Plugins", skill: "Skills", server: "Servers" };
const TITLE: Record<Show, string> = { all: "Your agents can", plugin: "With plugins, your agents can", skill: "With skills, your agents can", server: "With servers, your agents can" };
const IS: Record<Exclude<Show, "all">, string> = {
  plugin: "A plugin is a ready-made pack: skills, a server, or both, added in one go.",
  skill: "A skill is a page of know-how your agents read before they do a job.",
  server: "A server lets your agents into another app, to look things up and get things done there.",
};

/** What a tile's buttons do. */
export type WallActs = {
  open: (key: string) => void;
  toggle: (thing: Thing) => void;
  remove: (thing: Thing) => void;
  restore: (thing: Thing) => void;
  add: (thing: Thing) => void;
  signIn: (thing: Thing) => void;
  /** The one being added, by key. */
  adding: string | null;
  /** The sign-ins going on, by library key. */
  busy: Record<string, string>;
};

/** How wide the wall is now. */
function useWidth() {
  const [width, setWidth] = useState(1072);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const see = new ResizeObserver(() => setWidth(el.clientWidth));
    see.observe(el);
    return () => see.disconnect();
  }, []);
  return [ref, width] as const;
}

// Each kind's shape, small: the filter says what the shapes on the wall mean.
const DOT = { plugin: "rounded-xs bg-current", skill: "rounded-capsule bg-current", server: "rounded-xs border-2 border-current" };
const choice = (kind: keyof typeof DOT) => ({
  value: kind,
  label: (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className={cx("size-2.5", DOT[kind])} />
      {NAME[kind]}
    </span>
  ),
});
const SHOWS: { value: Show; label: ReactNode }[] = [{ value: "all", label: "All" }, choice("plugin"), choice("skill"), choice("server")];

export function Wall({
  show,
  onShow,
  query,
  onQuery,
  onEnter,
  panels,
  own,
  found,
  none,
  beyond,
  later,
  acts,
}: {
  show: Show;
  onShow: (next: Show) => void;
  query: string;
  onQuery: (next: string) => void;
  onEnter: () => void;
  panels: { can: PanelOf[]; cant: PanelOf[]; gone: PanelOf };
  /** Brigadier's own, at the wall's width; null where none show. */
  own: ((width: number) => ReactNode) | null;
  found: PanelOf;
  /** Said where a search finds nothing. */
  none: string | null;
  beyond: ReactNode;
  /** What they can't yet, brought into view when asked for. */
  later: RefObject<HTMLElement | null>;
  acts: WallActs;
}) {
  const [wall, width] = useWidth();
  const [all, setAll] = useState(false);
  const asked = Boolean(query.trim());
  const can = pack(panels.can, width);
  const cant = pack(panels.cant, width);
  const first = all || asked ? cant : cant.slice(0, 1);
  const rows = (packed: PanelOf[][], hollow = false) => <div className="mt-4 flex flex-col gap-2.5">{packed.map((row) => <Row key={row[0]!.can} row={row} width={width} hollow={hollow} acts={acts} />)}</div>;
  return (
    <div className="px-5 pt-2 pb-14 @card-one-row:px-10">
      <div ref={wall}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <h1 className="text-page-title text-muted-foreground">{own ? "Made by Brigadier" : asked && can.length === 0 ? "Search" : TITLE[show]}</h1>
          <SearchField show={show} onShow={onShow} query={query} onQuery={onQuery} onEnter={onEnter} />
        </div>
        {show !== "all" && <p className="mt-1 text-base text-muted-foreground">{IS[show]}</p>}
        {own?.(width)}
        {own && can.length > 0 && <h2 className="mt-8 text-page-title text-muted-foreground">{TITLE[show]}</h2>}
        {can.length > 0 && rows(can)}
        {!asked && can.length === 0 && <p className="mt-4 text-base text-muted-foreground">Nothing of yours yet. Add one below, or paste a link above.</p>}
        {first.length > 0 && (
          <section ref={later} aria-label="They can’t yet" className="scroll-mt-4">
            <header className="mt-9 flex items-baseline justify-between">
              <h2 className="text-page-title text-muted-foreground">They can’t yet</h2>
              {!asked && cant.length > 1 && (
                <Button variant="link-blue" size="inline" className="text-sm!" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? "Show fewer" : "Show all"}
                </Button>
              )}
            </header>
            {rows(first, true)}
          </section>
        )}
        {panels.gone.things.length > 0 && rows([[panels.gone]], true)}
        {none && <p className="mt-8 text-base text-muted-foreground">{none}</p>}
        {beyond}
        {found.things.length > 0 && rows([[found]], true)}
      </div>
    </div>
  );
}

/** The page's one search, and its filter; ⌘F and / go to it, Escape empties it first. */
function SearchField({ show, onShow, query, onQuery, onEnter }: { show: Show; onShow: (next: Show) => void; query: string; onQuery: (next: string) => void; onEnter: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      // A dialog over the page has the keys.
      const front = [...document.querySelectorAll('[data-slot="dialog-content"]')].pop();
      if (front && !front.contains(field.current)) return;
      const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea");
      if (!(event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey)) && !(event.key === "/" && !typing)) return;
      event.preventDefault();
      event.stopPropagation();
      field.current?.focus();
      field.current?.select();
    };
    addEventListener("keydown", keys, true);
    return () => removeEventListener("keydown", keys, true);
  }, []);
  return (
    <div className="flex min-h-12 max-w-160 min-w-0 shrink grow basis-143 cursor-text flex-wrap items-center gap-x-3 rounded-capsule bg-fill ps-4.5 pe-2.5 text-base has-typing:focus-ring" onClick={(event) => event.target === event.currentTarget && field.current?.focus()}>
      <MagnifyingGlassSearch aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <input
        ref={field}
        value={query}
        placeholder="Search, or paste a link"
        aria-label="Search everything, yours and new"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        className="h-12 min-w-0 flex-1 basis-40 bg-transparent outline-none placeholder:text-muted-foreground"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) return event.stopPropagation(), onQuery("");
          if (event.key === "Enter" && query.trim() && !event.nativeEvent.isComposing) onEnter();
        }}
      />
      {query && (
        <button type="button" aria-label="Clear" onClick={() => (onQuery(""), field.current?.focus())} className="cursor-pointer rounded-capsule text-quiet-foreground hover:text-foreground focus-visible:focus-ring svg:size-icon-md">
          <XCircleFilled />
        </button>
      )}
      <Segmented label="Kind" value={show} options={SHOWS} onChange={onShow} className="py-1.5" />
    </div>
  );
}

/** A row fills the wall's width, unless it holds too little to. */
function Row({ row, width, hollow, acts }: { row: PanelOf[]; width: number; hollow: boolean; acts: WallActs }) {
  const loose = row.reduce((sum, panel) => sum + needs(panel), 0) < width * 0.4;
  return <div className="flex gap-2.5">{row.map((panel) => <Panel key={panel.can} panel={panel} loose={loose} hollow={hollow} acts={acts} />)}</div>;
}

/** One thing your agents can do, and what lets them. Hollow while they can't. */
function Panel({ panel, loose, hollow, acts }: { panel: PanelOf; loose: boolean; hollow: boolean; acts: WallActs }) {
  const count = panel.things.length;
  return (
    <section data-count={count} data-needs={needs(panel)} data-most={loose ? Math.max(260, count * 130 + PAD) : undefined} className={cx("wall-panel min-w-0 rounded-overlay px-2.5 py-3", hollow && "wall-panel-hollow ring-1 ring-divider ring-inset")}>
      <h3 title={panel.can} className={cx("mb-2.5 truncate px-2.5 text-base font-semibold", hollow && "text-muted-foreground")}>
        {panel.can}
      </h3>
      <div className="wall-tiles grid gap-y-3">{panel.things.map((thing) => <Tile key={thing.key} thing={thing} acts={acts} />)}</div>
    </section>
  );
}

function Tile({ thing, acts }: { thing: Thing; acts: WallActs }) {
  const projects = useProjects();
  const { isNew, removed } = thing;
  const off = !isOn(thing);
  const waits = !isNew && !removed ? needsYou(thing) : undefined;
  const word = waits && acts.busy[waits.item!];
  const only = "projects" in thing.scope && thing.scope.projects.length === 1 ? projects?.find((each) => each.id === ("projects" in thing.scope ? thing.scope.projects[0] : "")) : undefined;
  const under = removed ? "Removed" : off ? "Off" : waits?.status === "cant_reach" ? "Can't reach it" : someOn(thing);
  const plus = isNew ? (thing.found && !thing.found.form ? null : { label: `Add ${thing.name}`, run: () => acts.add(thing) }) : removed ? { label: `Put back ${thing.name}`, run: () => acts.restore(thing) } : null;
  return (
    <div data-row={thing.key} className="group relative flex min-w-0 flex-col items-center">
      <button type="button" title={thing.line || undefined} onClick={() => acts.open(thing.key)} className="flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-overlay focus-visible:focus-ring">
        <span className="relative flex transition-transform duration-200 motion-safe:group-hover:-translate-y-1">
          <AddonMark thing={thing} off={off || removed} lifted={waits?.status === "needs_sign_in"} />
          {only && waits?.status !== "needs_sign_in" && (
            <span className="absolute -end-1.5 -bottom-1.5 flex rounded-control bg-under p-0.75">
              <ProjectBadge {...only} colour={only.colour} size="size-4 text-badge" />
            </span>
          )}
        </span>
        <span className={cx("line-clamp-3 w-full text-center text-xs text-balance break-words", (off || isNew || removed) && "text-muted-foreground")}>
          {thing.name}
          {under && <span className={cx("block text-xs", waits?.status === "cant_reach" && !off ? "text-destructive" : "text-faint-foreground")}>{under}</span>}
        </span>
      </button>
      {waits?.status === "needs_sign_in" && (
        <Button size="xs" disabled={Boolean(word)} aria-label={`Sign in to ${thing.name}`} className="primary-over absolute top-8.5 shadow-thumb ring-3 ring-under" onClick={() => acts.signIn(thing)}>
          {word && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
          Sign in
        </Button>
      )}
      {plus && (
        <button type="button" aria-label={plus.label} title={plus.label} disabled={acts.adding === thing.key} onClick={plus.run} className="primary-over absolute top-8 left-1/2 ms-2.5 grid size-6 cursor-pointer place-items-center rounded-capsule bg-primary text-primary-fg ring-3 ring-under focus-visible:focus-ring">
          {acts.adding === thing.key ? <Spinner className="size-3.5 animate-spin motion-reduce:animate-none" /> : <Plus className="size-3.5" />}
        </button>
      )}
      {!isNew && !removed && (
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`Options for ${thing.name}`} className="absolute -top-2 left-1/2 ms-3.5 grid size-6 cursor-pointer place-items-center rounded-capsule bg-popover text-foreground opacity-0 ring-3 ring-under group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100 focus-visible:focus-ring aria-expanded:opacity-100">
            <DotsHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => acts.toggle(thing)}>
              {off ? <Play /> : <PauseCircle />}
              {off ? "Turn on" : "Turn off"}
            </DropdownMenuItem>
            {partsOf(thing).length > 1 && (
              <DropdownMenuItem onClick={() => acts.open(thing.key)}>
                <ListBullets />
                Choose what’s inside
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" onClick={() => acts.remove(thing)}>
              <Trash />
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** Under a search: the link pasted, or the open lists for what wasn't found here. */
export function Beyond({ text, own, state, error, onGo }: { text: string; own: Own | null; /** `none`: looked, and nothing was there. */ state: "ask" | "busy" | "found" | "none"; error: string | null; onGo: () => void }) {
  return (
    <div className="mt-8 flex max-w-160 items-center gap-3 border-t border-divider pt-5 text-sm">
      <Globe aria-hidden className="size-5 shrink-0 text-group-cyan" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{own ? own.text : `“${text}” in the open lists`}</span>
        <span role="status" className="block text-muted-foreground">
          {state === "none" ? "Nothing more by that name." : own?.kind === "server" && !/^https?:/.test(own.text) ? "Your agents start it on this computer, with your permissions. Add only what you trust." : "Brigadier doesn't check these, so add only what you trust."}
        </span>
        <ErrorLine error={error} />
      </span>
      {(state === "ask" || state === "busy") && (
        <Button variant="soft" disabled={state === "busy"} onClick={onGo}>
          {state === "busy" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {own ? "Add" : "Look there"}
        </Button>
      )}
    </div>
  );
}
