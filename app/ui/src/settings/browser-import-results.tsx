import { counted, type ImportedKind, type ImportKind, type ListedSource, latestSession, openProfile, type ProfileImportResult, restartApp, retryable } from "../browser/imports";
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
import { closePanel, isOpen } from "../settings-panel/store";
import { hashOf, selectTab } from "../shell/tab-store";
import { FlowHeader } from "./browser-import-cards";
import { KINDS } from "./browser-import-kinds";
import { Primary } from "./vault-modals";

const KIND_ORDER = Object.keys(KINDS) as ImportKind[];

/** Left behind with nothing lost, so the kind still reads as whole. */
const HARMLESS = new Set(["expired", "partitioned", "duplicate", "hidden", "deleted", "never_saved", "no_password", "browser_account", "private", "asks", "temporary", "embedded", "empty", "inactive"]);
const harmless = (kind: ImportKind, why: string) => HARMLESS.has(why) || (why === "not_web" && kind !== "passwords");
/** A whole kind's failure that trying again can't change. */
const FINAL = new Set(["no_keychain_key", "key_off_limits", "locked_to_browser", "no_keyring", "sign_ins_kept", "needs_primary_password", "unsupported", "walled"]);

/** What to do about what only its own browser can open: it writes passwords to a file, which the Vault reads. */
const lockedTodo = (kind: ImportKind, browser: string): string =>
  kind === "passwords" ? `Export them from ${browser} to a file, then import that in Settings › Brigadier Vault.` : KINDS[kind].todo(browser);

/** How many of a kind stayed behind, why, and what to do about it. */
function leftLine(kind: ImportKind, why: string | null, count: number, browser: string): string {
  const { one, many, todo } = KINDS[kind];
  const some = counted(count, one, many);
  switch (why) {
    case "expired":
      return `${some} had already expired. Nothing to do.`;
    case "partitioned":
      return `${some} for content inside other sites' pages stayed behind. Sites make new ones, so there's nothing to do.`;
    case "duplicate":
      return `${some} repeated another. Nothing to do.`;
    case "unreadable":
      return `${some} couldn't be opened. ${todo(browser)}`;
    case "locked_to_browser":
      return `${some} can only be opened by ${browser}. ${lockedTodo(kind, browser)}`;
    case "refused":
    case "too_big":
      return `${some} didn't fit Brigadier's browser. ${todo(browser)}`;
    case "invalid":
    case "malformed":
    case "damaged":
      return `${some} had damaged or missing parts. ${todo(browser)}`;
    case "not_web":
      return kind === "passwords"
        ? `${some} saved for an app, not a website, stayed in ${browser}. ${todo(browser)}`
        : `${some} pointed to something inside ${browser} or on this computer, not a website. Nothing to do.`;
    case "hidden":
      return `${some} only passed by on the way to another page. Nothing to do.`;
    case "deleted":
      return `${some} sat in ${browser}'s trash. Nothing to do.`;
    case "inactive":
      return `${some} ${browser} found by itself, or you had turned off, stayed behind. Nothing to do.`;
    case "policy":
      return `${some} set by your organization stayed in ${browser}.`;
    case "extension":
      return `${some} added by an extension stayed in ${browser}.`;
    case "posts":
      return `${some} searched in a way Brigadier's address bar can't.`;
    case "no_address":
      return `${some} built into ${browser} came without a web address. Pick another in Settings › Browser if you need to.`;
    case "asks":
      return `${some} only said to ask each time, which Brigadier does too. Nothing to do.`;
    case "temporary":
      return `${some} held only for a while. The site asks again here.`;
    case "embedded":
      return `${some} held only inside another site's pages. The site asks again here.`;
    case "wildcard":
      return `${some} covered many sites at once. Each site asks here.`;
    case "not_secure":
      return `${some} allowed a site without a secure connection, which Brigadier doesn't. Nothing to do.`;
    case "approximate":
      return `${some} shared only a rough location, which Brigadier can't. The site asks again here.`;
    case "private":
      return `${some} open in a private window stayed there. Nothing to do.`;
    case "never_saved":
      return `${counted(count, "site", "sites")} you told ${browser} never to save a password for. Nothing to do.`;
    case "no_password":
      return `${counted(count, "entry", "entries")} had no password in it. Nothing to do.`;
    case "empty":
      return `${some} had nothing in it but a country. Nothing to do.`;
    case "server_only":
      return `${some} kept in full only with your online account, not on this computer. Add it in Settings › Brigadier Vault.`;
    case "no_site":
      return `${some} had no website with it. ${todo(browser)}`;
    case "kept_yours":
      return `${some} differed from what's already here, and yours here stayed. If one doesn't work, use the one in ${browser}.`;
    case "container":
      return `${some} belonged to a container in ${browser}, which Brigadier doesn't have. ${todo(browser)}`;
    case "browser_account":
      return `${some} for your ${browser} account stayed there, because nothing else can use it. Nothing to do.`;
    case "note_unreadable":
      return `${counted(count, "note", "notes")} kept with a password couldn't be opened. The password itself came over.`;
    case "in_use":
      return `${some} couldn't be read while ${browser} was using it. Quit ${browser} and import again to bring it.`;
    case "no_access":
      return `${some} couldn't be read, because this computer keeps it from Brigadier. ${todo(browser)}`;
    case "newer_format":
      return `${some} came from a newer ${browser} than Brigadier's browser can read. ${todo(browser)}`;
    case "too_old":
    case "over_limit":
      return `${some} went past what Brigadier keeps. ${todo(browser)}`;
    case "unsupported":
      return `${some} can't be used outside ${browser}. ${todo(browser)}`;
    default:
      return `${some} couldn't be brought over. ${todo(browser)}`;
  }
}

