import { type FormEvent, useCallback, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { StateDot } from "../components/state-dot";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon";
import { ArrowUpRight, Globe, Pin, Plus, Search, Unpin, X } from "../icons";
import { run } from "../onboarding/api";
import { ago } from "../panel/words";
import { HOME, type Tab } from "../shell/tab-store";
import { browserAddress } from "./address";
import { known, useDefaultProfile, useProfiles, useSessionProfile } from "./profiles";

export type PinnedSite = { url: string; title: string };
export type RecentSite = { url: string; title: string; at: number };
export type BookmarkSite = { url: string; title: string; folder: string };
export type TopData = { pins: PinnedSite[]; recent: RecentSite[]; bookmarks: BookmarkSite[] };

const EMPTY_TOP: TopData = { pins: [], recent: [], bookmarks: [] };
/** Instant first-paint cache per profile so opening a new tab never flashes empty. */
const topCache = new Map<string, TopData>();

const MONOGRAM_BG = ["bg-glyph-1", "bg-glyph-2", "bg-glyph-3", "bg-glyph-4", "bg-glyph-5", "bg-glyph-6", "bg-glyph-7", "bg-glyph-8"] as const;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0] || url;
  }
}

function monogramOf(host: string, label: string): { letter: string; bg: string } {
  let hash = 0;
  for (let i = 0; i < host.length; i += 1) hash = (hash * 31 + host.charCodeAt(i)) | 0;
  const source = /^\d+(\.\d+)+$/.test(host) ? label : host.replace(/^(www|app|docs|developer|news|m)\./i, "");
  const letter = source.replace(/^[^a-z0-9]+/i, "")[0]?.toUpperCase() ?? "W";
  return { letter, bg: MONOGRAM_BG[Math.abs(hash) % MONOGRAM_BG.length]! };
}

function shortLabel(title: string, host: string): string {
  const trimmed = title.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return host;
  // Prefer a crisp short title for square tiles (strip trailing " · Site" or " — Site" suffixes when long).
  return trimmed.length > 22 ? trimmed.split(/\s+[·—|-]\s+/)[0]!.trim() || trimmed : trimmed;
}

