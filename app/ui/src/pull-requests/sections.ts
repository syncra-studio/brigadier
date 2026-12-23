import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { ask, onPulls, useDaemon, useOnline } from "../daemon";
import { useStored } from "../sidebar/sidebar";
import { LOOK_MS, mergePullUnits, normPullRef, parsePullRead, prRowOf, type PullHostKind, pullReadKey, pullReads, type PullsFound, type SeenPull, wholeSha } from "../../../shared/live-folders";
import type { PullRequest } from "../../../shared/pull-requests";

/* Shared live PR folder searches, hover-detail updates (`sawPr`), and host account/project scopes [D159 D262]. */

/** `authIssue`: the account or the host's limit stands in the way; `prs` are then the last read's. */
export type Found = PullsFound | null;

const seenDetail = new Map<string, SeenPull>();
const seenSubs = new Map<string, Set<() => void>>();
const EMPTY_SEEN: ReadonlyMap<string, SeenPull> = new Map();

/** PR hover read `pr` as the lists' rows take it; one read no later than theirs is left. */
export function sawPr(pr: PullRequest): void {
  const row = prRowOf(pr);
  const at = pr.checkedAtMs ?? 0;
  if (!row || at <= 0) return;
  const key = normPullRef(row.ref, row.url);
  const prev = seenDetail.get(key);
  if (prev && at <= prev.at) return;
  const failing = pr.checks.filter((each) => each.state === "failed").map((each) => ({ name: each.name, url: each.url }));
  const viewer = pr.viewer?.trim().toLowerCase();
  const asked = viewer ? pr.reviewers.some((each) => each.state === "requested" && each.login.toLowerCase() === viewer) : undefined;
  seenDetail.set(key, { row, at, sha: wholeSha(pr.head), failed: failing.length, failedCheckItems: row.checks != null ? failing : undefined, asked });
  for (const fn of seenSubs.get(key) ?? []) fn();
}