/** Why a kind, or the `rest` of one that partly came over, couldn't be read, and what to do about it. */
function errorLine(kind: ImportKind, error: string, browser: string, rest: boolean): string {
  const { todo } = KINDS[kind];
  switch (error) {
    case "needs_keychain_access":
      return "Your Mac didn't let Brigadier open these. Try again and choose Allow.";
    case "no_keychain_key":
    case "key_off_limits":
    case "locked_to_browser":
    case "no_keyring":
      return `${browser} locks these with a key Brigadier can't get. ${lockedTodo(kind, browser)}`;
    case "walled":
      return "This test copy of Brigadier never asks for the key to these. Import them in the real app.";
    case "keyring_locked":
      return `The key ${browser} locks these with is in your computer's keyring. Unlock the keyring, then try again.`;
    case "sign_ins_kept":
      return `This profile kept its own, because ${browser}'s sign-ins couldn't be read.`;
    case "needs_full_disk_access":
      return "Your Mac keeps these from other apps. Try again to turn on Full Disk Access.";
    case "needs_primary_password":
      return `${browser} locks these with its primary password. ${lockedTodo("passwords", browser)}`;
    case "browser_running":
      return `${browser} was still using these. Quit it, then try again.`;
    case "unsupported":
      return `Brigadier can't read these from ${browser}. ${todo(browser)}`;
    default:
      return `${rest ? "Some more" : "These"} couldn't be read. Try again. ${todo(browser)}`;
  }
}

type Mark = "yes" | "no" | "part" | "none";

function Tick({ mark }: { mark: Mark }) {
  if (mark === "none") return <span aria-hidden className="size-icon-sm shrink-0" />;
  if (mark === "no") return <X aria-hidden className="size-icon-sm shrink-0 text-destructive" />;
  return <Check aria-hidden className={cx("size-icon-sm shrink-0", mark === "part" ? "text-warning" : "text-success")} />;
}

const number = new Intl.NumberFormat();

/** One kind: what came over, and a line for each reason some of it didn't. */
function kindView({ kind, found, added, already, left, error }: ImportedKind, browser: string, restart: boolean): { mark: Mark; summary: string; lines: string[] } {
  const reasons = left.filter(({ count }) => count > 0);
  // Whatever the counts don't explain is told too, never dropped.
  const unexplained = error ? 0 : found - added - already - reasons.reduce((sum, { count }) => sum + count, 0);
  const lines = [
    ...(restart ? ["Finishes when you restart Brigadier."] : []),
    // A counted reason says the same with its number.
    ...(error && !reasons.some(({ why }) => why === error) ? [errorLine(kind, error, browser, added + already > 0)] : []),
    ...reasons.map(({ why, count }) => leftLine(kind, why, count, browser)),
    ...(unexplained > 0 ? [leftLine(kind, null, unexplained, browser)] : []),
  ];
  const here = added + already;
  const summary =
    here > 0
      ? [...(added > 0 ? [`${number.format(added)} ${restart ? "ready" : "added"}`] : []), ...(already > 0 ? [`${number.format(already)} already here`] : [])].join(" · ")
      : error || found > 0
        ? "None came over"
        : "None to bring";
  if (here === 0) return { mark: error || reasons.some(({ why }) => !harmless(kind, why)) || unexplained > 0 ? "no" : "none", summary, lines };
  const whole = !error && !restart && unexplained <= 0 && reasons.every(({ why }) => harmless(kind, why));
  return { mark: whole ? "yes" : "part", summary, lines };
}