/** Shared browser new-tab data hook: one IPC read per profile/focus, shared by Pinned and Recent sections. */
export function useBrowserNewTab(owner: string, tab: Tab, active: boolean) {
  const profiles = useProfiles();
  const fallback = useDefaultProfile();
  const sessionProfile = useSessionProfile(owner);
  const profileId = known(tab.profile) ?? sessionProfile;
  const profile = profiles.find((each) => each.id === profileId) ?? fallback;
  const [data, setData] = useState<TopData>(() => topCache.get(profile.id) ?? EMPTY_TOP);

  useEffect(() => {
    setData(topCache.get(profile.id) ?? EMPTY_TOP);
    if (!active) return;
    let live = true;
    const refresh = () => {
      void run(["browser", owner, "history", "top", "--profile", profile.id]).then(
        (reply) => {
          if (!live || !reply?.ok) return;
          const next: TopData = {
            pins: Array.isArray(reply.pins) ? (reply.pins as PinnedSite[]) : [],
            recent: Array.isArray(reply.recent) ? (reply.recent as RecentSite[]) : [],
            bookmarks: Array.isArray(reply.bookmarks) ? (reply.bookmarks as BookmarkSite[]) : [],
          };
          topCache.set(profile.id, next);
          setData(next);
        },
        () => {},
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [owner, active, profile.id]);

  const pinSite = useCallback(
    (url: string, title: string) => {
      const cleanTitle = title.trim() || hostOf(url);
      setData((cur) => {
        const exists = cur.pins.some((p) => p.url === url);
        const pins = exists ? cur.pins.map((p) => (p.url === url ? { url, title: cleanTitle } : p)) : [...cur.pins, { url, title: cleanTitle }];
        const next = { ...cur, pins };
        topCache.set(profile.id, next);
        return next;
      });
      void run(["browser", owner, "history", "pin", url, cleanTitle, "--profile", profile.id]).then(
        (reply) => {
          if (reply?.ok && Array.isArray(reply.pins)) {
            setData((cur) => {
              const next = { ...cur, pins: reply.pins as PinnedSite[] };
              topCache.set(profile.id, next);
              return next;
            });
          }
        },
        () => {},
      );
    },
    [owner, profile.id],
  );

  const unpinSite = useCallback(
    (url: string) => {
      setData((cur) => {
        const next = { ...cur, pins: cur.pins.filter((p) => p.url !== url) };
        topCache.set(profile.id, next);
        return next;
      });
      void run(["browser", owner, "history", "unpin", url, "--profile", profile.id]).then(
        (reply) => {
          if (reply?.ok && Array.isArray(reply.pins)) {
            setData((cur) => {
              const next = { ...cur, pins: reply.pins as PinnedSite[] };
              topCache.set(profile.id, next);
              return next;
            });
          }
        },
        () => {},
      );
    },
    [owner, profile.id],
  );

  return { data, pinSite, unpinSite };
}

/**
 * The local servers the session's background jobs and terminals printed, while they answer (Rust's `jobs <id> servers`),
 * read again as its jobs change [D315].
 */
export function LocalServers({ owner, active, onOpen }: { owner: string; active: boolean; onOpen: (url: string) => void }) {
  const row = useRow(owner);
  const jobs = (row?.background ?? []).map((job) => `${job.pid}.${job.start_us}`).join(" ");
  const [servers, setServers] = useState<string[]>([]);
  useEffect(() => {
    if (!active || owner === HOME) return setServers([]);
    let live = true;
    run(["jobs", owner, "servers"]).then(
      (reply) => live && setServers(Array.isArray(reply.servers) ? (reply.servers as string[]) : []),
      () => live && setServers([]),
    );
    return () => {
      live = false;
    };
  }, [owner, active, jobs]);
  if (servers.length === 0) return null;
  return (
    <section aria-label="Local servers" className="flex flex-col gap-2">
      <h2 className="text-xs font-medium text-muted-foreground">Running locally</h2>
      <div className="grid grid-cols-1 gap-2 @new-tab:grid-cols-2">
        {servers.map((url) => (
          <button
            key={url}
            type="button"
            onClick={() => onOpen(url)}
            className="group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-session-tab bg-fill-faint px-3 py-2.5 text-start transition-colors hover:bg-fill focus-visible:focus-ring"
          >
            <StateDot tone="ready" />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{url.replace(/^https?:\/\//, "")}</span>
            <ArrowUpRight aria-hidden className="size-icon-sm shrink-0 text-quiet-foreground transition-colors group-hover:text-foreground" />
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * The page's search box, as Chrome's and Firefox's: it hands off to the toolbar's address field, which is focused when
 * the tab opens and does the going and searching, so there is one field, one way to read an address, one set of suggestions.
 */
export function NewTabSearch() {
  const toAddress = (from: Element) =>
    from.closest('[data-pane="browser"]')?.querySelector<HTMLInputElement>('[data-slot="browser-address"] input')?.focus();
  return (
    <button
      type="button"
      data-slot="new-tab-search"
      // The address field keeps what's typed in it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => toAddress(event.currentTarget)}
      className="flex h-12 w-full cursor-text items-center gap-3 rounded-capsule bg-control px-4 text-start text-sm text-muted-foreground ring-1 ring-glass-stroke ring-inset transition-colors hover:bg-fill focus-visible:focus-ring"
    >
      <Search aria-hidden className="size-icon-md shrink-0" />
      Search or enter a URL
    </button>
  );
}

/** One pinned site's shortcut, as the browsers' new tab draws them: its icon above a short label, with hover/context unpin. */
function SiteSquare({
  site,
  onOpen,
  onUnpin,
}: {
  site: PinnedSite;
  onOpen: (url: string) => void;
  onUnpin: (url: string) => void;
}) {
  const host = hostOf(site.url);
  const label = shortLabel(site.title, host);
  const { letter, bg } = monogramOf(host, label);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div data-slot="new-tab-pin" data-pinned className="group/pin relative w-22">
            <button
              type="button"
              onClick={() => onOpen(site.url)}
              title={`${site.title || host}\n${site.url}`}
              className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-session-tab px-1.5 pt-3 pb-2 text-center transition-colors hover:bg-fill-faint focus-visible:focus-ring"
            >
              <span aria-hidden className={cx("flex size-12 shrink-0 items-center justify-center rounded-capsule text-lg font-semibold text-background", bg)}>
                {letter}
              </span>
              <span className="w-full truncate text-xs text-foreground">{label}</span>
            </button>
            <button
              type="button"
              aria-label={`Unpin ${label}`}
              title="Unpin"
              onClick={(event) => {
                event.stopPropagation();
                onUnpin(site.url);
              }}
              className="absolute top-1 end-1 flex size-5 cursor-pointer items-center justify-center rounded-capsule bg-popover text-muted-foreground opacity-0 transition-opacity group-hover/pin:opacity-100 hover:bg-fill-hover hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring"
            >
              <X className="size-icon-xs" />
            </button>
          </div>
        }
      />
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onOpen(site.url)}>Open</ContextMenuItem>
        <ContextMenuItem onClick={() => onUnpin(site.url)}>
          <Unpin aria-hidden />
          Unpin site
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The `+` shortcut, last: opens a popover to pin any URL or pick from recent sites and bookmarks. */
function AddPinTile({
  suggestions,
  pinnedUrls,
  onPin,
}: {
  suggestions: readonly PinnedSite[];
  pinnedUrls: ReadonlySet<string>;
  onPin: (url: string, title: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [titleInput, setTitleInput] = useState("");

  const available = suggestions.filter((s) => !pinnedUrls.has(s.url)).slice(0, 5);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const resolved = browserAddress(urlInput.trim());
    if (!resolved || !/^https?:\/\//i.test(resolved)) return;
    onPin(resolved, titleInput.trim() || hostOf(resolved));
    setUrlInput("");
    setTitleInput("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-slot="new-tab-pin-add"
                  aria-label="Pin a site"
                  className="group/add flex w-22 cursor-pointer flex-col items-center gap-2 rounded-session-tab px-1.5 pt-3 pb-2 text-muted-foreground transition-colors hover:bg-fill-faint hover:text-foreground focus-visible:focus-ring"
                />
              }
            >
              <span aria-hidden className="flex size-12 items-center justify-center rounded-capsule bg-fill-faint transition-colors group-hover/add:bg-fill">
                <Plus className="size-icon-md" />
              </span>
              <span className="text-xs">Pin</span>
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom">Pin any site to your new tab</TooltipContent>
      </Tooltip>
      <PopoverContent align="center" className="w-72 rounded-menu p-3">
        <form onSubmit={submit} className="flex flex-col gap-2">
          <span className="text-xs font-medium text-foreground">Pin a site</span>
          <Input
            autoFocus
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="URL (e.g. linear.app)"
            aria-label="Site URL"
            className="h-control-sm text-xs"
          />
          <Input
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Label (optional)"
            aria-label="Site label"
            className="h-control-sm text-xs"
          />
          <div className="flex justify-end gap-1.5 pt-0.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={!urlInput.trim()}>
              Pin site
            </Button>
          </div>
        </form>
        {available.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-1 border-t border-divider pt-2.5">
            <span className="text-2xs font-medium text-quiet-foreground">From recent &amp; bookmarks</span>
            {available.map((item) => {
              const host = hostOf(item.url);
              return (
                <button
                  key={item.url}
                  type="button"
                  onClick={() => {
                    onPin(item.url, item.title || host);
                    setOpen(false);
                  }}
                  className="flex h-browser-menu-item cursor-pointer items-center gap-2 rounded-menu-item px-2 text-start text-xs text-foreground hover:bg-fill focus-visible:focus-ring"
                >
                  <Globe aria-hidden className="size-icon-sm shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{shortLabel(item.title, host)}</span>
                  <Plus aria-hidden className="size-icon-xs shrink-0 text-muted-foreground" />
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The pinned sites' shortcuts on the New Tab page, centred under its search box, the `+ Pin` one last; no heading, as the browsers have none. */
export function BrowserPins({
  data,
  onOpen,
  onPin,
  onUnpin,
}: {
  data: TopData;
  onOpen: (url: string) => void;
  onPin: (url: string, title: string) => void;
  onUnpin: (url: string) => void;
}) {
  const seenHosts = new Set<string>();
  const suggestions: PinnedSite[] = [];
  for (const item of [...data.recent, ...data.bookmarks]) {
    const host = hostOf(item.url);
    if (seenHosts.has(host)) continue;
    seenHosts.add(host);
    suggestions.push({ url: item.url, title: item.title || host });
    if (suggestions.length >= 8) break;
  }
  const pinnedUrls = new Set(data.pins.map((p) => p.url));

  return (
    <section aria-label="Pinned sites" data-slot="new-tab-pins" className="flex flex-wrap justify-center gap-1">
      {data.pins.map((site) => (
        <SiteSquare key={site.url} site={site} onOpen={onOpen} onUnpin={onUnpin} />
      ))}
      <AddPinTile suggestions={suggestions} pinnedUrls={pinnedUrls} onPin={onPin} />
    </section>
  );
}

/** Recent sites section below Running locally: chronological visits with one-click pin to promote into Pinned. */
export function BrowserRecents({
  data,
  onOpen,
  onPin,
  onUnpin,
}: {
  data: TopData;
  onOpen: (url: string) => void;
  onPin: (url: string, title: string) => void;
  onUnpin: (url: string) => void;
}) {
  const pinnedUrls = new Set(data.pins.map((p) => p.url));
  const seenUrls = new Set<string>();
  const items: { url: string; title: string; at: number | null }[] = [];
  for (const item of data.recent) {
    if (seenUrls.has(item.url)) continue;
    seenUrls.add(item.url);
    items.push({ url: item.url, title: item.title, at: item.at || null });
    if (items.length >= 8) break;
  }
  if (items.length === 0) {
    for (const bm of data.bookmarks) {
      if (seenUrls.has(bm.url)) continue;
      seenUrls.add(bm.url);
      items.push({ url: bm.url, title: bm.title, at: null });
      if (items.length >= 8) break;
    }
  }
  if (items.length === 0) return null;
  const now = Date.now();

  return (
    <section aria-label="Recent sites" data-slot="new-tab-recents" className="flex flex-col gap-1.5">
      <h2 className="text-xs font-medium text-muted-foreground">Recent</h2>
      <ul className="flex flex-col">
        {items.map((item) => {
          const host = hostOf(item.url);
          const label = item.title.trim() || host;
          const pinned = pinnedUrls.has(item.url);
          return (
            <li key={item.url} className="group/recent relative flex items-center">
              <ContextMenu>
                <ContextMenuTrigger
                  render={
                    <button
                      type="button"
                      onClick={() => onOpen(item.url)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-session-tab px-2 py-1.5 text-start transition-colors hover:bg-fill-faint focus-visible:focus-ring"
                    >
                      <Globe aria-hidden className="size-icon-sm shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-label text-foreground">{label}</span>
                      <span className="hidden max-w-44 shrink-0 truncate text-xs text-quiet-foreground @new-tab:inline">{host}</span>
                      {item.at ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(item.at, now)}</span> : null}
                      <span aria-hidden className="w-6 shrink-0" />
                    </button>
                  }
                />
                <ContextMenuContent>
                  <ContextMenuItem onClick={() => onOpen(item.url)}>Open</ContextMenuItem>
                  <ContextMenuItem onClick={() => (pinned ? onUnpin(item.url) : onPin(item.url, label))}>
                    {pinned ? <Unpin aria-hidden /> : <Pin aria-hidden />}
                    {pinned ? "Unpin site" : "Pin site"}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              <button
                type="button"
                aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
                title={pinned ? "Unpin" : "Pin to top"}
                onClick={() => (pinned ? onUnpin(item.url) : onPin(item.url, label))}
                className={cx(
                  "absolute end-1.5 flex size-6 cursor-pointer items-center justify-center rounded-control text-muted-foreground transition-opacity hover:bg-fill hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring",
                  pinned ? "opacity-100 text-foreground" : "opacity-0 group-hover/recent:opacity-100",
                )}
              >
                {pinned ? <Unpin className="size-icon-xs" /> : <Pin className="size-icon-xs" />}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
