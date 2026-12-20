import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { ask, useDaemon, useDaemonStatus, useOnline, useRows } from "../daemon";
import { store } from "../onboarding/api";
import { useStored } from "../sidebar/sidebar";
import { freshRows, type LivePull, LOOK_MS, prRowOf, type PullHostKind, pullReadKey, pullReads, type PullsFound } from "../../../shared/live-folders";
import type { PullRequest } from "../../../shared/pull-requests";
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
// When each view last asked the host, so one on its way isn't asked again; one that failed takes it back.
const askedAt = new Map<string, number>();
// When a PR was last written to on its page: a read before it is stale.
let wroteAt = 0;
const writes = store(0);
/** Each PR's last page read this run, as a row by its ref with when it was read: what's done there shows in the lists at once. */
const seen = store<Record<string, { row: PrRow; at: number }>>({});

/** PR page read `pr` as the lists' rows take it; one read no later than theirs is left. */
export function sawPr(pr: PullRequest): void {
  const row = prRowOf(pr);
  const at = pr.checkedAtMs ?? 0;
  if (!row) return;
  const key = row.ref.toLowerCase();
  const was = seen.get()[key];
  if (!was || at > was.at) seen.set({ ...seen.get(), [key]: { row, at } });
}

/** A PR was written to on its page: the lists showing read again, the rest when next shown. */
export function prWritten(): void {
  wroteAt = Date.now();
  writes.set(writes.get() + 1);
}

/** Rows with the newest word on each, as the live folders show them: a chat's watch read, or the PR page's last read. */
export function useFresh(): (rows: PrRow[], readAt?: number | null) => LivePull[] {
  const rows = useRows();
  const pages = seen.use();
  return useMemo(() => {
    const chats = (rows ?? []).filter((row) => row.prs?.prs.length && !row.archived);
    const read = Object.values(pages);
    return (found: PrRow[], readAt: number | null = null) => freshRows(found, readAt, chats, read);
  }, [rows, pages]);
}

/**
 * The sections' rows: the kept read at once, then live if missing or stale; the kept read again on focus and every minute
 * while shown, live once stale, and unconditionally on `again` or a write on a PR's page. `flags` go with each read
 * (`--as <login>`); a reply to queries or flags since changed is dropped. `reading`: this view's is on its way.
 */
export function useSections(queries: string[], flags: string[] = []): { read: Read | null; reading: boolean; again: () => void } {
  const { daemon } = useDaemonStatus();
  const key = [...queries, "", ...flags].join("\n");
  const [read, setRead] = useState<Read | null>(() => last.get(key) ?? null);
  // Each view's reads on their way.
  const [reads, setReads] = useState<Record<string, number>>({});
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
    // A kept read fills what isn't shown yet, or takes the place of an older one (another window's read).
    let changed = !keptOnly;
    (reply.found as Found[]).forEach((each, i) => {
      const query = askedQueries[i]!;
      if (keptOnly && !(each && (each.okAt ?? 0) > (found[query]?.okAt ?? -1))) return;
      found[query] = each;
      changed = true;
    });
    if (!changed) return;
    last.set(asked, { found });
    if (asked === asking.current) setRead({ found });
  };
  const again = () => {
    if (!queries.length) return;
    const was = askedAt.get(key) ?? 0;
    askedAt.set(key, Date.now());
    const turn = ++asks;
    const snapshot = queries;
    const count = (by: number) => setReads((all) => ({ ...all, [key]: (all[key] ?? 0) + by }));
    count(1);
    ask({ op: "run", args: ["host", "@", "search", ...snapshot, ...flags] }, (reply) => {
      count(-1);
      // One that failed doesn't hold the next back: focus or the next look asks again.
      if (!reply.ok || (reply.found as Found[]).some((each) => each?.error)) askedAt.set(key, was);
      if (reply.error !== "disconnected") land(key, snapshot, reply, turn);
    });
  };
  // Stale: asked, read whole and every section's read all older than a minute, or than the last write on a PR's page.
  const stale = () => {
    const found = last.get(key)?.found ?? {};
    const okAt = Math.min(...queries.map((query) => found[query]?.okAt ?? 0));
    const freshAt = Math.max(askedAt.get(key) ?? 0, cachedAt.get(key) ?? 0, okAt);
    return freshAt <= wroteAt || Date.now() - freshAt > FRESH_MS;
  };
  useEffect(() => {
    if (!daemon || !queries.length) return;
    const snapshot = queries;
    const look = () =>
      ask({ op: "run", args: ["host", "@", "search", ...snapshot, ...flags, "--kept"] }, (reply) => {
        if (reply.error === "disconnected") return;
        land(key, snapshot, reply);
        if (stale()) again();
      });
    look();
    if (stale()) again();
    const timer = setInterval(() => document.hidden || look(), LOOK_MS);
    addEventListener("focus", look);
    return () => (clearInterval(timer), removeEventListener("focus", look));
  }, [daemon, key]);
  // A write on a PR's page: read again now.
  const wrote = writes.use();
  const heard = useRef(wrote);
  useEffect(() => {
    if (heard.current === wrote) return;
    heard.current = wrote;
    if (daemon) again();
  }, [wrote]);
  return { read, reading: (reads[key] ?? 0) > 0, again };
}

