import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { ask, useOnline } from "../daemon";
import { store } from "../onboarding/api";
import { openBrowserSettings } from "../settings/browser-parts";
import { HOME, pageOf, useTabs, useTabsProject } from "../shell/tab-store";
import { type PeekPlace, peek as peekStore } from "./peek";
import { ProfileDisc } from "./profile-mark";
import { known, pickSiteProfile, reopenTabOnProfile, useProfiles, useSessionProfile } from "./profiles";
import { Banner } from "./toolbar-parts";

/** PR/MR access failure observed on a guest page (main's browser/prAccess.ts). */
export type PrAccessIssue = {
  prUrl: string;
  host: string;
  reason: "denied" | "sign-in";
};

type HostAccount = { host: string | null; account: string | null };

export type PrImportReturn =
  | ({ kind: "peek"; owner: string; url: string; among: readonly string[] } & Omit<PeekPlace, "profile">)
  | { kind: "tab"; owner: string; id: string; url: string };

const issues = store<Record<string, PrAccessIssue>>({});
const importReturn = store<PrImportReturn | null>(null);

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
  const [found, setFound] = useState<{ key: string; value: HostAccount } | null>(null);
  useEffect(() => {
    setFound(null);
    if (!key || !prUrl || !online) return;
    let live = true;
    const args = ["host", who, "account", prUrl, ...(picked ? ["--as", picked] : [])];
    ask({ op: "run", args }, (reply) => {
      if (!live || !reply.ok) return;
      const value: HostAccount = {
        host: typeof reply.host === "string" ? reply.host : null,
        account: typeof reply.account === "string" ? reply.account : null,
      };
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
 * cannot be viewed: suggests signing in, switching to another profile where there is one, or importing
 * sign-ins from the daily browser, naming the connected host account where known. A Browser tab's own
 * profile and its switch are found here; Peek gives its own.
 */
export function PrAccessBanner({
  id,
  owner,
  account: preferredAccount,
  peek,
  currentProfile,
  onSwitchProfile,
  onBeforeImport,
}: {
  id: string;
  owner: string;
  account?: string | null;
  peek?: boolean;
  currentProfile?: string;
  onSwitchProfile?: (profileId: string) => void;
  onBeforeImport?: () => void;
}) {
  const issue = usePrAccess(id);
  const homeProject = useTabsProject();
  const who = pageOf(owner) ? "@" : owner === HOME ? (peek ? "@" : (homeProject ?? "@")) : owner;
  const connected = useConnectedAccount(who, issue?.prUrl, preferredAccount);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const profiles = useProfiles();
  const tab = useTabs(owner).tabs.find((each) => each.id === id);
  const session = useSessionProfile(owner);
  const current = currentProfile ?? known(tab?.profile) ?? session;

  useEffect(() => {
    if (!issue && dismissed !== null) setDismissed(null);
  }, [issue, dismissed]);

  if (!issue || dismissed === issue.prUrl) return null;
  const host = connected?.host || issue.host;
  const account = connected?.account;
  const otherProfiles = profiles.filter((each) => each.id !== current);
  const switches = otherProfiles.length > 0;
  const inProfile = switches && <> in <span className="font-medium">{profiles.find((each) => each.id === current)?.name}</span></>;
  const switchTo =
    onSwitchProfile ??
    ((profile: string) => {
      void pickSiteProfile(issue.prUrl, profile);
      void reopenTabOnProfile(owner, id, profile, issue.prUrl);
    });
  const text =
    issue.reason === "sign-in" ? (
      <>
        Sign in to {host} in Brigadier’s browser to view this pull request
        {inProfile}
        {account ? <> (connected as <span className="font-medium">{account}</span>)</> : null}, {switches && "switch to a profile that is signed in, "}or import sign-ins from your daily browser.
      </>
    ) : (
      <>
        Can’t view this pull request{inProfile}? You may be signed out of {host}{switches ? "" : " in Brigadier’s browser"}, or signed in as another account
        {account ? <> than <span className="font-medium">{account}</span></> : null}.
      </>
    );

  const banner = (
    <Banner slot="browser-pr-access" text={text} onDismiss={() => setDismissed(issue.prUrl)}>
      {otherProfiles.length === 1 ? (
        <Button size="sm" variant="soft" onClick={() => switchTo(otherProfiles[0]!.id)}>
          Switch to {otherProfiles[0]!.name}
        </Button>
      ) : otherProfiles.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="soft" />}>Switch profile</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-browser-profiles">
            {otherProfiles.map((each) => (
              <DropdownMenuItem key={each.id} className="h-browser-menu-item" onClick={() => switchTo(each.id)}>
                <ProfileDisc profile={each} />
                <span className="min-w-0 flex-1 truncate">{each.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button
        size="sm"
        variant={switches ? "ghost" : "soft"}
        onClick={() => {
          const now = peek ? peekStore.get() : null;
          setPrImportReturn(
            peek
              ? { kind: "peek", owner, url: issue.prUrl, among: now?.among ?? [issue.prUrl], account: preferredAccount ?? now?.account, space: now?.space, project: now?.project, projectOf: now?.projectOf }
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
