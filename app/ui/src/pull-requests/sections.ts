import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { ask, useDaemonStatus, useOnline } from "../daemon";
import { store } from "../onboarding/api";
import { LOOK_MS, pullReads, type PullsFound } from "../../../shared/live-folders";
import type { PrRow } from "./route";

/* The searches behind the Pull Requests page's sections [D159 D262]. */

/** The page's sections, the state's qualifier put before the first three; Recently merged is merged already. */
export const SECTIONS = [
  { id: "authored", title: "Authored by me", query: "author:@me" },
  { id: "review", title: "Needs my review", query: "user-review-requested:@me" },
  { id: "team", title: "Needs my team's review", query: "review-requested:@me -user-review-requested:@me" },
  { id: "merged", title: "Recently merged", query: "is:merged involves:@me" },
] as const;
export type View = "compact" | "detailed";

/** `authIssue`: the account or the host's limit stands in the way; `prs` are then the last read's. */
export type Found = PullsFound | null;
/** One read of every shown section: the host's rows by query, or why it failed. */
type Read = { found: Record<string, Found>; error?: string };

// A read younger than this isn't asked again on remount or when the window comes back.
const FRESH_MS = 60_000;
// Each view's last read this run, by its queries and flags: a view seen before paints at once on a revisit [D262].
const last = new Map<string, Read>();
// When each view's live read last landed whole, so remounts and filter switches skip redundant fetches while fresh.
const cachedAt = new Map<string, number>();
// Reads asked so far, and each view's newest to have landed whole: an older one that lands after it is dropped.
let asks = 0;
const landed = new Map<string, number>();

/**
 * The sections' rows: the kept read at once when not yet in memory, then live if missing or stale; again on focus once
 * stale, and unconditionally on `again`. `flags` go with each read (`--as <login>`); a reply to queries or flags since
 * changed is dropped. `reading`: this view's is on its way.
 */
export function useSections(queries: string[], flags: string[] = []): { read: Read | null; reading: boolean; again: () => void } {
  const { daemon } = useDaemonStatus();
  const key = [...queries, "", ...flags].join("\n");
  const [read, setRead] = useState<Read | null>(() => last.get(key) ?? null);
  // Each view's reads on their way.
  const [reads, setReads] = useState<Record<string, number>>({});
  const at = useRef(0);
  const asking = useRef(key);
  asking.current = key;
  // Other queries or flags start from their own last read, or nothing: another view's rows aren't these.
  const [readKey, setReadKey] = useState(key);
  if (readKey !== key) {
    setReadKey(key);
    setRead(last.get(key) ?? null);
  }
  // A reply for a view since left is still remembered for it, but only the view asked for is shown.
  const land = (asked: string, askedQueries: string[], reply: Record<string, any>, turn?: number) => {
    const keptOnly = turn === undefined;
    if (!keptOnly && turn < (landed.get(asked) ?? 0)) return;
    if (!keptOnly && reply.ok && (reply.found as Found[]).every((each) => !each?.error)) {
      landed.set(asked, turn);
      cachedAt.set(asked, Date.now());
    }
    const now = last.get(asked);
    if (!reply.ok) return !keptOnly && asked === asking.current && setRead({ found: now?.found ?? {}, error: String(reply.error) });
    const found = { ...(now?.found ?? {}) };
    // A kept read only fills what isn't shown yet: it's never newer than this run's.
    (reply.found as Found[]).forEach((each, i) => (keptOnly ? each && !found[askedQueries[i]!] : true) && (found[askedQueries[i]!] = each));
    last.set(asked, { found });
    if (asked === asking.current) setRead({ found });
  };
  const again = () => {
    if (!queries.length) return;
    at.current = Date.now();
    const turn = ++asks;
    const snapshot = queries;
    const count = (by: number) => setReads((all) => ({ ...all, [key]: (all[key] ?? 0) + by }));
    count(1);
    ask({ op: "run", args: ["host", "@", "search", ...snapshot, ...flags] }, (reply) => {
      count(-1);
      if (reply.error !== "disconnected") land(key, snapshot, reply, turn);
    });
  };
  useEffect(() => {
    if (!daemon || !queries.length) return;
    const snapshot = queries;
    const hasMemory = last.has(key);
    if (!hasMemory) {
      ask({ op: "run", args: ["host", "@", "search", ...snapshot, ...flags, "--kept"] }, (reply) => land(key, snapshot, reply));
    }
    const freshAt = cachedAt.get(key) ?? 0;
    if (!hasMemory || Date.now() - freshAt >= FRESH_MS) again();
    const focus = () => Date.now() - Math.max(at.current, cachedAt.get(key) ?? 0) > FRESH_MS && again();
    addEventListener("focus", focus);
    return () => removeEventListener("focus", focus);
  }, [daemon, key]);
  return { read, reading: (reads[key] ?? 0) > 0, again };
}

const folders = pullReads((args) => new Promise((resolve) => ask({ op: "run", args }, resolve)));

/**
 * A live folder's one search: the kept read at once, on focus and every minute, as Rust reads kept folders again with no
 * word of it; the host asked only when that's missing or stale, and on `again`. Off, it's as last read.
 */
export function useLiveSearch(query: string | null, on: boolean): { found: Found | undefined; again: () => void } {
  const online = useOnline();
  const all = useSyncExternalStore(folders.all.subscribe, folders.all.get);
  useEffect(() => {
    if (!online || !on || !query) return;
    const look = () => folders.look(query);
    look();
    const timer = setInterval(() => document.hidden || look(), LOOK_MS);
    addEventListener("focus", look);
    return () => (clearInterval(timer), removeEventListener("focus", look));
  }, [online, on, query]);
  return { found: query ? all[query] : undefined, again: () => query && folders.again(query) };
}

export type Scopes = { accounts: string[]; projects: { id: string; name: string; repos: string[] }[] };
export const SCOPES_TTL_MS = 60_000;
export let scopesCache: { value: Scopes; at: number } | null = null;
let scopesPending: Promise<Scopes | null> | null = null;

/** Rust's `host @ scopes`: signed-in accounts and each project's repositories, cached a minute unless `fresh`. */
export function fetchScopes(fresh = false): Promise<Scopes | null> {
  if (!fresh && scopesCache && Date.now() - scopesCache.at < SCOPES_TTL_MS) return Promise.resolve(scopesCache.value);
  if (!scopesPending) {
    scopesPending = new Promise<Scopes | null>((resolve) => {
      ask({ op: "run", args: ["host", "@", "scopes"] }, (reply) => {
        scopesPending = null;
        if (reply.ok) {
          const next: Scopes = { accounts: reply.accounts, projects: reply.projects };
          scopesCache = { value: next, at: Date.now() };
          resolve(next);
        } else {
          resolve(null);
        }
      });
    });
  }
  return scopesPending;
}
