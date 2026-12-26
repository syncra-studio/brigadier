import { type RefObject, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { Popover, PopoverContent } from "../components/popover";
import { Chat, Globe, Link, Search } from "../icons";
import { run } from "../onboarding/api";
import { useTabs } from "../shell/tab-store";
import type { SearchEngines } from "../../../shared/browser";
import { browserAddress, searchOf, shownAddress } from "./address";
import { browserPage } from "./pages";
import { SiteIcon } from "./site-icon";

/**
 * What the Browser tab's address field suggests while it is typed in: the site it completes to, going to the address or
 * searching the web, then the open Browser tabs, pinned sites, bookmarks and history (this profile's `browser.sqlite`)
 * that have every word typed, and asking the chat.
 */
export type Suggestion =
  | { kind: "go"; url: string; /** The name of the engine it searches with. */ search?: string; text: string; icon?: string }
  | { kind: "tab"; id: string; url: string; title: string; icon?: string }
  | { kind: "pin" | "bookmark" | "history"; url: string; title: string; folder?: string; icon?: string }
  | { kind: "ask"; text: string };

/** A Browser tab of the session, as the address field may switch to it. */
type OpenTab = { id: string; url: string; title: string; icon?: string };
type StoredEntry = { url: string; title: string; folder?: string; icon?: string };
type StoredSuggestions = { pins: StoredEntry[]; bookmarks: StoredEntry[]; history: StoredEntry[] };
/** What Rust gave, and for which text: the recent sites (for "") never stand in for matches, nor matches for them. */
type Stored = StoredSuggestions & { query: string | null };
/** What the field fills in after what is typed, and the page Enter then opens. */
export type Completion = { rest: string; url: string };

/** The most of each kind, and of them all. */
const MOST = { tab: 3, pin: 3, bookmark: 3, history: 5 };
const MATCHES = 8;
const DEBOUNCE_MS = 80;

const web = (url: string) => /^https?:\/\//i.test(url);
/** An address as it's compared: no scheme, `www.` or bare slash. */
const bare = (url: string) => shownAddress(url, true);
const START = /^(https?:\/\/)?(www\.)?/i;

/** The known site that starts with `typed`; once some of a path is typed, the known page that does. */
function completionOf(typed: string, sites: readonly string[], rows: readonly { url: string }[]): Completion | null {
  const start = typed.replace(START, "").toLowerCase();
  if (!start || /\s/.test(typed)) return null;
  const url = (/\/./.test(start) ? rows.map((row) => row.url) : sites).find((each) => bare(each).toLowerCase().startsWith(start));
  return url ? { rest: bare(url).slice(start.length), url } : null;
}

/** The rows for what is typed, the completed site or page first: it is what Enter opens. */
function addressSuggestions(typed: string, completion: Completion | null, tabs: readonly OpenTab[], stored: StoredSuggestions, ask: boolean, engines: SearchEngines): Suggestion[] {
  const to = browserAddress(typed, engines);
  if (!to) return [];
  const text = typed.trim();
  const search = searchOf(typed, engines);
  const words = text.replace(START, "").toLowerCase().split(/\s+/);
  const kept = [...stored.pins, ...stored.bookmarks, ...stored.history];
  const found: Suggestion[] = [];
  const seen = new Set<string>();
  if (completion) {
    const at = bare(completion.url);
    const site = shownAddress(completion.url, false);
    found.push({ kind: "go", url: completion.url, text: at, icon: kept.find((each) => each.icon && shownAddress(each.url, false) === site)?.icon });
    seen.add(at);
  }
  if (!completion || completion.rest) found.push({ kind: "go", url: to, search: search?.engine.name, text: search?.text ?? text });
  const matches: Suggestion[] = [];
  const add = (kind: "tab" | "pin" | "bookmark" | "history", entries: readonly (StoredEntry & { id?: string })[]) => {
    let left = MOST[kind];
    for (const { id, ...entry } of entries) {
      const at = bare(entry.url);
      const text = `${at} ${entry.title}`.toLowerCase();
      // An open tab is offered even for the page completed: going there opens it again.
      if (left === 0 || !web(entry.url) || (kind !== "tab" && seen.has(at)) || !words.every((word) => text.includes(word))) continue;
      matches.push(kind === "tab" ? { kind, id: id!, ...entry } : { kind, ...entry });
      seen.add(at);
      left -= 1;
    }
  };
  add("tab", tabs);
  add("pin", stored.pins);
  add("bookmark", stored.bookmarks);
  add("history", stored.history);
  return [...found, ...matches.slice(0, MATCHES), ...(ask && search && !search.shortcut ? [{ kind: "ask" as const, text }] : [])];
}

/** The row `step` (1 down, -1 up) from row `at` of `count`; -1 is the field itself. */
export function stepSuggestion(at: number, step: 1 | -1, count: number): number {
  if (count === 0) return -1;
  const next = at + step;
  if (next >= count) return -1;
  if (next < -1) return count - 1;
  return next;
}

const EMPTY_STORED: Stored = { pins: [], bookmarks: [], history: [], query: null };
const entries = (value: unknown) => (Array.isArray(value) ? (value as StoredEntry[]) : []);

/**
 * What the address field of tab `self` in `owner`'s tabs suggests for `typed` (null: not typing), and what it completes
 * it to while `completing`; with `recents`, the recent sites while nothing is typed, as the browsers' own field does on
 * a new tab. `ask` offers the chat; `engines` are the tab's. Peek's page is no tab, so it gives its own `profile`, null until it is known.
 */
export function useAddressSuggestions({ owner, self, typed, focused, completing, recents, ask, engines, profile }: {
  owner: string;
  self: string;
  typed: string | null;
  focused: boolean;
  completing: boolean;
  recents: boolean;
  ask: boolean;
  engines: SearchEngines;
  profile?: string | null;
}): { rows: Suggestion[]; completion: Completion | null } {
  const { tabs: all } = useTabs(owner);
  const [stored, setStored] = useState<Stored>(EMPTY_STORED);
  const [sites, setSites] = useState<string[]>([]);
  const seq = useRef(0);
  const query = typed?.trim() ?? "";
  const asking = query.length > 0 || (recents && typed !== null);

  // Every known site, read as the field takes the keyboard: the first letters complete at once, with no wait for Rust.
  useEffect(() => {
    if (!focused || profile === null) return;
    let live = true;
    void run(["browser", owner, "history", "sites", ...(profile ? ["--profile", profile] : ["--tab", self])]).then(
      (reply) => live && Array.isArray(reply?.sites) && setSites(reply.sites as string[]),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [owner, self, focused, profile]);

  useEffect(() => {
    if (!asking || profile === null) {
      setStored(EMPTY_STORED);
      return;
    }
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      void run(["browser", owner, "history", "suggest", query, ...(profile ? ["--profile", profile] : ["--tab", self])]).then(
        (reply) => {
          if (seq.current !== mine || !reply?.ok) return;
          setStored({ pins: entries(reply.pins), bookmarks: entries(reply.bookmarks), history: entries(reply.history), query });
        },
        () => {},
      );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [owner, self, query, asking, profile]);

  if (!asking) return { rows: [], completion: null };
  const known = (stored.query === "") === (query === "") ? stored : EMPTY_STORED;
  if (!query) return { rows: known.history.filter((each) => web(each.url)).map((each) => ({ kind: "history", ...each })), completion: null };
  const tabs = all.flatMap((tab): OpenTab[] => {
    if (tab.kind !== "browser" || tab.id === self) return [];
    const page = browserPage(tab.id);
    return [{ id: tab.id, url: page?.url || tab.target || "", title: page?.title ?? "", icon: page?.favicon ?? undefined }];
  });
  const near = completionOf(typed ?? "", sites, [...tabs, ...known.pins, ...known.bookmarks, ...known.history]);
  // Typed whole, a known site opens as it is kept, so one with only http does; with its scheme typed, as typed.
  const completion = near && (near.rest ? completing : !/^https?:/i.test(query)) ? near : null;
  return { rows: addressSuggestions(typed ?? "", completion, tabs, known, ask, engines), completion };
}

const label = (row: Suggestion) => {
  if (row.kind === "ask") return `Ask in the chat “${row.text}”`;
  if (row.kind === "go") return row.search ? `Search ${row.search}${row.text && ` for “${row.text}”`}` : row.text;
  return row.title || bare(row.url);
};

const badgeText = (row: Suggestion) => {
  if (row.kind === "tab") return "Switch to tab";
  if (row.kind === "pin") return "Pinned";
  if (row.kind === "bookmark") return row.folder || "Bookmark";
  if (row.kind === "history") return "History";
  return null;
};

/**
 * The address field's suggestions, under the field while it is typed in, or empty on a new tab. The keyboard stays in
 * the field: ↑ and ↓ pick a row, Enter takes it, and a click takes one.
 */
export function AddressSuggestions({
  anchor,
  rows,
  open,
  highlight,
  onPick,
  onHighlight,
  onClose,
}: {
  anchor: RefObject<HTMLDivElement | null>;
  rows: Suggestion[];
  open: boolean;
  highlight: number;
  onPick: (row: Suggestion) => void;
  onHighlight: (index: number) => void;
  onClose: () => void;
}) {
  return (
    <Popover
      open={open && rows.length > 0}
      onOpenChange={(next, { reason, event }) => {
        // A click in the field types on.
        if (!next && !(reason === "outside-press" && event.target instanceof Node && anchor.current?.contains(event.target))) onClose();
      }}
    >
      <PopoverContent anchor={anchor} align="start" data-slot="browser-suggestions" initialFocus={false} finalFocus={false} className="w-anchor rounded-menu p-1">
        <div id="browser-suggestions" role="listbox" aria-label="Suggestions">
          {rows.map((row, index) => {
            const Icon = row.kind === "ask" ? Chat : row.kind === "go" && row.search ? Search : row.kind === "bookmark" ? Link : Globe;
            const hint = badgeText(row);
            return (
              <div
                key={row.kind === "tab" ? `tab-${row.id}` : row.kind === "ask" ? "ask" : `${row.kind}-${row.url}`}
                id={`browser-suggestion-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === highlight}
                data-kind={row.kind}
                // The keyboard stays in the field.
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => index !== highlight && onHighlight(index)}
                onClick={() => onPick(row)}
                onKeyDown={(event) => event.key === "Enter" && onPick(row)}
                className={cx("group/suggestion flex h-browser-menu-item cursor-pointer items-center gap-2 rounded-menu-item px-2 text-label", index === highlight && "bg-fill")}
              >
                <SiteIcon src={row.kind === "ask" ? null : row.icon} className="size-icon-md" fallback={<Icon aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />} />
                <span className="min-w-0 flex-1 truncate">
                  {label(row)}
                  {row.kind !== "go" && row.kind !== "ask" && row.title && <span className="text-muted-foreground"> · {bare(row.url)}</span>}
                </span>
                {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
