import { PreviewCard } from "@base-ui/react/preview-card";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";

import { wholeSha } from "../../../shared/live-folders";
import { pastedRef } from "../../../shared/prs";
import { cx } from "../components/cx";
import { menuSurface } from "../components/menu";
import { Skeleton } from "../components/skeleton";
import { spacingPx } from "../components/tooltip";
import { ask } from "../daemon";
import { StateIcon } from "../landing/pr-parts";
import { STATE_WORDS } from "../landing/pr-words";
import type { PullRequest } from "../landing/pull-requests";
import { prName, type PrRow } from "./route";
import { sawPr } from "./sections";

type HoverRow = PrRow & { sha?: string | null };
type Entry = { pr: PullRequest; seq: number; forSha: string | null };
type PendingFresh = { seq: number; forSha: string | null; promise: Promise<boolean> };

// Each PR's last unscoped read this run, keyed by normalized full ref: a second hover shows it at once.
const read = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const pendingKept = new Map<string, Promise<void>>();
const pendingFresh = new Map<string, PendingFresh>();
const FRESH_MS = 60_000;
let nextSeq = 0;

/** Full `host/path#n` ref with lowercased host and default HTTPS `:443` stripped, preserving repo path casing for `host @ view`. */
function canonicalPrRef(ref: string): string {
  const full = pastedRef(ref) ?? ref.trim();
  const slash = full.indexOf("/");
  if (slash <= 0) return full;
  const host = full.slice(0, slash).toLowerCase().replace(/^([^:]+):443$/, "$1");
  return `${host}${full.slice(slash)}`;
}

const normalizePrRef = (ref: string): string => canonicalPrRef(ref).toLowerCase();
const shaOf = (sha: string | null | undefined): string | null => wholeSha(sha)?.toLowerCase() ?? null;
const rowShaOf = (row?: HoverRow): string | null => shaOf(row?.sha) ?? shaOf(row?.head);

function matchesRow(entry: Entry, rowSha: string | null, updatedAt: number): boolean {
  // Merging, closing and reopening can change the row without changing its head.
  if ((entry.pr.checkedAtMs ?? 0) < updatedAt) return false;
  if (!rowSha) return true;
  const prSha = shaOf(entry.pr.head);
  if (!prSha || prSha === rowSha) return true;
  // A live fetch started while the row was still on `rowSha` returned a newer head from the host.
  return entry.seq > 0 && entry.forSha === rowSha;
}

function isFresh(entry: Entry | undefined, rowSha: string | null, updatedAt: number): boolean {
  return Boolean(entry && matchesRow(entry, rowSha, updatedAt) && Date.now() - (entry.pr.checkedAtMs ?? 0) <= FRESH_MS);
}

function subscribe(key: string, fn: () => void): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) listeners.delete(key);
  };
}

function notify(key: string): void {
  for (const fn of listeners.get(key) ?? []) fn();
}

function askRun(args: string[]): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    ask({ op: "run", args }, resolve);
  });
}

/** Skip publishing partial reads or open/draft reads without check items so failed check fetches can't clear list badges. */
function canPublish(pr: PullRequest): boolean {
  if (pr.problem) return false;
  return pr.state === "merged" || pr.state === "closed" || Boolean(pr.checks?.length);
}

function accept(key: string, reqRef: string, raw: PullRequest, seq: number, forSha: string | null): boolean {
  const pr: PullRequest = raw.ref ? raw : { ...raw, ref: reqRef };
  if (normalizePrRef(pr.ref!) !== key) return false;
  const was = read.get(key);
  const nextAt = pr.checkedAtMs ?? 0;
  const prevAt = was?.pr.checkedAtMs ?? 0;
  if (was) {
    if (seq === 0) {
      if (was.seq > 0 || nextAt <= prevAt) return false;
    } else {
      if (seq < was.seq) return false;
      if (pr.checkedAtMs != null && was.pr.checkedAtMs != null && nextAt < prevAt) return false;
    }
  }
  read.set(key, { pr, seq, forSha: seq > 0 ? forSha : null });
  if (pr.checkedAtMs != null && canPublish(pr) && (seq > 0 || Date.now() - pr.checkedAtMs <= FRESH_MS)) sawPr(pr);
  notify(key);
  return true;
}

function fetchKept(key: string, reqRef: string): Promise<void> {
  const existing = pendingKept.get(key);
  if (existing) return existing;
  const promise = askRun(["host", "@", "view", reqRef, "kept"])
    .then((reply) => {
      if (reply.ok && reply.pr && typeof reply.pr === "object") {
        accept(key, reqRef, reply.pr as PullRequest, 0, null);
      }
    })
    .finally(() => {
      if (pendingKept.get(key) === promise) pendingKept.delete(key);
    });
  pendingKept.set(key, promise);
  return promise;
}

function fetchFresh(key: string, reqRef: string, forSha: string | null): PendingFresh {
  const existing = pendingFresh.get(key);
  if (existing) return existing;
  const seq = ++nextSeq;
  const promise = askRun(["host", "@", "view", reqRef])
    .then((reply) => {
      if (!reply.ok || !reply.pr || typeof reply.pr !== "object") return false;
      return accept(key, reqRef, reply.pr as PullRequest, seq, forSha);
    })
    .finally(() => {
      if (pendingFresh.get(key)?.seq === seq) pendingFresh.delete(key);
    });
  const pending: PendingFresh = { seq, forSha, promise };
  pendingFresh.set(key, pending);
  return pending;
}

