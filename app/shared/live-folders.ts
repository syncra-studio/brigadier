import { pastedRef } from "./prs";
import type { PrRow, PullRequest } from "./pull-requests";
import type { Pr, Row } from "./rows";
import type { Schedule, ScheduleRun } from "./schedules";
import type { Runner } from "./session/run";
import type { DismissedPr, PullFilter, PullFolderPrefs, PullState } from "./spaces";
import { store } from "./store";
import { hhmm } from "./words";

/*
 * What the Pull requests and Scheduled live folders list and in what order, for both apps. Rust reads the pull requests,
 * keeps each folder's filter and dismissed ones, and runs the schedules; this only merges and ranks what it says.
 */

export const PULL_PREFS: PullFolderPrefs = { filter: "involved", includeDrafts: true, states: ["open"], query: "", project: null, account: null, dismissed: {} };
export const PULL_FILTERS: { value: PullFilter; label: string }[] = [{ value: "review", label: "Waiting on me" }, { value: "authored", label: "Authored by me" }, { value: "involved", label: "Involved" }, { value: "all", label: "All" }];
export const PULL_STATES: { value: PullState; label: string }[] = [{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }, { value: "merged", label: "Merged" }];
const ROLES: Record<PullFilter, string> = { review: "review-requested:@me", authored: "author:@me", involved: "involves:@me", all: "" };

/** Canonical non-empty state list; older saved folders without `states` default to `["open"]`. */
export function normalizePullStates(states?: readonly PullState[]): PullState[] {
  if (!states?.length) return ["open"];
  const out = PULL_STATES.map((each) => each.value).filter((state) => states.includes(state));
  return out.length ? out : ["open"];
}

export type PullHostKind = "github" | "gitlab" | "bitbucket";

const PULL_HOSTS = new Set<string>(["github", "gitlab", "bitbucket"]);

/** Which known git hosts `projects` span, as reported by Rust's `host @ scopes`; empty when unknown or unscoped. */
export function pullHosts(projects: readonly { hosts?: readonly string[] }[]): Set<PullHostKind> {
  const hosts = new Set<PullHostKind>();
  for (const project of projects)
    for (const host of project.hosts ?? []) { const kind = host.toLowerCase(); if (PULL_HOSTS.has(kind)) hosts.add(kind as PullHostKind); }
  return hosts;
}

/** Normalized PR identity (`host/repo#num`, lowercase) for dedup, dismissals and cross-source matching. */
export const normPullRef = (ref: string, url?: string): string => (pastedRef(ref.trim()) ?? (url ? pastedRef(url) : null) ?? ref.trim()).toLowerCase();

/** Whether a qualified PR ref (`host/path#n`) belongs to one of `repos` (`owner/name` on github.com, `host/path` elsewhere). */
export function inPullRepos(ref: string, repos: readonly string[]): boolean {
  const hostPath = normPullRef(ref).split("#")[0] ?? "";
  if (!hostPath) return false;
  const slash = hostPath.indexOf("/"), host = slash >= 0 ? hostPath.slice(0, slash) : "", path = slash >= 0 ? hostPath.slice(slash + 1) : hostPath;
  return repos.some((repo) => { const target = repo.toLowerCase(); return target === hostPath || (host === "github.com" && target === path); });
}

