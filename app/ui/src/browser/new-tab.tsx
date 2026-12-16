import { useCallback, useEffect, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Segmented } from "../components/segmented";
import { StateDot } from "../components/state-dot";
import { useRow } from "../daemon";
import { ArrowUpRight, Pin, Unpin } from "../icons";
import { run } from "../onboarding/api";
import { ago } from "../panel/words";
import { HOME, type Tab } from "../shell/tab-store";
import { known, useDefaultProfile, useProfiles, useSessionProfile } from "./profiles";

export type PinnedSite = { url: string; title: string };
export type RecentSite = { url: string; title: string; at: number };
export type BookmarkSite = { url: string; title: string; folder: string };
export type TopData = { pins: PinnedSite[]; recent: RecentSite[]; bookmarks: BookmarkSite[] };

const EMPTY_TOP: TopData = { pins: [], recent: [], bookmarks: [] };
/** Instant first-paint cache per profile so opening a new tab never flashes empty. */
const topCache = new Map<string, TopData>();

const MONOGRAM_BG = ["bg-glyph-1", "bg-glyph-2", "bg-glyph-3", "bg-glyph-4", "bg-glyph-5", "bg-glyph-6", "bg-glyph-7", "bg-glyph-8"] as const;

export function hostOf(url: string): string {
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

/** A site's monogram: its host's first letter on one of the eight glyph colours, picked by hash. */
export function Mono({ url, label, size = "md" }: { url: string; label: string; size?: "sm" | "md" }) {
  const { letter, bg } = monogramOf(hostOf(url), label);
  return (
    <span
      aria-hidden
      className={cx(
        "flex shrink-0 items-center justify-center font-semibold text-background",
        bg,
        size === "sm" ? "size-5 rounded-sm text-2xs" : "size-7 rounded-control text-xs",
      )}
    >
      {letter}
    </span>
  );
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
export function useLocalServers(owner: string, active: boolean): string[] {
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
  return servers;
}

export function LocalServers({ servers, onOpen }: { servers: readonly string[]; onOpen: (url: string) => void }) {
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

type Source = "recent" | "bookmarks";
const SOURCES = [
  { value: "recent", label: "Recent" },
  { value: "bookmarks", label: "Bookmarks" },
] as const;

/** Whether the Sites column has anything to list. */
export const hasSites = (data: TopData) => data.recent.length > 0 || data.bookmarks.length > 0;

/** The Sites column: recent visits or bookmarks, each one click from pinned. */
export function BrowserRecents({
  data,
  className,
  onOpen,
  onPin,
  onUnpin,
}: {
  data: TopData;
  className?: string;
  onOpen: (url: string) => void;
  onPin: (url: string, title: string) => void;
  onUnpin: (url: string) => void;
}) {
  const [picked, setPicked] = useState<Source | null>(null);
  if (!hasSites(data)) return null;
  const marks = data.bookmarks.length;
  const source: Source = marks === 0 ? "recent" : (picked ?? (data.recent.length > 0 ? "recent" : "bookmarks"));
  const pinnedUrls = new Set(data.pins.map((p) => p.url));
  const seen = new Set<string>();
  const items: { url: string; title: string; side: string }[] = [];
  const now = Date.now();
  for (const item of source === "recent" ? data.recent : data.bookmarks) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    items.push({ url: item.url, title: item.title, side: "at" in item ? (item.at ? ago(item.at, now) : "") : item.folder });
    if (items.length >= 8) break;
  }

  return (
    <section aria-label="Sites" data-slot="new-tab-recents" className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <div className="-ms-0.5 flex h-6 items-center justify-between gap-2">
        {marks > 0 ? (
          <Segmented label="Show" value={source} onChange={setPicked} options={SOURCES} />
        ) : (
          <h2 className="ms-0.5 text-xs font-medium text-muted-foreground">Recent</h2>
        )}
        <span className="truncate text-xs text-quiet-foreground">{source === "recent" ? "Today and earlier" : `${marks} bookmark${marks === 1 ? "" : "s"}`}</span>
      </div>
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
                      className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-session-tab px-2 text-start transition-colors hover:bg-fill-faint focus-visible:focus-ring"
                    >
                      <Mono url={item.url} label={label} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-foreground">{label}</span>
                      <span className="hidden max-w-44 shrink-0 truncate text-xs text-quiet-foreground @new-tab:inline">{host}</span>
                      <span className="w-24 shrink-0 truncate text-end text-xs text-muted-foreground tabular-nums">{item.side}</span>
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
                  pinned ? "text-foreground opacity-100" : "opacity-0 group-hover/recent:opacity-100",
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