/**
 * The PR's kept read, else a fresh one; undefined until one lands, null when unavailable or skipped for an
 * account-scoped folder. Coalesces simultaneous requests by full normalized ref and revalidates stale reads on open.
 */
function usePr(refName: string, open: boolean, row?: HoverRow, account?: string | null): PullRequest | null | undefined {
  const scopedAccount = account?.trim() || null;
  const reqRef = scopedAccount ? "" : canonicalPrRef(refName);
  const key = reqRef ? reqRef.toLowerCase() : "";
  const rowSha = rowShaOf(row);
  const updatedAt = row?.updatedAtMs ?? 0;
  const [, bump] = useState(0);
  const [failed, setFailed] = useState<{ key: string; sha: string | null } | null>(null);

  const entry = key ? read.get(key) : undefined;
  const matched = entry && matchesRow(entry, rowSha, updatedAt) ? entry.pr : undefined;

  useEffect(() => {
    if (!open || !key) return;
    let active = true;
    const onUpdate = () => active && bump((n) => n + 1);
    const unsubscribe = subscribe(key, onUpdate);
    setFailed((prev) => (prev && prev.key === key && prev.sha === rowSha ? null : prev));
    const current = read.get(key);
    if (current && matchesRow(current, rowSha, updatedAt) && current.pr !== matched) onUpdate();

    void (async () => {
      if (!read.has(key) && !pendingFresh.has(key)) {
        await fetchKept(key, reqRef);
        if (!active) return;
      }
      if (isFresh(read.get(key), rowSha, updatedAt)) return;
      const first = fetchFresh(key, reqRef, rowSha);
      const ok = await first.promise;
      if (!active) return;
      const now = read.get(key);
      if (ok && now && matchesRow(now, rowSha, updatedAt)) return;
      // An already in-flight request may have captured a pre-push head; revalidate once for the row's new head.
      if (ok && rowSha && first.forSha !== rowSha) {
        const retry = fetchFresh(key, reqRef, rowSha);
        const retryOk = await retry.promise;
        if (!active) return;
        const after = read.get(key);
        if (retryOk && after && matchesRow(after, rowSha, updatedAt)) return;
      }
      const latest = read.get(key);
      if (!latest || !matchesRow(latest, rowSha, updatedAt)) {
        setFailed({ key, sha: rowSha });
      }
    })();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [open, key, reqRef, rowSha, updatedAt]);

  if (!key) return null;
  if (matched) return matched;
  return failed && failed.key === key && failed.sha === rowSha ? null : undefined;
}

/** A card shown on resting on `children`: over it, or (`beside`) beside the sidebar. Its links and buttons can be reached. */
export function HoverCard({ beside = false, open, onOpenChange, card, children }: { beside?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; card: ReactNode; children: ReactElement }) {
  return (
    <PreviewCard.Root open={open} onOpenChange={onOpenChange}>
      <PreviewCard.Trigger render={children} />
      <PreviewCard.Portal>
        <PreviewCard.Positioner side={beside ? "right" : "top"} align={beside ? "start" : "center"} sideOffset={beside ? () => spacingPx() * 3 : 6} className="z-popup">
          <PreviewCard.Popup className={cx(menuSurface, "flex w-72 flex-col gap-1.5 p-3")}>{card}</PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

function PrHoverBody({
  refName,
  open,
  row,
  account,
  more,
  close,
}: {
  refName: string;
  open: boolean;
  row?: HoverRow;
  account?: string | null;
  more?: (pr: PullRequest | null | undefined, close: () => void) => ReactNode;
  close: () => void;
}) {
  const pr = usePr(refName, open, row, account);
  const known = pr ?? row;
  const state = pr ? pr.state : row?.state === "open" && row.draft ? "draft" : row?.state;
  return (
    <>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {state && <StateIcon state={state} />}
        <span className="min-w-0 flex-1 truncate">{prName(canonicalPrRef(refName))}</span>
        {state && <span>{STATE_WORDS[state]}</span>}
      </span>
      {known ? (
        <>
          <span className="line-clamp-3 text-sm text-foreground">{known.title}</span>
          {known.additions != null && (
            <span className="flex gap-2 text-xs text-muted-foreground tabular-nums">
              <span className="text-success">+{known.additions}</span>
              <span className="text-destructive">−{known.deletions}</span>
              {pr && pr.files != null && (
                <span>
                  {pr.files} file{pr.files === 1 ? "" : "s"}
                </span>
              )}
            </span>
          )}
        </>
      ) : pr === undefined ? (
        <Skeleton className="h-4 w-full" />
      ) : (
        <span className="text-sm text-muted-foreground">Unable to load this pull request</span>
      )}
      {more?.(pr, close)}
    </>
  );
}

/**
 * A PR link's hover card [D163]: repository · #n, its state, its title on up to three lines, then +/− and how
 * many files. A list that has its `row` shows that till the read lands, and puts `more` under it.
 */
export function PrHoverCard({
  refName,
  row,
  account,
  more,
  off = false,
  children,
}: {
  refName: string;
  row?: HoverRow;
  account?: string | null;
  more?: (pr: PullRequest | null | undefined, close: () => void) => ReactNode;
  /** Not shown: a menu is open over what it's on. */
  off?: boolean;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <HoverCard
      beside={Boolean(more)}
      open={open && !off}
      onOpenChange={setOpen}
      card={<PrHoverBody refName={refName} open={open} row={row} account={account} more={more} close={() => setOpen(false)} />}
    >
      {children}
    </HoverCard>
  );
}
