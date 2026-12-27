import { type RefObject, useEffect, useRef, useState } from "react";

import { runTime } from "../../../shared/scheduled";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Segmented } from "../components/segmented";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { Globe, Pencil, Search, Trash } from "../icons";
import { Star, StarFilled } from "../icons/composer";
import { History } from "../icons/note";
import { errorText } from "../onboarding/api";
import { ClearBrowsingDataDialog } from "../settings/browser-clear";
import { keysOf } from "../shortcuts";
import { shownAddress } from "./address";
import { loadDownloads } from "./downloads";
import { bookmarkPage, forgetPage, libraryChanged, type LibraryList, type LibraryRow, removeBookmark, renameBookmark, useBookmark, useLibrary } from "./library";
import { SiteIcon } from "./site-icon";

/** One of the toolbar's popovers over the tab's profile: the page's bookmark, the Library, the downloads. */
export type Shelf = "bookmark" | "library" | "downloads";
export type ShelfProps = {
  profile: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Once it has closed: the keyboard goes back to the page. */
  onClosed: () => void;
};

/** The page's star: saves it as a bookmark at once, then names or removes it. */
export function BookmarkStar({ url, title, active, ...shelf }: ShelfProps & { url: string; title: string; active: boolean }) {
  const { profile, open, onOpenChange, onClosed } = shelf;
  // Open, it stays on the page it opened for, though that goes on to another address.
  const held = useRef({ url, title });
  if (!open) held.current = { url, title };
  const saved = Boolean(useBookmark(profile, url, active));
  useEffect(() => {
    if (!open) return;
    bookmarkPage(profile, held.current.url, held.current.title).catch((cause: unknown) => {
      showToast(errorText(cause), { tone: "error" });
      onOpenChange(false);
    });
  }, [open]);
  const Icon = saved ? StarFilled : Star;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={<TooltipIconButton tooltip={saved ? "Edit bookmark" : "Bookmark this page"} shortcut={keysOf("bookmark")[0]} size="icon-md" data-slot="browser-bookmark-button" data-saved={saved || undefined} className="shrink-0 rounded-capsule" />}
      >
        <Icon />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Bookmark" padded={false} finalFocus={() => (onClosed(), false)} className="w-browser-site-info p-3">
        <BookmarkCard key={held.current.url} profile={profile} url={held.current.url} onDone={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  );
}

function BookmarkCard({ profile, url, onDone }: { profile: string; url: string; onDone: () => void }) {
  const row = useBookmark(profile, url, false);
  // Once removed it still shows while it closes.
  const last = useRef(row);
  if (row) last.current = row;
  return (
    <>
      <p className="text-label font-medium">Bookmark</p>
      {last.current ? <BookmarkForm profile={profile} url={url} was={last.current.title} onDone={onDone} /> : <Skeleton aria-label="Saving the bookmark" className="mt-3 h-control-md" />}
    </>
  );
}

/** Its name is kept however the popover closes. */
function BookmarkForm({ profile, url, was, onDone }: { profile: string; url: string; was: string; onDone: () => void }) {
  const name = useRef(was);
  const removed = useRef(false);
  useEffect(
    () => () => {
      const next = name.current.trim();
      if (!removed.current && next && next !== was) renameBookmark(profile, url, next);
    },
    [],
  );
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onDone();
      }}
    >
      <Input autoFocus aria-label="Name" defaultValue={was} onFocus={(event) => event.target.select()} onChange={(event) => (name.current = event.target.value)} />
      <div className="flex justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            removed.current = true;
            removeBookmark(profile, url);
            onDone();
          }}
        >
          Remove
        </Button>
        <Button type="submit" size="sm">
          Done
        </Button>
      </div>
    </form>
  );
}

type OpenPage = (url: string, behind: boolean) => void;

/**
 * The Library: the profile's history and bookmarks, searched, opened (behind with ⌘ or Ctrl), renamed and deleted. It
 * hangs from `anchor`, the ⋯ button. `onClear` clears elsewhere, where a dialog here would be covered (Peek).
 */
export function LibraryPopover({ profile, open, onOpenChange, onClosed, anchor, onOpenPage, onClear }: ShelfProps & { anchor: RefObject<HTMLElement | null>; onOpenPage: OpenPage; onClear?: () => void }) {
  const [clearing, setClearing] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  /** Ends the rename under way, which Esc does before it closes the popover. */
  const endRename = useRef<(() => void) | null>(null);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next, { reason }) => {
          if (!next && reason === "escape-key" && endRename.current) {
            endRename.current();
            search.current?.focus();
          } else onOpenChange(next);
        }}
      >
        <PopoverContent anchor={anchor} align="end" aria-label="Bookmarks and history" padded={false} initialFocus={search} finalFocus={() => (onClosed(), false)} className="flex max-h-select-room w-select flex-col">
          <Library
            profile={profile}
            search={search}
            endRename={endRename}
            onOpenPage={(url, behind) => {
              if (!behind) onOpenChange(false);
              onOpenPage(url, behind);
            }}
            onClear={() => {
              onOpenChange(false);
              if (onClear) onClear();
              else setClearing(true);
            }}
          />
        </PopoverContent>
      </Popover>
      <ClearBrowsingDataDialog
        profile={profile}
        open={clearing}
        onOpenChange={setClearing}
        onCleared={() => {
          libraryChanged();
          void loadDownloads(profile);
        }}
      />
    </>
  );
}

const LISTS = [
  { value: "history", label: "History" },
  { value: "bookmarks", label: "Bookmarks" },
] as const satisfies readonly { value: LibraryList; label: string }[];

