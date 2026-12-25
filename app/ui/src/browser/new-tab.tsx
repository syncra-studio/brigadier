import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { StateDot } from "../components/state-dot";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon";
import { ArrowUpRight, Globe, Pin, Plus, Unpin } from "../icons";
import { errorText, run } from "../onboarding/api";
import { HOME, type Tab } from "../shell/tab-store";
import { webAddress } from "./address";
import { readFavicon } from "./favicon";
import { known, useDefaultProfile, useProfiles, useSessionProfile } from "./profiles";
import { SiteIcon } from "./site-icon";

/** `icon`: the site's own icon, a small PNG data: URL kept by Rust (`history icon`). */
export type PinnedSite = { url: string; title: string; icon?: string };
export type RecentSite = { url: string; title: string; at: number; icon?: string };
export type BookmarkSite = { url: string; title: string; folder: string };
export type TopData = { pins: PinnedSite[]; frequent: PinnedSite[]; recent: RecentSite[]; bookmarks: BookmarkSite[] };

const EMPTY_TOP: TopData = { pins: [], frequent: [], recent: [], bookmarks: [] };
/** Instant first-paint cache per profile so opening a new tab never flashes empty. */
const topCache = new Map<string, TopData>();
/** Pinned sites whose own icon was already asked for this run, per profile and host, so one with none isn't asked again. */
const iconAsked = new Set<string>();

const MONOGRAM_BG = ["bg-glyph-1", "bg-glyph-2", "bg-glyph-3", "bg-glyph-4", "bg-glyph-5", "bg-glyph-6", "bg-glyph-7", "bg-glyph-8"] as const;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0] || url;
  }
}

/** A site's key for its kept icon, as Rust's `host_of`: the host with its port, without `www.`. */
function siteOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return url;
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
            frequent: Array.isArray(reply.frequent) ? (reply.frequent as PinnedSite[]) : [],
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

  // A pinned site never visited has no icon kept: ask the site itself for its /favicon.ico, as a tab would.
  const shown = useRef({ profile: profile.id, pins: data.pins });
  shown.current = { profile: profile.id, pins: data.pins };
  useEffect(() => {
    if (!active) return;
    const id = profile.id;
    for (const pin of data.pins) {
      const site = siteOf(pin.url);
      const key = `${id} ${site}`;
      if (pin.icon || iconAsked.has(key)) continue;
      iconAsked.add(key);
      void readFavicon(
        async () => new URL("/favicon.ico", pin.url).href,
        (href) => window.brigadierShell.siteFavicon(id, href),
      ).then((icon) => {
        // Not if the tab moved to another profile, or the pin came back from Rust with its kept page icon.
        const now = shown.current;
        if (!icon || now.profile !== id || now.pins.some((p) => siteOf(p.url) === site && p.icon)) return;
        void run(["browser", owner, "history", "icon", pin.url, icon, "--profile", id]).catch(() => {});
        setData((cur) => {
          const next = { ...cur, pins: cur.pins.map((p) => (siteOf(p.url) === site ? { ...p, icon } : p)) };
          topCache.set(id, next);
          return next;
        });
      });
    }
  }, [owner, active, profile.id, data.pins]);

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
        (cause: unknown) => showToast(errorText(cause) || "Couldn't pin site.", { tone: "error" }),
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
        (cause: unknown) => showToast(errorText(cause) || "Couldn't unpin site.", { tone: "error" }),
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
            className="group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-sm bg-fill-faint px-3 py-2 text-start transition-colors hover:bg-fill focus-visible:focus-ring"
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