const folders = pullReads((args) => new Promise((resolve) => ask({ op: "run", args }, resolve)));

/**
 * A live folder's one search: the kept read at once, on focus and every minute, as Rust reads kept folders again with no
 * word of it; the host asked only when that's missing or stale, and on `again`. Off, it's as last read.
 */
export function useLiveSearch(query: string | null, on: boolean, account?: string | null): { found: Found | undefined; again: () => void } {
  const online = useOnline();
  const all = useSyncExternalStore(folders.all.subscribe, folders.all.get);
  useEffect(() => {
    if (!online || !on || !query) return;
    const look = () => folders.look(query, account);
    look();
    const timer = setInterval(() => document.hidden || look(), LOOK_MS);
    addEventListener("focus", look);
    return () => (clearInterval(timer), removeEventListener("focus", look));
  }, [online, on, query, account]);
  const key = query ? pullReadKey(query, account) : null;
  return { found: key ? all[key] : undefined, again: () => query && folders.again(query, account) };
}

export type Scopes = { accounts: string[]; githubAccounts?: string[]; projects: { id: string; name: string; repos: string[]; hosts?: PullHostKind[] }[] };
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
          const next: Scopes = {
            accounts: reply.accounts,
            ...(Array.isArray(reply.githubAccounts) ? { githubAccounts: reply.githubAccounts } : {}),
            projects: reply.projects,
          };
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

/** The menus' choices, Rust's `host @ scopes`: signed-in accounts and each project's repositories, cached in memory. */
export function useScopes(): Scopes | null {
  const { daemon, projects } = useDaemon();
  // The last read at once, so a revisit doesn't wait on it to ask for its rows [D262].
  const [scopes, setScopes] = useStored<Scopes | null>("pullRequests.scopes", null);
  // Read again as projects come, past the cache when the last read missed one, as the live folders do.
  const ids = (projects ?? []).map((each) => each.id).join(" ");
  const shown = scopesCache?.value ?? scopes;
  const fresh = !!shown && (projects ?? []).some((each) => !shown.projects.some((one) => one.id === each.id));
  useEffect(() => {
    if (!daemon) return;
    if (!fresh && scopesCache && Date.now() - scopesCache.at < SCOPES_TTL_MS) {
      if (scopes !== scopesCache.value) setScopes(scopesCache.value);
      return;
    }
    let live = true;
    void fetchScopes(fresh).then((next) => {
      if (!live) return;
      // Unread, the menus offer All alone and the search still goes.
      setScopes(next ?? scopes ?? { accounts: [], projects: [] });
    });
    return () => {
      live = false;
    };
  }, [daemon, ids]);
  return shown;
}
