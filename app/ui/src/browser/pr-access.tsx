import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { ask, useOnline } from "../daemon";
import { store } from "../onboarding/api";
import { openBrowserSettings } from "../settings/browser-parts";
import { HOME, useTabsProject } from "../shell/tab-store";
import { peek as peekStore } from "./peek";
import { Banner } from "./toolbar-parts";

/** PR/MR access failure observed on a guest page (main's browser/prAccess.ts). */
export type PrAccessIssue = {
  prUrl: string;
  host: string;
  reason: "denied" | "sign-in";
};

type HostAccount = { host: string | null; account: string | null };

export type PrImportReturn =
  | { kind: "peek"; owner: string; url: string; among: readonly string[]; account?: string | null }
  | { kind: "tab"; owner: string; id: string; url: string };

const issues = store<Record<string, PrAccessIssue>>({});
const importReturn = store<PrImportReturn | null>(null);
const accounts = new Map<string, HostAccount>();

export const usePrAccess = (id: string): PrAccessIssue | undefined => issues.use()[id];
export const prAccessOf = (id: string): PrAccessIssue | undefined => issues.get()[id];
export const setPrImportReturn = (target: PrImportReturn | null): void => importReturn.set(target);
export const usePrImportReturn = (): PrImportReturn | null => importReturn.use();

export function prAccessSeen(tab: string, issue: PrAccessIssue | null): void {
  const now = issues.get();
  if (!issue) {
    if (!(tab in now)) return;
    const { [tab]: _gone, ...rest } = now;
    issues.set(rest);
    return;
  }
  const prev = now[tab];
  if (prev && prev.prUrl === issue.prUrl && prev.host === issue.host && prev.reason === issue.reason) return;
  issues.set({ ...now, [tab]: issue });
}

export const forgetPrAccess = (tab: string): void => prAccessSeen(tab, null);

/** Resolves the host name and connected account for `prUrl` from Rust's local host configs. */
function useConnectedAccount(who: string, prUrl: string | undefined, preferred?: string | null): HostAccount | null {
  const online = useOnline();
  const picked = preferred?.trim() || "";
  const key = prUrl ? `${who}\0${prUrl}\0${picked}` : "";
  const [found, setFound] = useState<{ key: string; value: HostAccount } | null>(() => {
    const cached = key ? accounts.get(key) : undefined;
    return cached ? { key, value: cached } : null;
  });
  useEffect(() => {
    if (!key || !prUrl || !online) return;
    const cached = accounts.get(key);
    if (cached) return setFound({ key, value: cached });
    let live = true;
    const args = ["host", who, "account", prUrl, ...(picked ? ["--as", picked] : [])];
    ask({ op: "run", args }, (reply) => {
      if (!live || !reply.ok) return;
      const value: HostAccount = {
        host: typeof reply.host === "string" ? reply.host : null,
        account: typeof reply.account === "string" ? reply.account : null,
      };
      accounts.set(key, value);
      setFound({ key, value });
    });
    return () => {
      live = false;
    };
  }, [key, who, prUrl, picked, online]);
  return found && found.key === key ? found.value : null;
}

/**
 * Calm hint in Peek's or a Browser tab's own bar when a GitHub, GitLab or Bitbucket PR page
 * cannot be viewed: suggests signing in or importing sign-ins from the daily browser, naming
 * the connected host account where known.
 */
export function PrAccessBanner({
  id,
  owner,
  account: preferredAccount,
  peek,
  onBeforeImport,
}: {
  id: string;
  owner: string;
  account?: string | null;
  peek?: boolean;
  onBeforeImport?: () => void;
}) {
  const issue = usePrAccess(id);
  const homeProject = useTabsProject();
  const who = owner === HOME ? (peek ? "@" : (homeProject ?? "@")) : owner;
  const connected = useConnectedAccount(who, issue?.prUrl, preferredAccount);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    if (!issue && dismissed !== null) setDismissed(null);
  }, [issue, dismissed]);

  if (!issue || dismissed === issue.prUrl) return null;
  const host = connected?.host || issue.host;
  const account = connected?.account;
  const text =
    issue.reason === "sign-in" ? (
      <>
        Sign in to {host} in Brigadier’s browser to view this pull request
        {account ? <> (connected as <span className="font-medium">{account}</span>)</> : null}, or import sign-ins from your daily browser.
      </>
    ) : (
      <>
        Can’t view this pull request? You may be signed out of {host} in Brigadier’s browser, or signed in as another account
        {account ? <> than <span className="font-medium">{account}</span></> : null}.
      </>
    );

  const banner = (
    <Banner slot="browser-pr-access" text={text} onDismiss={() => setDismissed(issue.prUrl)}>
      <Button
        size="sm"
        variant="soft"
        onClick={() => {
          const now = peek ? peekStore.get() : null;
          setPrImportReturn(
            peek
              ? { kind: "peek", owner, url: issue.prUrl, among: now?.among ?? [issue.prUrl], account: preferredAccount ?? now?.account }
              : { kind: "tab", owner, id, url: issue.prUrl },
          );
          onBeforeImport?.();
          openBrowserSettings("import");
        }}
      >
        Import from browser
      </Button>
    </Banner>
  );
  return peek ? <div className="pointer-events-auto bg-popover">{banner}</div> : banner;
}
