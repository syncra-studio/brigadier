import { type RefObject, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { Popover, PopoverContent } from "../components/popover";
import { Globe, Link, Search } from "../icons";
import { run } from "../onboarding/api";
import { useTabs } from "../shell/tab-store";
import { browserAddress, webAddress } from "./address";
import { browserPage } from "./pages";

/**
 * What the Browser tab's address field suggests while it is typed in: going to the address or
 * searching the web first, then matching open Browser tabs, imported/saved bookmarks, and
 * browsing history from this profile's `browser.sqlite`.
 */
export type Suggestion =
  | { kind: "go"; url: string; search: boolean; text: string }
  | { kind: "tab"; id: string; url: string; title: string }
  | { kind: "bookmark"; url: string; title: string; folder?: string }
  | { kind: "history"; url: string; title: string; icon?: string };

/** A Browser tab of the session, as the address field may switch to it. */
type OpenTab = { id: string; url: string; title: string };
type StoredEntry = { url: string; title: string; folder?: string; icon?: string };
type StoredSuggestions = { bookmarks: StoredEntry[]; history: StoredEntry[] };
/** What Rust gave, and for which text: the recent sites (for "") never stand in for matches, nor matches for them. */
type Stored = StoredSuggestions & { query: string | null };

const TABS = 3;
const BOOKMARKS = 3;
const HISTORY = 4;
const DEBOUNCE_MS = 80;

const web = (url: string) => /^https?:\/\//i.test(url);

/**
 * The suggestions for `typed`, from open tabs plus stored bookmarks and history.
 */
function addressSuggestions(typed: string, tabs: readonly OpenTab[], self: string, stored: StoredSuggestions): Suggestion[] {
  const text = typed.trim();
  const to = browserAddress(text);
  if (!to) return [];
  const words = text.toLowerCase();
  const matches = (url: string, title: string) => url.toLowerCase().includes(words) || title.toLowerCase().includes(words);
  const found: Suggestion[] = [{ kind: "go", url: to, search: webAddress(text) === null, text }];
  const seenUrls = new Set<string>();
  let tabCount = 0;
  for (const tab of tabs) {
    if (tabCount >= TABS) break;
    if (tab.id === self || !web(tab.url) || !matches(tab.url, tab.title)) continue;
    found.push({ kind: "tab", id: tab.id, url: tab.url, title: tab.title });
    seenUrls.add(tab.url);
    tabCount += 1;
  }
  let bookmarkCount = 0;
  for (const b of stored.bookmarks) {
    if (bookmarkCount >= BOOKMARKS) break;
    if (!web(b.url) || seenUrls.has(b.url)) continue;
    found.push({ kind: "bookmark", url: b.url, title: b.title, folder: b.folder });
    seenUrls.add(b.url);
    bookmarkCount += 1;
  }
  let historyCount = 0;
  for (const h of stored.history) {
    if (historyCount >= HISTORY) break;
    if (!web(h.url) || seenUrls.has(h.url)) continue;
    found.push({ kind: "history", url: h.url, title: h.title, icon: h.icon });
    seenUrls.add(h.url);
    historyCount += 1;
  }
  return found;
}

/** The row `step` (1 down, -1 up) from row `at` of `count`; -1 is the field itself. */
export function stepSuggestion(at: number, step: 1 | -1, count: number): number {
  if (count === 0) return -1;
  const next = at + step;
  if (next >= count) return -1;
  if (next < -1) return count - 1;
  return next;
}

const EMPTY_STORED: Stored = { bookmarks: [], history: [], query: null };

/**
 * What the address field of tab `self` in `owner`'s tabs suggests for `typed` (null: not typing); with `recents`, the
 * recent sites while nothing is typed, as the browsers' own field does on a new tab. Peek's page is no tab, so it gives
 * its own `profile`, null until it is known.
 * Only subscribes to `useBrowserPages()` while actually typing so idle/inactive tabs don't re-render on every tab event.
 */
export function useAddressSuggestions(owner: string, self: string, typed: string | null, recents = false, profile?: string | null) {
  const { tabs: all } = useTabs(owner);
  const [stored, setStored] = useState<Stored>(EMPTY_STORED);
  const seq = useRef(0);
  const query = typed?.trim() ?? "";
  const asking = query.length > 0 || (recents && typed !== null);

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
          setStored({
            bookmarks: Array.isArray(reply.bookmarks) ? (reply.bookmarks as StoredEntry[]) : [],
            history: Array.isArray(reply.history) ? (reply.history as StoredEntry[]) : [],
            query,
          });
        },
        () => {},
      );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [owner, self, query, asking, profile]);

  if (!asking) return [];
  const known = (stored.query === "") === (query === "") ? stored : EMPTY_STORED;
  if (query.length < 1) return known.history.filter((h) => web(h.url)).map((h): Suggestion => ({ kind: "history", url: h.url, title: h.title, icon: h.icon }));
  const tabs = all.flatMap((tab) => (tab.kind === "browser" ? [{ id: tab.id, url: browserPage(tab.id)?.url || tab.target || "", title: browserPage(tab.id)?.title ?? "" }] : []));
  return addressSuggestions(query, tabs, self, known);
}

const label = (row: Suggestion) => (row.kind === "go" ? (row.search ? `Search the web for “${row.text}”` : row.url) : row.title || row.url);

const badgeText = (row: Suggestion) => {
  if (row.kind === "tab") return "Switch to tab";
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
            const Icon = row.kind === "go" && row.search ? Search : row.kind === "bookmark" ? Link : Globe;
            const hint = badgeText(row);
            return (
              <div
                key={row.kind === "tab" ? `tab-${row.id}` : row.kind === "go" ? "go" : `${row.kind}-${row.url}`}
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
                {row.kind === "history" && row.icon ? (
                  <img src={row.icon} alt="" aria-hidden className="size-icon-md shrink-0 rounded-sm" />
                ) : (
                  <Icon aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {label(row)}
                  {row.kind !== "go" && row.title && <span className="text-muted-foreground"> · {row.url.replace(/^https?:\/\/(www\.)?/, "")}</span>}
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
