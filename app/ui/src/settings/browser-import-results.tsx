import { counted, type ListedSource, latestSession, openProfile, type ProfileImportResult, restartApp } from "../browser/imports";
import { openPeek } from "../browser/peek";
import { usePrImportReturn } from "../browser/pr-access";
import { pickSiteProfile, reopenTabOnProfile } from "../browser/profiles";
import { ProfileDisc } from "../browser/profile-mark";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { DialogFooter } from "../components/dialog";
import { SettingsCard } from "../components/settings-card";
import { useDaemon } from "../daemon";
import { Check, X } from "../icons";
import { HOME, selectTab } from "../shell/tab-store";
import { FlowHeader } from "./browser-import-cards";
import { closeSettings } from "./shell";
import { Primary } from "./vault-modals";

type Mark = "yes" | "no" | "part";

function Tick({ mark }: { mark: Mark }) {
  if (mark === "no") return <X aria-hidden className="size-icon-sm shrink-0 text-destructive" />;
  return <Check aria-hidden className={cx("size-icon-sm shrink-0", mark === "part" ? "text-warning" : "text-success")} />;
}

/** How many profiles came across and how many didn't, for the heading [D746]. */
function resultSummary(results: readonly ProfileImportResult[]): string {
  const failed = results.filter((result) => result.outcome.type === "failed").length;
  const done = results.length - failed;
  const lines = [done === 0 ? "Nothing was imported." : `${counted(done, "profile", "profiles")} imported.`];
  if (failed > 0) lines.push(`${counted(failed, "profile", "profiles")} couldn't be.`);
  return lines.join(" ");
}

/** What happened to one profile, including per-kind counts [D747]. */
function statusOf({ outcome }: ProfileImportResult): { mark: Mark; line: string } {
  if (outcome.type === "failed") return { mark: "no", line: `Couldn't import: ${outcome.message}` };
  const parts: string[] = [];
  const unread = Boolean(outcome.unreadableCookies && !outcome.cookieCount);
  if (outcome.cookieCount) parts.push(counted(outcome.cookieCount, "cookie", "cookies"));
  if (outcome.passwordsCount) parts.push(counted(outcome.passwordsCount, "password", "passwords"));
  if (outcome.bookmarksCount) parts.push(counted(outcome.bookmarksCount, "bookmark", "bookmarks"));
  if (outcome.historyCount) parts.push(counted(outcome.historyCount, "history item", "history items"));
  if (unread) parts.push(outcome.walled ? "sign-ins skipped without keychain access" : "sign-ins couldn’t be decrypted");
  const joined = parts.join(" · ") || "Imported";
  const summary = joined[0]!.toUpperCase() + joined.slice(1);
  if (outcome.siteStorage === "nextStart") return { mark: "part", line: `${summary} · site storage finishes on restart` };
  return { mark: unread ? "part" : "yes", line: summary };
}

function ProfileResult({ result, onReopen }: { result: ProfileImportResult; onReopen?: () => void }) {
  const { profile, choice, replaced } = result;
  const { mark, line } = statusOf(result);
  return (
    <div data-slot="import-result" data-mark={mark} className="flex items-center gap-2.5 px-4 py-3 not-last:border-b not-last:border-divider">
      <ProfileDisc profile={profile} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-label">
          <span className="font-medium">{profile.name}</span>
          {choice.name.trim().toLowerCase() !== profile.name.trim().toLowerCase() && (
            <span className="text-quiet-foreground"> ← {choice.name}</span>
          )}
        </p>
        <p className={cx("flex items-center gap-1.5 text-xs", mark === "no" ? "text-destructive" : "text-quiet-foreground")}>
          <Tick mark={mark} />
          <span className="min-w-0">{line}</span>
        </p>
      </div>
      {onReopen ? (
        <Button size="xs" variant="soft" className="shrink-0" onClick={onReopen}>
          Reopen PR
        </Button>
      ) : (
        <Badge variant="secondary" className="shrink-0 font-normal">
          {replaced ? "Replaced" : "New"}
        </Badge>
      )}
    </div>
  );
}

/** Each profile and what happened to it, and a restart when site storage waits for one [D746 D747]. */
export function ProfileImportResults({ source, results, onDone }: { source: ListedSource; results: readonly ProfileImportResult[]; onDone: () => void }) {
  const session = latestSession(useDaemon().rows);
  const returnPr = usePrImportReturn();
  const done = results.filter((result) => result.outcome.type === "done");
  const first = done[0];
  const waiting = results.some(({ outcome }) => outcome.type === "done" && outcome.siteStorage === "nextStart");
  const skippedBound = results.reduce((sum, { outcome }) => sum + (outcome.type === "done" ? (outcome.skippedBound ?? 0) : 0), 0);
  const reopen = (profileId: string) => {
    const target = returnPr;
    if (!target) return;
    void pickSiteProfile(target.url, profileId);
    onDone();
    closeSettings();
    void (async () => {
      if (target.kind === "peek") {
        const { account, space, project, projectOf } = target;
        openPeek(target.url, target.owner, target.among, { account, space, project, projectOf, profile: profileId });
      } else {
        await reopenTabOnProfile(target.owner, target.id, profileId, target.url);
        selectTab(target.owner, target.id);
        window.location.hash = target.owner === HOME ? "" : `#thread/${encodeURIComponent(target.owner)}`;
      }
    })();
  };
  return (
    <>
      <FlowHeader source={source} title={`Imported from ${source.name}`} description={resultSummary(results)} />
      <SettingsCard split={false} data-slot="import-results" className="max-h-import-results overflow-y-auto">
        {results.map((result) => (
          <ProfileResult
            key={result.choice.id}
            result={result}
            onReopen={returnPr && done.length > 1 && result.outcome.type === "done" ? () => reopen(result.profile.id) : undefined}
          />
        ))}
      </SettingsCard>
      {skippedBound > 0 && (
        <p data-slot="import-bound-note" className="px-1 text-xs text-quiet-foreground">
          Protected Google sessions were kept separate so {source.name} stays signed in. Sign in once here or autofill from Brigadier Vault.
        </p>
      )}
      <DialogFooter>
        {first && returnPr ? (
          <Button variant="ghost" onClick={() => reopen(first.profile.id)}>
            {done.length > 1 ? `Reopen in ${first.profile.name}` : "Reopen pull request"}
          </Button>
        ) : first && session ? (
          <Button
            variant="ghost"
            onClick={() => {
              onDone();
              openProfile(session, first.profile.id);
            }}
          >
            Open {first.profile.name}
          </Button>
        ) : null}
        {waiting ? (
          <>
            <Button variant="ghost" onClick={onDone}>
              Later
            </Button>
            <Primary onClick={restartApp}>Restart Brigadier</Primary>
          </>
        ) : (
          <Primary onClick={onDone}>Done</Primary>
        )}
      </DialogFooter>
    </>
  );
}