/** Dedupes `repos` by ASCII case-insensitive exact match, keeping first spelling and input order (matches Rust `queries_with`). */
function dedupRepos(repos: readonly string[]): string[] {
  const seen = new Set<string>();
  return repos.filter((repo) => {
    const key = repo.replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function parsePullRead(spec: string, account?: string | null): { queries: string[]; account: string | null; key: string } {
  const tab = spec.indexOf("\t");
  const acct = (account ?? (tab >= 0 ? spec.slice(tab + 1).trim() || null : null))?.trim() || null;
  const queries = [...new Set((tab >= 0 ? spec.slice(0, tab) : spec).split("\n").filter(Boolean))];
  const joined = queries.join("\n");
  return { queries, account: acct, key: acct ? `${joined}\t${acct}` : joined };
}

/** Cache key for a folder search, matching Rust's `kept_key` (`query`, or `query\taccount`). */
export const pullReadKey = (query: string, account?: string | null): string => parsePullRead(query, account).key;

/** The folder's per-state searches, word for word as Rust's (spaces/pulls.rs): each state's kept read is found by these words. */
export function pullsQueries(prefs: PullFolderPrefs, repos: string[], allowUnscoped = false): string[] {
  const extra = (prefs.query ?? "").replace(/[\t\r\n]+/g, " ").trim();
  const uniqueRepos = dedupRepos(repos);
  if (!uniqueRepos.length && !(allowUnscoped && (prefs.filter !== "all" || Boolean(extra)))) return [];
  const role = ROLES[prefs.filter];
  return normalizePullStates(prefs.states).map((each) => {
    const state = each === "open" ? "is:open" : each === "closed" ? "is:closed is:unmerged" : "is:merged";
    return [state, role, !prefs.includeDrafts && each !== "merged" ? "draft:false" : "", ...uniqueRepos.map((repo) => `repo:${repo}`), extra].filter(Boolean).join(" ");
  }).filter(Boolean);
}

/** The folder's search key (per-state queries joined by `\n`, plus `\taccount` when scoped to an account) for `pullReads`. */
export function pullsQuery(prefs: PullFolderPrefs, repos: string[], allowUnscoped = false): string | null {
  const queries = pullsQueries(prefs, repos, allowUnscoped);
  if (!queries.length) return null;
  const account = (prefs.account ?? "").replace(/[\t\r\n]+/g, "").trim() || null;
  return pullReadKey(queries.join("\n"), account);
}

/** Why the host's reads stopped, as Rust sends it with a search. */
export type AuthIssue = { kind: "sso" | "rate_limited" | "signed_out"; host: string; url?: string | null; message: string; resetAtMs?: number | null };

/** One search's rows as Rust gives them, and why its last read failed. */
export type PullsFound = { query: string; okAt: number | null; error: string | null; prs: PrRow[]; next?: string | null; authIssue?: AuthIssue | null };

const STALE_MS = 5 * 60_000;
const KEPT_COALESCE_MS = 2_000;
const PAGE_SIZE = 30;
/** How often a folder showing looks for a newer kept read. */
export const LOOK_MS = 60_000;

const knownChecks = (c: string | null | undefined) => (c && c.toLowerCase() !== "unknown" ? c : null);
const sameIssue = (a?: AuthIssue | null, b?: AuthIssue | null) => a?.kind === b?.kind && a?.host === b?.host && a?.message === b?.message && a?.resetAtMs === b?.resetAtMs;
const samePrRow = (a: PrRow, b: PrRow) =>
  a.updatedAtMs === b.updatedAtMs && a.state === b.state && a.draft === b.draft && a.title === b.title && a.checks === b.checks &&
  a.review === b.review && a.mergeState === b.mergeState && a.mergeable === b.mergeable && a.head === b.head && a.base === b.base && a.unresolved === b.unresolved;
const overlayRow = (old: PrRow, now: PrRow): PrRow => {
  const said = Object.fromEntries(Object.entries(now).filter(([, v]) => v != null)) as PrRow;
  const keep = (said.state ?? old.state) === "open" && (!old.head || !now.head || old.head === now.head);
  return { ...old, ...said, checks: knownChecks(now.checks) ?? (keep ? knownChecks(old.checks) : null) };
};

/** Deduplicates search rows by normalized `host/repo#num`, keeping the newest row (`updatedAtMs`, then read timestamp). */
export function dedupPrRows(sources: { prs: PrRow[]; at: number; rowAt?: Readonly<Record<string, number>> }[]): { prs: PrRow[]; rowAt: Record<string, number> } {
  const by = new Map<string, { pr: PrRow; at: number }>();
  for (const { prs, at, rowAt } of sources)
    for (const pr of prs) {
      const k = normPullRef(pr.ref, pr.url), prAt = rowAt?.[k] ?? at, was = by.get(k);
      const newer = !was || (pr.updatedAtMs ?? 0) > (was.pr.updatedAtMs ?? 0) || ((pr.updatedAtMs ?? 0) === (was.pr.updatedAtMs ?? 0) && prAt >= was.at);
      by.set(k, { pr: !was ? pr : newer ? overlayRow(was.pr, pr) : overlayRow(pr, was.pr), at: Math.max(was?.at ?? 0, prAt) });
    }
  return { prs: [...by.values()].map((e) => e.pr), rowAt: Object.fromEntries([...by].map(([k, e]) => [k, e.at])) };
}

function normalizeUnit(u: string, raw: PullsFound, was?: PullsFound, wasRowAt?: Readonly<Record<string, number>>, continuation = false) {
  if ((raw.error || raw.authIssue) && !raw.prs.length && was?.prs.length) {
    return { found: { query: u, okAt: raw.okAt ?? was.okAt, error: raw.error ?? null, prs: was.prs, next: raw.next ?? was.next ?? null, authIssue: raw.authIssue ?? null }, rowAt: { ...(wasRowAt ?? {}) }, keptPrev: true };
  }
  const newAt = raw.okAt ?? (continuation ? Date.now() : 0);
  const sources = continuation && was?.prs.length
    ? (() => {
        const prevBy = new Map(was.prs.map((pr) => [normPullRef(pr.ref, pr.url), pr]));
        const fetched = raw.prs.filter((pr, i) => { const prev = prevBy.get(normPullRef(pr.ref, pr.url)); return !(prev && i < was.prs.length && samePrRow(prev, pr)); });
        return [{ prs: was.prs, at: was.okAt ?? 0, rowAt: wasRowAt }, { prs: fetched, at: newAt }];
      })()
    : [{ prs: raw.prs, at: newAt }];
  const { prs, rowAt } = dedupPrRows(sources);
  return { found: { query: u, okAt: raw.okAt ?? null, error: raw.error ?? null, prs, next: raw.next || null, authIssue: raw.authIssue ?? null }, rowAt, keptPrev: false };
}

/** Merges 1..N per-state units into one `PullsFound` (preserving `next`, errors, per-row timestamps, and newest rows). */
export function mergePullUnits(cacheKey: string, unitKeys: string[], units: ReadonlyMap<string, PullsFound>, unitRowAt?: ReadonlyMap<string, Readonly<Record<string, number>>>) {
  const entries = unitKeys.flatMap((u) => { const e = units.get(u); return e ? [{ u, e }] : []; });
  if (!entries.length) return { found: null as PullsFound | null, loaded: false, allOk: false, hasMore: false, rowAt: {} as Record<string, number> };
  const { prs, rowAt } = dedupPrRows(entries.map(({ u, e }) => ({ prs: e.prs, at: e.okAt ?? 0, rowAt: unitRowAt?.get(u) })));
  const present = entries.map((each) => each.e);
  const loaded = present.length === unitKeys.length, allOk = loaded && present.every((e) => e.okAt != null), hasMore = present.some((e) => Boolean(e.next));
  const found: PullsFound = { query: cacheKey, okAt: allOk ? Math.min(...present.map((e) => e.okAt!)) : null, error: present.find((e) => e.error)?.error ?? null, prs, next: present.find((e) => e.next)?.next ?? null, authIssue: present.find((e) => e.authIssue)?.authIssue ?? null };
  return { found, loaded, allOk, hasMore, rowAt };
}

type UnitMeta = { kept?: boolean; live?: boolean; more?: string; pendingAgain?: boolean; paged?: boolean; lookedAt?: number; tried?: number; landed?: number; fresh?: number };

/** One computer's folder searches, keyed per individual `(query, account)` unit so overlapping multi-state folders share reads and `--after` pagination. */
export function pullReads(run: Runner) {
  const all = store<Record<string, PullsFound>>({}), units = new Map<string, PullsFound>(), unitRowAt = new Map<string, Record<string, number>>();
  const views = new Map<string, string[]>(), subs = new Map<string, Set<() => void>>(), meta = new Map<string, UnitMeta>();
  let seq = 0;
  const of = (u: string) => meta.get(u) ?? meta.set(u, {}).get(u)!;
  const emit = (changed: Iterable<string>) => {
    const touched = new Set(changed);
    if (!touched.size) return;
    const nextAll: Record<string, PullsFound> = Object.fromEntries(units);
    for (const [k, uKeys] of views) { const m = mergePullUnits(k, uKeys, units, unitRowAt); if (m.found && (m.loaded || m.found.prs.length > 0)) nextAll[k] = m.found; }
    all.set(nextAll);
    const seen = new Set<() => void>();
    for (const u of touched) for (const fn of subs.get(u) ?? []) if (!seen.has(fn)) (seen.add(fn), fn());
  };
  const closed = (r: Record<string, any>) => r.error === "disconnected" || r.error === "closed";
  const first = (r: Record<string, any>) => (r.ok ? ((r.found as (PullsFound | null)[])?.[0] ?? null) : null);
  const setUnit = (u: string, found: PullsFound, rowAt?: Record<string, number>) => (units.set(u, found), rowAt && unitRowAt.set(u, rowAt));
  const landLive = (u: string, reply: Record<string, any>, raw: PullsFound | null, reqSeq: number, cursor?: string) => {
    const was = units.get(u), m = of(u);
    if (!reply.ok || !raw) setUnit(u, { ...(was ?? { query: u, okAt: null, prs: [], next: cursor ?? null }), error: String(reply.error ?? "It failed"), authIssue: null });
    else {
      const { found: norm, rowAt, keptPrev } = normalizeUnit(u, raw, was, unitRowAt.get(u), Boolean(cursor));
      if (cursor) {
        setUnit(u, { ...norm, okAt: norm.okAt ?? was?.okAt ?? null, next: !norm.error && norm.next === cursor ? null : norm.next }, rowAt);
        if (!keptPrev && !norm.error && !norm.authIssue) m.paged = true;
      } else if (!(was?.okAt != null && norm.okAt != null && norm.okAt < was.okAt)) {
        setUnit(u, norm, rowAt);
        if (!keptPrev) m.paged = false;
      }
    }
    m.landed = reqSeq;
  };
  const readLive = (query: string, acct: string | null, explicit: boolean) => {
    const u = pullReadKey(query, acct), m = of(u);
    if (m.live) return;
    if (m.more) { if (explicit) ((m.pendingAgain = true), (m.fresh = ++seq)); return; }
    const reqSeq = ++seq;
    Object.assign(m, { live: true, tried: Date.now(), fresh: reqSeq });
    void run(["host", "@", "search", query, ...(acct ? ["--as", acct] : [])]).then((reply) => {
      m.live = false;
      if (closed(reply)) return void (m.tried = undefined);
      if (reqSeq >= (m.landed ?? 0) && reqSeq >= (m.fresh ?? 0)) (landLive(u, reply, first(reply), reqSeq), emit([u]));
    });
  };
  const readKept = (queries: string[], acct: string | null, coalesce = false) => {
    const now = Date.now();
    const batch = [...new Set(queries)].flatMap((query) => {
      const u = pullReadKey(query, acct), m = of(u);
      if (m.kept || m.live || m.more || m.pendingAgain || (coalesce && now - (m.lookedAt ?? 0) < KEPT_COALESCE_MS)) return [];
      return ((m.kept = true), [{ query, u }]);
    });
    if (!batch.length) return;
    const reqSeq = ++seq;
    void run(["host", "@", "search", ...batch.map((e) => e.query), ...(acct ? ["--as", acct] : []), "--kept"]).then((reply) => {
      const changed: string[] = [], stale: string[] = [];
      batch.forEach(({ u }) => (of(u).kept = false));
      if (closed(reply)) return;
      const list = reply.ok ? (reply.found as (PullsFound | null)[]) : null, doneAt = Date.now();
      batch.forEach(({ query, u }, i) => {
        const m = of(u), was = units.get(u), raw = list?.[i] ?? null;
        if (m.live || m.more || m.pendingAgain) return;
        m.lookedAt = doneAt;
        if (raw) {
          const truncated = Boolean(raw.next) && Boolean(was) && (Boolean(m.paged) || was!.prs.length > PAGE_SIZE) && was!.prs.length >= raw.prs.length;
          if (truncated && was) {
            if (((raw.error ?? null) !== was.error || !sameIssue(raw.authIssue, was.authIssue)) && (reqSeq >= (m.fresh ?? 0) || (raw.okAt ?? 0) > (was.okAt ?? 0))) {
              setUnit(u, { ...was, error: raw.error ?? null, authIssue: raw.authIssue ?? null });
              changed.push(u);
            }
          } else {
            const { found: norm, rowAt, keptPrev } = normalizeUnit(u, raw, was, unitRowAt.get(u));
            const fresher = !was || (norm.okAt ?? 0) > (was.okAt ?? 0) || (norm.okAt != null && norm.okAt === was.okAt && norm.prs.length > was.prs.length);
            const errChange = !was?.okAt && !norm.okAt && (norm.error !== was?.error || !sameIssue(norm.authIssue, was?.authIssue));
            if ((fresher || errChange) && (reqSeq >= (m.fresh ?? 0) || (norm.okAt ?? 0) > (was?.okAt ?? 0))) {
              setUnit(u, norm, rowAt);
              if (!keptPrev && !norm.next && !norm.error && !norm.authIssue) m.paged = false;
              changed.push(u);
            }
          }
        }
        const cur = units.get(u);
        if (!m.paged && (cur?.prs.length ?? 0) <= PAGE_SIZE && doneAt - Math.max(cur?.okAt ?? 0, m.tried ?? 0) > STALE_MS) stale.push(query);
      });
      emit(changed);
      for (const q of stale) readLive(q, acct, false);
    });
  };
  const track = (spec: string, account?: string | null) => {
    const p = parsePullRead(spec, account), unitKeys = p.queries.map((q) => pullReadKey(q, p.account));
    if (unitKeys.length > 1 && !views.has(p.key)) views.set(p.key, unitKeys);
    return p;
  };
  const more = (spec: string, account?: string | null): boolean => {
    const { queries, account: acct } = track(spec, account);
    for (const query of queries) {
      const u = pullReadKey(query, acct), cursor = units.get(u)?.next, m = of(u);
      if (!cursor) continue;
      if (m.more || m.live || m.pendingAgain) return false;
      const reqSeq = ++seq;
      m.more = cursor;
      emit([u]);
      void run(["host", "@", "search", query, ...(acct ? ["--as", acct] : []), "--after", cursor]).then((reply) => {
        if (m.more === cursor) m.more = undefined;
        if (m.pendingAgain) { m.pendingAgain = false; emit([u]); if (!closed(reply)) readLive(query, acct, true); return; }
        if (closed(reply) || reqSeq < (m.fresh ?? 0) || reqSeq < (m.landed ?? 0) || units.get(u)?.next !== cursor) return emit([u]);
        landLive(u, reply, first(reply), reqSeq, cursor);
        emit([u]);
      });
      return true;
    }
    return false;
  };
  const onUnits = (unitKeys: readonly string[], fn: () => void): (() => void) => {
    for (const u of unitKeys) (subs.get(u) ?? subs.set(u, new Set()).get(u)!).add(fn);
    return () => unitKeys.forEach((u) => { const s = subs.get(u); s?.delete(fn); if (s && !s.size) subs.delete(u); });
  };
  return {
    all, units: units as ReadonlyMap<string, PullsFound>, rowAts: unitRowAt as ReadonlyMap<string, Readonly<Record<string, number>>>,
    isLoadingMore: (u: string) => Boolean(meta.get(u)?.more), more, onUnits,
    look: (spec: string, account?: string | null) => { const p = track(spec, account); if (p.queries.length) readKept(p.queries, p.account, true); },
    lookBatch: (queries: string[], account: string | null) => { if (queries.length) readKept(queries, account, false); },
    again: (spec: string, account?: string | null) => { const p = track(spec, account); for (const q of p.queries) readLive(q, p.account, true); },
  };
}

/** One calm line for a search that failed, over the rows still held. */
export function staleWords(issue: AuthIssue | null | undefined, error: string | null | undefined): string | null {
  if (issue?.kind === "rate_limited") return `${issue.host} is busy${issue.resetAtMs ? `, back at ${hhmm(issue.resetAtMs)}` : ""}`;
  // With no account signed in, there is no host to name.
  if (issue) return issue.host ? `Sign in to ${issue.host} to refresh` : "Sign in to refresh";
  return error ? "Couldn't refresh" : null;
}

/** A pull request as a live folder lists it: from a chat that has it, the folder's search, or both. */
export type LivePull = PrRow & {
  /** The chat it's linked to, and its full head SHA (which search doesn't say). */
  session?: string; sha?: string; failed: number; failedCheckItems?: { name: string; url?: string | null }[] | null;
  conflicts: boolean; changes: boolean; asked: boolean; behind: boolean; running: boolean; approved: boolean;
};

const SHA = /^[0-9a-f]{40,}$/i;
const MARKS: Record<string, string> = { pass: "success", fail: "failure", pending: "pending" };
export const wholeSha = (sha: string | null | undefined) => (sha && SHA.test(sha) ? sha : undefined);

function ofChat(pr: Pr, session: string): LivePull[] {
  const ref = pr.url && pastedRef(pr.url);
  if (!ref) return [];
  const { number, title, state, draft, author, base, createdAtMs, updatedAtMs, mergeState, review, unresolved, failedCheckItems, health } = pr;
  const failed = pr.failed ?? (health === "failed" ? 1 : 0), running = health === "running" || (pr.running ?? 0) > 0;
  const checks = pr.checks?.all ? (MARKS[pr.checks.mark] ?? null) : failed > 0 ? "failure" : running ? "pending" : (pr.passed ?? 0) > 0 && pr.failed === 0 ? "success" : null;
  return [{
    ref, number, title, url: pr.url!, state, draft, author, base, createdAtMs, updatedAtMs, mergeState, review, unresolved, failedCheckItems, session,
    head: pr.branch, checks, sha: wholeSha(pr.head), failed, running, approved: pr.approved === true, asked: Boolean(pr.reviewRequested),
    conflicts: health === "conflicts" || mergeState === "dirty", changes: health === "changes" || review === "changes_requested", behind: health === "behind" || mergeState === "behind",
  }];
}

const ofSearch = (pr: PrRow, asked: boolean): LivePull => ({
  ...pr, checks: knownChecks(pr.checks),
  failed: pr.checks === "failure" || pr.checks === "error" ? 1 : 0, running: pr.checks === "pending" || pr.checks === "expected",
  conflicts: pr.mergeable === false || pr.mergeState === "dirty", changes: pr.review === "changes_requested",
  asked: asked || pr.review === "review_required", behind: pr.mergeState === "behind", approved: pr.review === "approved",
});

const sameHead = (a: LivePull, b: LivePull) => (a.sha && b.sha ? a.sha.toLowerCase() === b.sha.toLowerCase() : !a.head || !b.head || a.head === b.head);

/** `now`'s word over `old`'s; preserves known failed/running status for the same open head if `now`'s checks are unknown/null, clearing on head change, success or closure. */
function over(old: LivePull, now: LivePull, exactFailed = false): LivePull {
  const said = Object.fromEntries(Object.entries(now).filter(([, value]) => value != null)) as LivePull;
  const open = (said.state ?? old.state) === "open", same = open && sameHead(old, now);
  const nowChecks = knownChecks(now.checks), known = nowChecks != null || now.failed > 0 || now.running;
  const failed = !open ? 0 : known ? (exactFailed || now.failedCheckItems != null ? now.failed : now.failed && Math.max(now.failed, same ? old.failed : 0)) : same ? old.failed : 0;
  const running = open && (known ? now.running : same ? old.running : false);
  const checks = open ? (nowChecks ?? (same && !known ? knownChecks(old.checks) : null)) : nowChecks;
  const failedCheckItems = failed === 0 ? undefined : known ? (now.failedCheckItems ?? (same ? old.failedCheckItems : undefined)) : old.failedCheckItems;
  return { ...old, ...said, checks, failed, running, failedCheckItems };
}

/** Two reads of one pull request: the newer one's word (updatedAtMs, then readAt tie-break), what it doesn't say from the other. */
const merged = (a: LivePull, b: LivePull, aAt = 0, bAt = 0) =>
  (b.updatedAtMs ?? 0) > (a.updatedAtMs ?? 0) || ((b.updatedAtMs ?? 0) === (a.updatedAtMs ?? 0) && bAt > aAt) ? over(a, b) : over(b, a);

/**
 * A search's rows read at `foundAt`, each with the newer word on it a chat's read (`chats`) has, as a live folder merges
 * them, then its page's last read (`seen`) if nothing read it since; none added or dropped.
 */
export function freshRows(found: PrRow[], foundAt: number | null, chats: Pick<Row, "id" | "prs">[], seen: { row: PrRow; at: number }[]): LivePull[] {
  const newer = new Map<string, LivePull>(), chatAt = new Map<string, number>();
  for (const row of chats) {
    const at = row.prs?.okAt ?? 0;
    for (const pr of row.prs?.prs ?? [])
      ofChat(pr, row.id).forEach((read) => {
        const pull = { ...read, checks: pr.checks?.all ? MARKS[pr.checks.mark] : null };
        const key = normPullRef(pull.ref, pull.url), was = newer.get(key);
        newer.set(key, was ? merged(was, pull, chatAt.get(key) ?? 0, at) : pull);
        chatAt.set(key, Math.max(chatAt.get(key) ?? 0, at));
      });
  }
  const pages = new Map(seen.map((each) => [normPullRef(each.row.ref, each.row.url), each]));
  // A tie goes to the chat's read, which is never older than the search's.
  return found.map((pr) => {
    const key = normPullRef(pr.ref, pr.url), chat = newer.get(key), at = chatAt.get(key) ?? 0;
    const row = chat ? merged(chat, ofSearch(pr, false), at, foundAt ?? 0) : ofSearch(pr, false);
    const page = pages.get(key);
    return page && page.at > Math.max(foundAt ?? 0, at, row.updatedAtMs ?? 0) ? over(row, ofSearch(page.row, false)) : row;
  });
}

/** A PR's page read as a search row; when it changed isn't known, so it keeps the other reads'. */
export function prRowOf(pr: PullRequest): PrRow | null {
  if (!pr.ref) return null;
  const of = (state: PullRequest["checks"][number]["state"]) => pr.checks.some((each) => each.state === state);
  const changes = Boolean(pr.blockers?.changesBy.length);
  return {
    ref: pr.ref, number: pr.number, title: pr.title, url: pr.url, state: pr.state === "draft" ? "open" : pr.state, draft: pr.state === "draft",
    author: pr.openedBy, createdAtMs: pr.openedAtMs, head: pr.branch, base: pr.base, additions: pr.additions, deletions: pr.deletions,
    checks: of("failed") ? "failure" : of("running") ? "pending" : of("passed") ? "success" : null,
    mergeable: pr.blockers?.conflicts ? false : pr.mergeState && pr.mergeState !== "unknown" ? pr.mergeState !== "dirty" : null,
    mergeState: pr.mergeState, review: changes ? "changes_requested" : pr.reviewers.some((each) => each.state === "approved") ? "approved" : null,
    unresolved: new Set(pr.comments.flatMap((each) => (each.thread && each.resolved === false ? [each.thread] : []))).size,
  };
}

/** How urgent each is, worst first, with the word its row shows; one with none shows its number. */
const RANKS: { when: (pull: LivePull) => boolean; label?: string; tone?: PullTone }[] = [
  { when: (pull) => pull.conflicts, label: "Conflicts", tone: "bad" },
  { when: (pull) => pull.failed > 0, label: "Failing", tone: "bad" },
  { when: (pull) => pull.changes, label: "Changes", tone: "warn" },
  { when: (pull) => pull.asked && !pull.draft },
  { when: (pull) => pull.behind, label: "Behind", tone: "quiet" },
  { when: (pull) => pull.running, label: "Running", tone: "quiet" },
  { when: (pull) => (pull.unresolved ?? 0) > 0 },
  { when: (pull) => pull.approved, label: "Approved", tone: "good" },
  { when: (pull) => !pull.draft },
  { when: () => true },
];
/** The most urgent open ones first, then closed and merged newest first. */
export const byUrgency = (a: LivePull, b: LivePull) => {
  const openDiff = Number(a.state !== "open") - Number(b.state !== "open");
  if (openDiff) return openDiff;
  if (a.state !== "open") return (b.mergedAtMs ?? b.updatedAtMs ?? 0) - (a.mergedAtMs ?? a.updatedAtMs ?? 0);
  return pullRank(a) - pullRank(b) || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
};
export type PullTone = "bad" | "warn" | "good" | "quiet";
const pullRank = (pull: LivePull) => RANKS.findIndex((each) => each.when(pull));
export const pullBadge = (pull: LivePull): { label: string; tone: PullTone } => {
  if (pull.state !== "open") return { label: pull.state === "merged" ? "Merged" : "Closed", tone: "quiet" };
  const { label, tone = "quiet" } = RANKS[pullRank(pull)]!;
  return { label: label ?? `#${pull.number}`, tone };
};
/** What a PR list's row says at its end: merged or closed, else what's most urgent as the live folders rank it, else
 * passing checks (`passed`, drawn as a check); none when nothing does. */
export function pullCue(row: LivePull): { label: string; tone: PullTone; passed?: boolean } | null {
  if (row.state !== "open") return { label: row.state === "merged" ? "Merged" : "Closed", tone: "quiet" };
  const badge = pullBadge(row);
  if (badge.label !== `#${row.number}`) return badge;
  return row.checks === "success" ? { label: "Checks passed", tone: "good", passed: true } : null;
}
/** What a closed folder still says of it: conflicts or failing checks on an open pull request. */
export const inTrouble = (pull: LivePull) => pull.state === "open" && (pull.conflicts || pull.failed > 0);

/** Whether a dismissed one is worse, or new, since: it shows again. */
export const isBack = (was: DismissedPr, pull: LivePull) =>
  Boolean(was.head && pull.sha && was.head !== pull.sha) || pull.failed > was.failed || (pull.conflicts && !was.conflicts) || (pull.unresolved ?? 0) > was.unresolved;

/** How it stands, kept as it's dismissed; and the same as `folder pulls <id>` takes it. */
export const dismissal = (pull: LivePull): DismissedPr => ({ atMs: Date.now(), head: pull.sha ?? null, failed: pull.failed, conflicts: pull.conflicts, unresolved: pull.unresolved ?? 0 });
export const dismissArgs = (pull: LivePull): string[] => [
  "dismiss", pull.ref, ...(pull.sha ? ["--head", pull.sha] : []), ...(pull.failed ? ["--failed", String(pull.failed)] : []),
  ...(pull.conflicts ? ["--conflicts"] : []), ...(pull.unresolved ? ["--unresolved", String(pull.unresolved)] : []),
];

/** Fresh PR detail read from hover/page (`sawPr`), applied to matching rows in live folders when newer. */
export type SeenPull = { row: PrRow; at: number; sha?: string; failed: number; failedCheckItems?: { name: string; url?: string | null }[]; asked?: boolean };
export type LivePullExtra = { rowAt?: Readonly<Record<string, number>>; seen?: ReadonlyMap<string, SeenPull> };

/** A folder's pull requests: its search's rows enriched with chats and fresh hover reads (unscoped folders only), less dismissed, most urgent first. */
export function livePulls(chats: Pick<Row, "id" | "prs">[], found: PrRow[], prefs: PullFolderPrefs, extra?: LivePullExtra): LivePull[] {
  const states = normalizePullStates(prefs.states);
  const accountScoped = Boolean(prefs.account?.trim());
  const narrowed = Boolean(prefs.query?.trim() || accountScoped) || !states.includes("open") || prefs.filter === "review" || prefs.filter === "authored";
  const by = new Map<string, LivePull>(), readAt = new Map<string, number>();
  const put = (key: string, pull: LivePull, at: number, addIfNew: boolean) => {
    const was = by.get(key);
    if (was) (by.set(key, merged(was, pull, readAt.get(key) ?? 0, at)), readAt.set(key, Math.max(readAt.get(key) ?? 0, at)));
    else if (addIfNew) (by.set(key, pull), readAt.set(key, at));
  };
  for (const pr of found) { const p = ofSearch(pr, prefs.filter === "review"); const k = normPullRef(p.ref, p.url); put(k, p, extra?.rowAt?.[k] ?? 0, true); }
  if (!accountScoped) {
    for (const row of chats)
      for (const pr of row.prs?.prs ?? [])
        for (const p of ofChat(pr, row.id)) put(normPullRef(p.ref, p.url), p, row.prs?.okAt ?? 0, !narrowed);
    for (const [key, pull] of by) {
      const hit = extra?.seen?.get(key);
      if (!hit || hit.at <= Math.max(readAt.get(key) ?? 0, pull.updatedAtMs ?? 0)) continue;
      const base = ofSearch(hit.row, false);
      by.set(key, over(pull, { ...base, sha: hit.sha, failed: hit.failed, failedCheckItems: hit.failedCheckItems, asked: pull.asked || Boolean(hit.asked) || base.asked }, true));
      readAt.set(key, hit.at);
    }
  }
  const dismissed = new Map(Object.entries(prefs.dismissed).map(([ref, was]) => [normPullRef(ref), was]));
  return [...by.entries()].filter(([k, pull]) => { const was = dismissed.get(k); return states.includes(pull.state as PullState) && (prefs.includeDrafts || !pull.draft) && (!was || isBack(was, pull)); }).map(([, p]) => p).sort(byUrgency);
}

/** Whether the chat is woken for this pull request; one that names none is woken for all it lists. */
export const isWatching = (watch: Row["prWatch"], ref: string) => Boolean(watch?.enabled) && (!watch!.prs.length || watch!.prs.some((each) => each.toLowerCase() === ref.toLowerCase()));
/** `host <chat> …` that turns it; off while all are watched is off for all, as Rust can't leave out one. */
export const watchArgs = (watch: Row["prWatch"], ref: string): string[] =>
  isWatching(watch, ref) ? ["watch", "off", ...(watch!.prs.length ? ["--pr", watch!.prs.find((each) => each.toLowerCase() === ref.toLowerCase())!] : [])] : ["watch", "on", "--pr", ref];

/** What a schedule says first: a run needs you or is under way, its last one failed or was stopped, its next, or that it's paused. */
const STANDS = ["needs", "running", "failed", "stopped", "next", "paused"] as const;
export type ScheduleStand = (typeof STANDS)[number];
type RunRow = Pick<Row, "id" | "mark" | "schedule" | "archived" | "sent">;

const runFailed = (run: ScheduleRun | undefined) => Boolean(run && (run.error || (run.how && run.how !== "done" && run.how !== "stopped")));

/** How a chat a schedule started stands: the part its row alone says. */
export const runStand = (row: Pick<Row, "mark"> | undefined): ScheduleStand => (row?.mark === "needs" ? "needs" : row?.mark === "working" ? "running" : row?.mark === "amber" ? "failed" : "next");

/** Each schedule with how it stands and the chat that says so, the one to look at first on top. */
export function rankSchedules<T extends RunRow>(schedules: Schedule[], rows: T[]): { schedule: Schedule; stand: ScheduleStand; run?: T }[] {
  return schedules.map((schedule) => {
    const runs = rows.filter((row) => row.schedule === schedule.id && !row.archived);
    const run = runs.find((row) => row.mark === "needs") ?? runs.find((row) => row.mark === "working");
    const stand: ScheduleStand = run ? runStand(run) : runFailed(schedule.runs[0]) ? "failed" : schedule.runs[0]?.how === "stopped" ? "stopped" : schedule.on && schedule.next ? "next" : "paused";
    return { schedule, stand, run };
  }).sort((a, b) => STANDS.indexOf(a.stand) - STANDS.indexOf(b.stand) || (a.schedule.next ?? Infinity) - (b.schedule.next ?? Infinity) || 0);
}

/** The same off the runs' chats alone, where the schedules can't be read: each schedule's chats, its most pressing first. */
export function rankRuns<T extends RunRow>(rows: T[]): { id: string; stand: ScheduleStand; run: T }[] {
  const by = new Map<string, T>();
  const order = (row: T) => STANDS.indexOf(runStand(row));
  for (const row of rows) {
    if (!row.schedule || row.archived) continue;
    const was = by.get(row.schedule);
    if (!was || order(row) < order(was) || (order(row) === order(was) && row.sent > was.sent)) by.set(row.schedule, row);
  }
  return [...by].map(([id, run]) => ({ id, stand: runStand(run), run })).sort((a, b) => order(a.run) - order(b.run) || b.run.sent - a.run.sent);
}