const NONE = {
  history: { icon: History, title: "No history yet", detail: "Pages you visit show here." },
  bookmarks: { icon: Star, title: "No bookmarks yet", detail: "Save a page with the star beside its address." },
} as const;

function Library({ profile, search, endRename, onOpenPage, onClear }: { profile: string; search: RefObject<HTMLInputElement | null>; endRename: RefObject<(() => void) | null>; onOpenPage: OpenPage; onClear: () => void }) {
  const [list, setList] = useState<LibraryList>("history");
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const { rows, more, stale, error, change, retry } = useLibrary(profile, list, query.trim());
  const saved = list === "bookmarks";
  const rename = (url: string | null) => {
    endRename.current = url === null ? null : () => rename(null);
    setRenaming(url);
  };
  const remove = (url: string) => {
    change((now) => now.filter((row) => row.url !== url));
    if (saved) removeBookmark(profile, url);
    else forgetPage(profile, url);
    // Its button went with the row.
    search.current?.focus();
  };
  return (
    <>
      <div className="flex flex-col gap-2 p-2">
        <Segmented label="Bookmarks and history" fill value={list} options={LISTS} onChange={(next) => (rename(null), setList(next))} />
        <Input
          ref={search}
          type="search"
          value={query}
          placeholder={saved ? "Search bookmarks" : "Search history"}
          aria-label={saved ? "Search bookmarks" : "Search history"}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const first = rows?.[0];
            if (event.key !== "Enter" || event.nativeEvent.isComposing || stale || !first) return;
            event.preventDefault();
            onOpenPage(first.url, event.metaKey || event.ctrlKey);
          }}
        />
      </div>
      <ErrorLine
        error={error}
        className="px-3 pb-2"
        actions={
          <Button variant="ghost" size="xs" onClick={retry}>
            Retry
          </Button>
        }
      />
      {!rows && !error && (
        <div aria-busy aria-label={saved ? "Loading bookmarks" : "Loading history"} className="flex flex-col gap-2 px-2 pb-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      )}
      {rows?.length === 0 && !error && (query.trim() ? <EmptyState variant="centered" icon={Search} title="No matches" className="px-3" /> : <EmptyState variant="centered" {...NONE[list]} className="px-3" />)}
      {Boolean(rows?.length) && (
        <ul aria-label={saved ? "Bookmarks" : "History"} aria-busy={stale} className="min-h-0 overflow-y-auto px-1 pb-1">
          {rows!.map((row) =>
            renaming === row.url ? (
              <RenameRow
                key={row.url}
                was={row.title}
                live={() => endRename.current !== null}
                onEnter={() => search.current?.focus()}
                onEnd={(title) => {
                  rename(null);
                  if (!title || title === row.title) return;
                  change((now) => now.map((each) => (each.url === row.url ? { ...each, title } : each)));
                  renameBookmark(profile, row.url, title);
                }}
              />
            ) : (
              <PageRow key={row.url} row={row} onOpenPage={onOpenPage} onRename={saved ? () => rename(row.url) : undefined} onRemove={() => remove(row.url)} />
            ),
          )}
          {more && <li className="px-2 py-1.5 text-xs text-muted-foreground">Search to find older ones.</li>}
        </ul>
      )}
      <div className="border-t border-border p-1">
        <Button variant="ghost" size="sm" onClick={onClear}>
          <Trash />
          Clear browsing data…
        </Button>
      </div>
    </>
  );
}

function PageRow({ row: { url, title, at, icon, folder }, onOpenPage, onRename, onRemove }: { row: LibraryRow; onOpenPage: OpenPage; onRename?: () => void; onRemove: () => void }) {
  const address = shownAddress(url, true);
  return (
    <li className="group/row relative">
      <button
        type="button"
        title={url}
        onClick={(event) => onOpenPage(url, event.metaKey || event.ctrlKey)}
        onAuxClick={(event) => event.button === 1 && onOpenPage(url, true)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 py-1 text-start group-hover/row:bg-fill focus-visible:focus-ring"
      >
        <SiteIcon src={icon} className="size-icon-md" fallback={<Globe aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{title || address}</span>
          <span className="truncate text-xs text-muted-foreground">{address}</span>
        </span>
        <span title={folder} className="max-w-32 min-w-12 shrink-0 truncate text-end text-xs text-muted-foreground group-hover/row:invisible group-has-focus-visible/row:invisible">
          {at !== undefined ? runTime(at) : folder?.split(" / ").at(-1)}
        </span>
      </button>
      <RowActionsSlot>
        {onRename && (
          <RowAction aria-label={`Rename ${title || address}`} title="Rename" onClick={onRename}>
            <Pencil />
          </RowAction>
        )}
        <RowAction aria-label={`Delete ${title || address}`} title="Delete" onClick={onRemove}>
          <Trash />
        </RowAction>
      </RowActionsSlot>
    </li>
  );
}

/** A bookmark's name being changed: kept as the keyboard leaves it, which Enter does. `live`: not ended by Esc. */
function RenameRow({ was, live, onEnter, onEnd }: { was: string; live: () => boolean; onEnter: () => void; onEnd: (title: string) => void }) {
  return (
    <li className="px-1 py-1">
      <Input
        autoFocus
        aria-label="Bookmark name"
        defaultValue={was}
        onFocus={(event) => event.target.select()}
        onBlur={(event) => live() && onEnd(event.target.value.trim())}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onEnter();
        }}
      />
    </li>
  );
}