/** One site's shortcut: its mark with its name under it, its address in the tip, pinned or unpinned from its menu. */
function SiteSquare({
  site,
  onOpen,
  onPin,
  onUnpin,
}: {
  site: PinnedSite;
  onOpen: (url: string) => void;
  onPin?: (url: string, title: string) => void;
  onUnpin?: (url: string) => void;
}) {
  const host = hostOf(site.url);
  const label = shortLabel(site.title, host);
  const { letter, bg } = monogramOf(host, label);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div data-slot="new-tab-pin" data-pinned={onUnpin ? "" : undefined} />}>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={label}
                onClick={() => onOpen(site.url)}
                className="flex w-18 cursor-pointer flex-col items-center gap-2 rounded-control py-2 text-label text-muted-foreground transition-colors hover:bg-fill hover:text-foreground focus-visible:focus-ring"
              />
            }
          >
            <SiteIcon
              src={site.icon}
              className="size-6"
              fallback={
                <span aria-hidden className={cx("flex size-6 shrink-0 items-center justify-center rounded-sm text-xs font-semibold text-background", bg)}>
                  {letter}
                </span>
              }
            />
            <span className="max-w-full truncate px-1">{label}</span>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="flex flex-col">
            <span>{site.title || host}</span>
            <span className="text-muted-foreground">{site.url}</span>
          </TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onOpen(site.url)}>Open</ContextMenuItem>
        {onPin && (
          <ContextMenuItem onClick={() => onPin(site.url, label)}>
            <Pin aria-hidden />
            Pin site
          </ContextMenuItem>
        )}
        {onUnpin && (
          <ContextMenuItem onClick={() => onUnpin(site.url)}>
            <Unpin aria-hidden />
            Unpin site
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The quiet `+ Pin a site` under the shortcuts: opens a popover to pin any URL or pick from recent sites and bookmarks. */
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
  const [error, setError] = useState<string | null>(null);

  const available = suggestions.filter((s) => !pinnedUrls.has(s.url)).slice(0, 5);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const resolved = webAddress(urlInput);
    if (!resolved) {
      setError("Enter a web address like linear.app or https://example.com");
      return;
    }
    setError(null);
    onPin(resolved, titleInput.trim() || hostOf(resolved));
    setUrlInput("");
    setTitleInput("");
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            data-slot="new-tab-pin-add"
            className="flex h-control-sm cursor-pointer items-center gap-1.5 rounded-control px-2.5 text-muted-foreground transition-colors hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          />
        }
      >
        <Plus aria-hidden className="size-icon-md" />
        Pin a site
      </PopoverTrigger>
      <PopoverContent align="center" className="w-72 rounded-menu p-3">
        <form onSubmit={submit} className="flex flex-col gap-2">
          <span className="text-xs font-medium text-foreground">Pin a site</span>
          <Input
            autoFocus
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (error) setError(null);
            }}
            placeholder="URL (e.g. linear.app)"
            aria-label="Site URL"
            className="h-control-sm text-xs"
          />
          {error && <p role="alert" className="text-2xs text-destructive">{error}</p>}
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

/** The pinned sites' shortcuts on the New Tab page: one centred row that wraps, `+ Pin a site` under it; no heading, as the browsers have none. */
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
    <section aria-label="Pinned sites" data-slot="new-tab-pins" className="flex flex-col items-center gap-8">
      {data.pins.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {data.pins.map((site) => (
            <SiteSquare key={site.url} site={site} onOpen={onOpen} onUnpin={onUnpin} />
          ))}
        </div>
      )}
      <AddPinTile suggestions={suggestions} pinnedUrls={pinnedUrls} onPin={onPin} />
    </section>
  );
}

/** Under the pins: the sites used most that aren't pinned, then the pages last opened. */
export function BrowserVisited({ data, onOpen, onPin }: { data: TopData; onOpen: (url: string) => void; onPin: (url: string, title: string) => void }) {
  // One pinned just now goes from here at once.
  const pinned = new Set(data.pins.map((pin) => siteOf(pin.url)));
  const frequent = data.frequent.filter((site) => !pinned.has(siteOf(site.url)));
  return (
    <>
      {frequent.length > 0 && (
        <section aria-label="Most visited" className="flex flex-col gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">Most visited</h2>
          <div className="flex flex-wrap justify-center gap-2">
            {frequent.map((site) => (
              <SiteSquare key={site.url} site={site} onOpen={onOpen} onPin={onPin} />
            ))}
          </div>
        </section>
      )}
      {data.recent.length > 0 && (
        <section aria-label="Recent" className="flex flex-col gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">Recent</h2>
          <div className="grid grid-cols-1 gap-x-2 @new-tab:grid-cols-2">
            {data.recent.map((page) => (
              <button
                key={page.url}
                type="button"
                title={page.url}
                onClick={() => onOpen(page.url)}
                className="flex h-browser-menu-item min-w-0 cursor-pointer items-center gap-2 rounded-menu-item px-2 text-start text-foreground transition-colors hover:bg-fill focus-visible:focus-ring"
              >
                <SiteIcon src={page.icon} className="size-icon-md" fallback={<Globe aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />} />
                <span className="min-w-0 truncate">{page.title || hostOf(page.url)}</span>
                {page.title && <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">{hostOf(page.url)}</span>}
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