function ProfileResult({ result, browser, onReopen }: { result: ProfileImportResult; browser: string; onReopen?: () => void }) {
  const { profile, choice, replaced, outcome } = result;
  const name = profile.name || choice.name;
  return (
    <div data-slot="import-result" className="flex flex-col gap-3 px-4 py-3 not-last:border-b not-last:border-divider">
      <div className="flex items-center gap-2.5">
        <ProfileDisc profile={profile} />
        <p className="min-w-0 flex-1 truncate text-label">
          <span className="font-medium">{name}</span>
          {choice.name.trim().toLowerCase() !== name.trim().toLowerCase() && <span className="text-quiet-foreground"> ← {choice.name}</span>}
        </p>
        {onReopen ? (
          <Button size="xs" variant="soft" className="shrink-0" onClick={onReopen}>
            Reopen PR
          </Button>
        ) : (
          outcome.type === "done" && (
            <Badge variant="secondary" className="shrink-0 font-normal">
              {replaced ? "Replaced" : "New"}
            </Badge>
          )
        )}
      </div>
      {outcome.type === "failed" ? (
        <p className="flex items-start gap-2.5 text-xs text-destructive">
          <Tick mark="no" />
          <span className="min-w-0">Couldn't import: {outcome.message}</span>
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {KIND_ORDER.flatMap((kind) => outcome.kinds.filter((each) => each.kind === kind)).map((each) => {
            const { mark, summary, lines } = kindView(each, browser, each.kind === "siteData" && outcome.siteStorage === "nextStart");
            return (
              <li key={each.kind} data-slot="import-kind" data-kind={each.kind} data-mark={mark} className="flex items-start gap-2.5">
                <Tick mark={mark} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="flex justify-between gap-4 text-label leading-4">
                    <span>{KINDS[each.kind].label}</span>
                    <span className="shrink-0 text-quiet-foreground">{summary}</span>
                  </p>
                  {lines.map((line) => (
                    <p key={line} className="text-xs text-quiet-foreground">
                      {line}
                    </p>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const canRetry = ({ outcome }: ProfileImportResult): boolean =>
  outcome.type === "failed" ? retryable(outcome.reason) : outcome.kinds.some(({ error }) => error !== null && !FINAL.has(error));

/** Each profile, every kind of data it brought and what stayed behind, and a restart when site data waits for one [D746 D747]. */
export function ProfileImportResults({
  source,
  results,
  stopped,
  checking,
  onRetry,
  onDone,
}: {
  source: ListedSource;
  results: readonly ProfileImportResult[];
  /** Profiles a cancel left out. */
  stopped: readonly string[];
  checking: boolean;
  onRetry: () => void;
  onDone: () => void;
}) {
  const session = latestSession(useDaemon().rows);
  const returnPr = usePrImportReturn();
  const done = results.filter((result) => result.outcome.type === "done");
  const first = done[0];
  const waiting = done.some(({ outcome }) => outcome.type === "done" && outcome.siteStorage === "nextStart");
  const retry = results.some(canRetry);
  const failed = results.length - done.length;
  const summary = [
    done.length > 0 ? `${counted(done.length, "profile", "profiles")} imported.` : "",
    failed > 0 ? `${counted(failed, "profile", "profiles")} couldn't be.` : "",
    stopped.length > 0 ? `You cancelled before ${new Intl.ListFormat("en", { type: "conjunction" }).format(stopped)} came over.` : "",
    waiting ? "Restart Brigadier to finish the site data." : "",
  ];
  const reopen = (profileId: string) => {
    const target = returnPr;
    if (!target) return;
    void pickSiteProfile(target.url, profileId);
    onDone();
    void (async () => {
      if (target.kind === "peek") {
        const { account, space, project, projectOf } = target;
        // Over what it was open over, not Settings.
        if (isOpen()) closePanel();
        openPeek(target.url, target.owner, target.among, { account, space, project, projectOf, profile: profileId });
      } else {
        await reopenTabOnProfile(target.owner, target.id, profileId, target.url);
        selectTab(target.owner, target.id);
        window.location.hash = hashOf(target.owner);
      }
    })();
  };
  return (
    <>
      <FlowHeader source={source} title={first ? `Imported from ${source.name}` : `Nothing came over from ${source.name}`} description={summary.filter(Boolean).join(" ")} />
      <SettingsCard split={false} data-slot="import-results" className="max-h-import-results overflow-y-auto">
        {results.map((result) => (
          <ProfileResult
            key={result.choice.id}
            result={result}
            browser={source.name}
            onReopen={returnPr && done.length > 1 && result.outcome.type === "done" ? () => reopen(result.profile.id) : undefined}
          />
        ))}
      </SettingsCard>
      <DialogFooter>
        {retry && first && (
          <Button variant="ghost" className="me-auto" disabled={checking} onClick={onRetry}>
            {checking ? "Checking…" : "Try again"}
          </Button>
        )}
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
        ) : retry && !first ? (
          <>
            <Button variant="ghost" onClick={onDone}>
              Close
            </Button>
            <Primary disabled={checking} onClick={onRetry}>
              {checking ? "Checking…" : "Try again"}
            </Primary>
          </>
        ) : (
          <Primary onClick={onDone}>Done</Primary>
        )}
      </DialogFooter>
    </>
  );
}