/** Subscribes to `sawPr` updates only for `refs` (no re-renders when unrelated PRs are hovered); disabled on account-filtered folders. */
export function useSeenPrs(refs: readonly string[], enabled: boolean): ReadonlyMap<string, SeenPull> {
  const refsKey = enabled ? refs.join("\n") : "";
  const list = useMemo(() => (refsKey ? refsKey.split("\n") : []), [refsKey]);
  const cache = useRef<{ sig: string; map: ReadonlyMap<string, SeenPull> }>({ sig: "", map: EMPTY_SEEN });
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!list.length) return () => {};
      for (const ref of list) (seenSubs.get(ref) ?? seenSubs.set(ref, new Set()).get(ref)!).add(listener);
      return () => list.forEach((ref) => { const s = seenSubs.get(ref); s?.delete(listener); if (s && !s.size) seenSubs.delete(ref); });
    },
    [list],
  );
  const getSnapshot = useCallback((): ReadonlyMap<string, SeenPull> => {
    if (!list.length) return EMPTY_SEEN;
    let sig = "";
    for (const ref of list) {
      const hit = seenDetail.get(ref);
      if (hit) sig += `${ref}:${hit.at}\n`;
    }
    if (!sig) return EMPTY_SEEN;
    if (cache.current.sig === sig) return cache.current.map;
    const map = new Map<string, SeenPull>();
    for (const ref of list) {
      const hit = seenDetail.get(ref);
      if (hit) map.set(ref, hit);
    }
    cache.current = { sig, map };
    return map;
  }, [list]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

const folders = pullReads((args) => new Promise((resolve) => ask({ op: "run", args }, resolve)));

export type LiveSearch = {
  found: Found | undefined;
  again: () => void;
  more: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  complete: boolean;
  lowerBound: boolean;
  loaded: boolean;
  online: boolean;
  rowAt: Readonly<Record<string, number>>;
};

type SpecSnap = {
  found: Found | undefined;
  hasMore: boolean;
  loadingMore: boolean;
  complete: boolean;
  lowerBound: boolean;
  loaded: boolean;
  rowAt: Readonly<Record<string, number>>;
};

const EMPTY_SNAP: SpecSnap = { found: undefined, hasMore: false, loadingMore: false, complete: false, lowerBound: false, loaded: false, rowAt: {} };
const activeSpecs = new Map<string, number>();
let ticker: ReturnType<typeof setInterval> | null = null;
let unbind: (() => void) | null = null;

function lookActive() {
  if (document.hidden || !activeSpecs.size) return;
  const byAccount = new Map<string | null, Set<string>>();
  for (const spec of activeSpecs.keys()) {
    const { queries, account } = parsePullRead(spec);
    if (!queries.length) continue;
    const set = byAccount.get(account) ?? byAccount.set(account, new Set()).get(account)!;
    for (const q of queries) set.add(q);
  }
  for (const [acct, set] of byAccount) folders.lookBatch([...set], acct);
}

function watchSpec(key: string): () => void {
  const prev = activeSpecs.get(key) ?? 0;
  activeSpecs.set(key, prev + 1);
  if (prev === 0) folders.look(key);
  if (!ticker) ticker = setInterval(lookActive, LOOK_MS);
  if (!unbind) {
    addEventListener("focus", lookActive);
    const off = onPulls(lookActive);
    unbind = () => (removeEventListener("focus", lookActive), off());
  }
  return () => {
    const left = (activeSpecs.get(key) ?? 1) - 1;
    if (left <= 0) activeSpecs.delete(key);
    else activeSpecs.set(key, left);
    if (!activeSpecs.size) {
      if (ticker) (clearInterval(ticker), (ticker = null));
      unbind?.();
      unbind = null;
    }
  };
}

/**
 * A live folder's search backed by the shared per-unit store and one app-wide timer/focus watcher: reads kept cache
 * without double fetches across overlapping folders and favorite tiles, refreshes stale units, and paginates on demand.
 */
export function useLiveSearch(query: string | null, on: boolean, account?: string | null): LiveSearch {
  const online = useOnline();
  const key = query ? pullReadKey(query, account) : null;
  const unitKeys = useMemo(() => {
    if (!key) return [];
    const parsed = parsePullRead(key);
    return parsed.queries.map((q) => pullReadKey(q, parsed.account));
  }, [key]);
  const cache = useRef<{ key: string | null; entries: (PullsFound | undefined)[]; more: boolean[]; snap: SpecSnap }>({ key: null, entries: [], more: [], snap: EMPTY_SNAP });
  const subscribe = useCallback((listener: () => void) => (unitKeys.length ? folders.onUnits(unitKeys, listener) : () => {}), [unitKeys]);
  const getSnapshot = useCallback((): SpecSnap => {
    if (!key || !unitKeys.length) return EMPTY_SNAP;
    const entries = unitKeys.map((u) => folders.units.get(u));
    const more = unitKeys.map((u) => folders.isLoadingMore(u));
    const prev = cache.current;
    if (prev.key === key && prev.entries.length === entries.length && prev.entries.every((e, i) => e === entries[i]) && prev.more.every((m, i) => m === more[i])) {
      return prev.snap;
    }
    const merged = mergePullUnits(key, unitKeys, folders.units, folders.rowAts);
    const loadingMore = more.some(Boolean);
    const hasErr = Boolean(merged.found?.error || merged.found?.authIssue);
    const snap: SpecSnap = {
      found: merged.found ?? undefined,
      hasMore: merged.hasMore,
      loadingMore,
      complete: merged.allOk && !merged.hasMore && !hasErr,
      lowerBound: merged.hasMore || !merged.allOk,
      loaded: merged.loaded,
      rowAt: merged.rowAt,
    };
    cache.current = { key, entries, more, snap };
    return snap;
  }, [key, unitKeys]);
  const snap = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (!online || !on || !key) return;
    return watchSpec(key);
  }, [online, on, key]);
  const again = useCallback(() => { if (key) folders.again(key); }, [key]);
  const more = useCallback(() => { if (key) folders.more(key); }, [key]);
  return { ...snap, online: Boolean(online), again, more };
}

/** `accountKeys`: each account whole, `forge:host:login`. */
export type Scopes = { accounts: string[]; githubAccounts?: string[]; accountKeys?: string[]; projects: { id: string; name: string; repos: string[]; hosts?: PullHostKind[] }[] };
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
            accountKeys: reply.accountKeys,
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
