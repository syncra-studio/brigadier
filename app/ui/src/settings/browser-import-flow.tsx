// Shared stacked import dialog used by both Onboarding and Settings › Browser:
// Confirm data kinds (+ optional profile customization) → what the Mac's password prompt will ask (Keychain guide)
// or Safari Export ZIP guide → Live cancelable progress → Per-profile & per-kind results.
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  type ImportChoice,
  type ImportFailure,
  type ImportKind,
  type ImportProgress,
  importProfile,
  importSafariZip,
  type ListedSource,
  openFullDiskAccess,
  opensDialog,
  pickSafariZip,
  type ProfileImportResult,
  reasonText,
  restartApp,
  retryable,
} from "../browser/imports";
import { nextHue, useProfiles } from "../browser/profiles";
import { Button } from "../components/button";
import { CheckboxRow } from "../components/checkbox-row";
import { Dialog, DialogContent, DialogFooter } from "../components/dialog";
import { SettingsCard } from "../components/settings-card";
import { showToast } from "../components/toast";
import { UsageBar } from "../components/usage-bar";
import { Download, Globe, Key, Link } from "../icons";
import { History } from "../icons/note";
import { errorText } from "../onboarding/api";
import { FlowHeader } from "./browser-import-cards";
import { KeychainPermissionGuide, SafariExportGuide } from "./browser-import-guide";
import { ProfileImportPick } from "./browser-import-pick";
import { KINDS, ProfileImportResults } from "./browser-import-results";
import { enterPressesPrimary, loadVault, Primary } from "./vault-modals";

const MAC = window.brigadier?.platform === "darwin";
const WIN = window.brigadier?.platform === "win32";

type ImportFlowStep =
  | { step: "confirm"; source: ListedSource }
  | { step: "choose"; source: ListedSource }
  | { step: "grant"; source: ListedSource; choices: ImportChoice[] }
  | { step: "safariZip"; source: ListedSource }
  | { step: "importing"; source: ListedSource; progress: ImportProgress; jobs: ImportJob[]; results: ProfileImportResult[] }
  | { step: "results"; source: ListedSource; results: ProfileImportResult[]; stopped: string[]; checking: boolean }
  | { step: "fullDiskAccess"; source: ListedSource; checked: boolean; checking: boolean }
  | { step: "blocked"; source: ListedSource; reason: ImportFailure; message: string | null; checking: boolean };

/** One profile's import, or a Safari export file's. */
type ImportJob = { choice: ImportChoice; start: (onProgress: (progress: ImportProgress) => void, signal: AbortSignal) => Promise<ProfileImportResult> };

/** The kinds the user picks from; site data comes with the sign-ins. */
type Pick = Exclude<ImportKind, "siteData">;
const PICKS: { kind: Pick; icon: ReactNode }[] = [
  { kind: "cookies", icon: <Globe className="size-4" /> },
  { kind: "passwords", icon: <Key className="size-4" /> },
  { kind: "bookmarks", icon: <Link className="size-4" /> },
  { kind: "history", icon: <History className="size-4" /> },
];
const ALL: Record<Pick, boolean> = { cookies: true, passwords: true, bookmarks: true, history: true };

/** Its sign-ins and passwords are locked with a key Brigadier can't have. */
const keyless = (source: ListedSource) => source.family === "chromium" && (!source.signIns || source.state === "noKeychainKey");

/** The kinds `source` can bring: Safari's export file has no sign-ins, and Safari itself keeps its passwords to that file. */
function offered(source: ListedSource, zip: boolean): Pick[] {
  if (zip) return ["passwords", "bookmarks", "history"];
  const some = (has: (profile: ListedSource["profiles"][number]) => boolean) => source.profiles.some(has);
  const kinds: Record<Pick, boolean> = {
    cookies: !keyless(source) && source.signIns && some((each) => each.hasCookies !== false && each.cookies !== 0),
    passwords: !keyless(source) && !source.supportsZip && some((each) => each.hasPasswords === true),
    bookmarks: some((each) => each.hasBookmarks === true),
    history: some((each) => each.hasHistory === true),
  };
  return PICKS.map(({ kind }) => kind).filter((kind) => kinds[kind]);
}

const number = new Intl.NumberFormat();

/** What's coming over right now, by kind, and from which profile when there are several. */
function progressLine({ type, done, total, profileName, index = 0, count = 1 }: ImportProgress, browser: string): string {
  const from = count > 1 && profileName ? `${profileName} (${index + 1} of ${count}) · ` : "";
  if (type === "reading") return `${from}Reading what ${browser} has…`;
  const label = KINDS[type].label;
  return `${from}${label}…${total ? ` ${number.format(done ?? 0)} of ${number.format(total)}` : ""}`;
}

/** Safari itself was picked and macOS hasn't let Brigadier in yet, so what it holds isn't known. */
const needsAccess = (source: ListedSource, zip: boolean) => !zip && source.state === "needsFullDiskAccess";

/** The order importProfile brings the kinds in. */
const STEPS: ImportProgress["type"][] = ["reading", "siteData", "history", "bookmarks", "passwords", "cookies"];

/** How far along the bar is, over every profile. */
function importShare({ type, done = 0, total = 0, index = 0, count = 1 }: ImportProgress): number {
  const within = (STEPS.indexOf(type) + (total > 0 ? done / total : 0.5)) / STEPS.length;
  return ((index + within) / count) * 100;
}

/** The import still running or tidying up after a cancel; the next one waits for it. */
let settling: Promise<unknown> = Promise.resolve();

/** One kind of data in the confirm list: its icon and checkbox. */
function DataRow({ icon, label, checked, onCheckedChange }: { icon: ReactNode; label: string; checked: boolean; onCheckedChange: (next: boolean) => void }) {
  return (
    <div className="flex items-center gap-3.5 px-4 py-3">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle text-muted-foreground">
        {icon}
      </span>
      <CheckboxRow label={label} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

/**
 * The complete browser import dialog, starting from `source` (`open` when non-null).
 * Calls `onComplete` after a successful import and `onRefresh` to reload browser list state.
 */
export function BrowserImportFlowDialog({
  source,
  initialStep = "confirm",
  onClose,
  onRefresh,
  onComplete,
}: {
  source: ListedSource | null;
  initialStep?: "confirm" | "fullDiskAccess" | "blocked";
  onClose: () => void;
  onRefresh: () => Promise<ListedSource[] | null>;
  onComplete?: (results: ProfileImportResult[]) => void;
}) {
  const [flow, setFlow] = useState<ImportFlowStep | null>(null);
  const [ticked, setTicked] = useState(ALL);
  const [safariMode, setSafariMode] = useState<"zip" | "direct">("zip");
  const abortRef = useRef<AbortController | null>(null);
  const profiles = useProfiles();

  useEffect(() => {
    if (!source) {
      setFlow(null);
      return;
    }
    setTicked(ALL);
    // Once macOS lets Brigadier read Safari, nothing has to be exported first.
    setSafariMode(source.state === "ready" && source.profiles.length > 0 ? "direct" : "zip");
    if (initialStep === "fullDiskAccess") {
      setFlow({ step: "fullDiskAccess", source, checked: false, checking: false });
    } else if (initialStep === "blocked") {
      const empty = source.state === "ready" && source.profiles.length === 0;
      const reason = source.state === "running" || source.state === "noKeychainKey" ? source.state : "readFailed";
      setFlow({ step: "blocked", source, reason, message: empty ? `There's nothing in ${source.name} to bring over yet.` : null, checking: false });
    } else {
      setFlow({ step: "confirm", source });
    }
  }, [source, initialStep]);

  const defaultChoices = (src: ListedSource): ImportChoice[] =>
    src.profiles.map((each) => {
      const existing = profiles.find((p) => p.id === src.imports[each.id]?.into);
      return { id: each.id, name: each.name, into: existing?.id ?? "new" };
    });

  const zip = Boolean(flow?.source.supportsZip) && safariMode === "zip";
  const kinds = flow ? offered(flow.source, zip) : [];
  const picked = (kind: Pick) => ticked[kind] && kinds.includes(kind);
  const include = {
    includeCookies: picked("cookies"),
    includePasswords: picked("passwords"),
    includeBookmarks: picked("bookmarks"),
    includeHistory: picked("history"),
  };
  /** macOS asks for the user's password before it hands over the browser's key. */
  const asksForPassword = (src: ListedSource) => MAC && src.family === "chromium" && Boolean(src.keychainService) && (picked("cookies") || picked("passwords"));

  const runBatch = async (src: ListedSource, jobs: ImportJob[]) => {
    const controller = new AbortController();
    const { signal } = controller;
    abortRef.current = controller;
    const startedAt = Date.now();
    const results: ProfileImportResult[] = [];
    setFlow({ step: "importing", source: src, progress: { type: "reading", profileName: jobs[0]?.choice.name, index: 0, count: jobs.length }, jobs, results });
    const before = settling;
    let settled = () => {};
    settling = new Promise<void>((resolve) => (settled = resolve));
    try {
      await before;
      for (const { choice, start } of jobs) {
        if (signal.aborted) return;
        const result = await start((progress) => !signal.aborted && setFlow((cur) => (cur?.step === "importing" ? { ...cur, progress } : cur)), signal).catch(
          (cause: unknown): ProfileImportResult => ({
            choice,
            profile: profiles.find((each) => each.id === choice.into) ?? { id: "", name: choice.name, hue: nextHue(profiles) },
            replaced: choice.into !== "new",
            outcome: { type: "failed", reason: "readFailed", message: errorText(cause) || reasonText("readFailed", src.name) },
          }),
        );
        if (signal.aborted) return;
        const { outcome } = result;
        // It stops the whole browser: said on its own step, unless a profile already came over and has to be told of.
        if (outcome.type === "failed" && opensDialog(outcome.reason) && results.length === 0) {
          if (outcome.reason === "needsFullDiskAccess") setFlow({ step: "fullDiskAccess", source: src, checked: false, checking: false });
          else setFlow({ step: "blocked", source: src, reason: outcome.reason, message: outcome.message, checking: false });
          return;
        }
        results.push(result);
      }
      // Keep the progress state visible briefly so fast imports feel intentional, never a flicker.
      const elapsed = Date.now() - startedAt;
      if (elapsed < 700) await new Promise((resolve) => setTimeout(resolve, 700 - elapsed));
      if (signal.aborted) return;
      setFlow({ step: "results", source: src, results, stopped: [], checking: false });
      if (results.some((each) => each.outcome.type === "done")) onComplete?.(results);
    } finally {
      settled();
      if (abortRef.current === controller) abortRef.current = null;
      void onRefresh();
      // Passwords that came over show in the vault and Autofill at once.
      void loadVault();
    }
  };

  /** Lets go at once; what was under way tidies up behind it. Profiles already over are still told of. */
  const cancel = ({ source: src, jobs, results }: Extract<ImportFlowStep, { step: "importing" }>) => {
    abortRef.current?.abort();
    if (!results.some((each) => each.outcome.type === "done")) {
      showToast("Import cancelled");
      return onClose();
    }
    setFlow({ step: "results", source: src, results: [...results], stopped: jobs.slice(results.length).map((job) => job.choice.name), checking: false });
    onComplete?.(results);
  };

  const importProfiles = (src: ListedSource, choices: ImportChoice[]) =>
    void runBatch(
      src,
      choices.map((choice, index) => ({
        choice,
        start: (onProgress, signal) => importProfile(src, choice, onProgress, { ...include, signal }, { index, count: choices.length }),
      })),
    );

  const beginWithChoices = (src: ListedSource, choices: ImportChoice[]) => {
    if (asksForPassword(src)) setFlow({ step: "grant", source: src, choices });
    else importProfiles(src, choices);
  };

  const uploadSafariZip = async (src: ListedSource) => {
    const zipPath = await pickSafariZip();
    if (!zipPath) return;
    const into = src.imports["safari/zip"]?.into;
    void runBatch(src, [
      {
        choice: { id: "safari/zip", name: "Safari Export", into: into ?? "new" },
        start: (onProgress, signal) => importSafariZip(zipPath, { ...include, existingProfileId: into, onProgress, signal }),
      },
    ]);
  };

  const recheck = (current: Extract<ImportFlowStep, { checking: boolean }>) => {
    setFlow({ ...current, checking: true });
    void onRefresh().then((sources) => {
      const fresh = sources?.find((s) => s.key === current.source.key);
      const blocked = (reason: ImportFailure) => setFlow({ step: "blocked", source: fresh ?? current.source, reason, message: null, checking: false });
      if (!fresh) return blocked("gone");
      switch (fresh.state) {
        case "running":
          return blocked("running");
        case "needsFullDiskAccess":
          return setFlow({ step: "fullDiskAccess", source: fresh, checked: current.step === "fullDiskAccess", checking: false });
        case "noKeychainKey":
          // Its history and bookmarks need no key.
          return fresh.profiles.length > 0 ? setFlow({ step: "confirm", source: fresh }) : blocked("noKeychainKey");
        case "unavailable":
          return blocked("readFailed");
        default:
          // Turned on for reading Safari itself, so don't ask for its export file next.
          if (current.step === "fullDiskAccess" && fresh.supportsZip) setSafariMode("direct");
          return setFlow({ step: "confirm", source: fresh });
      }
    });
  };

  const importing = flow?.step === "importing";
  const share = flow?.step === "importing" ? importShare(flow.progress) : 0;

  const askAccess = (src: ListedSource) => setFlow({ step: "fullDiskAccess", source: src, checked: false, checking: false });
  const fromFile = (src: ListedSource) => {
    setSafariMode("zip");
    setFlow({ step: "safariZip", source: src });
  };
  const fromSafari = (src: ListedSource) => {
    setSafariMode("direct");
    if (needsAccess(src, false)) askAccess(src);
    else setFlow({ step: "confirm", source: src });
  };

  return (
    <Dialog open={flow !== null} onOpenChange={(open) => !open && !importing && onClose()}>
      <DialogContent
        data-step={flow?.step}
        frame="max-w-import-dialog gap-6 p-8"
        showCloseButton={flow?.step === "choose" || flow?.step === "fullDiskAccess"}
        {...enterPressesPrimary("import-dialog")}
      >
        {flow?.step === "confirm" && (
          <>
            <FlowHeader
              source={flow.source}
              title={`Import from ${flow.source.name}`}
              description={
                needsAccess(flow.source, zip)
                  ? "Your Mac keeps Safari's data from other apps. Next, let Brigadier read it."
                  : kinds.length === 0
                  ? `There's nothing in ${flow.source.name} Brigadier can bring over.`
                  : flow.source.profiles.length > 1 && !zip
                    ? `All ${flow.source.profiles.length} profiles come over, each into its own Brigadier profile.`
                    : "Pick what to bring over. Nothing in it changes there."
              }
            />

            <div className="flex flex-col gap-3">
              {kinds.length > 0 && (
                <SettingsCard>
                  {PICKS.filter(({ kind }) => kinds.includes(kind)).map(({ kind, icon }) => (
                    <DataRow key={kind} icon={icon} label={KINDS[kind].label} checked={ticked[kind]} onCheckedChange={(next) => setTicked((current) => ({ ...current, [kind]: next }))} />
                  ))}
                </SettingsCard>
              )}
              {picked("cookies") && (
                <p className="px-1 text-xs text-quiet-foreground">Google sign-ins stay in {flow.source.name}, so you stay signed in there. Sign in to Google once here.</p>
              )}
              {keyless(flow.source) && (
                <p data-slot="import-no-sign-ins" className="px-1 text-xs text-quiet-foreground">
                  {flow.source.name}'s sign-ins and passwords stay behind: they're locked with a key Brigadier can't use. You'll sign in again here.
                </p>
              )}
              {flow.source.supportsZip && (
                <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                  <span className="min-w-0">
                    {zip ? "From Safari's export file. Sign-ins aren't in it." : "Straight from Safari. Its passwords come only in its export file."}
                  </span>
                  <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setSafariMode(zip ? "direct" : "zip")}>
                    {zip ? "Bring sign-ins instead…" : "Use export file"}
                  </Button>
                </div>
              )}
              {!zip && flow.source.profiles.length > 1 && (
                <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                  <span className="min-w-0">
                    {WIN ? `Quit ${flow.source.name} first if it's open.` : `${flow.source.name} can stay open while importing.`}
                  </span>
                  <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setFlow({ step: "choose", source: flow.source })}>
                    Choose profiles…
                  </Button>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Primary
                disabled={!needsAccess(flow.source, zip) && !kinds.some(picked)}
                onClick={() => {
                  if (zip) fromFile(flow.source);
                  else if (needsAccess(flow.source, zip)) askAccess(flow.source);
                  else beginWithChoices(flow.source, defaultChoices(flow.source));
                }}
              >
                {zip || needsAccess(flow.source, zip) ? "Continue" : "Import"}
              </Primary>
            </DialogFooter>
          </>
        )}

        {flow?.step === "choose" && (
          <ProfileImportPick
            key={flow.source.key}
            source={flow.source}
            onCancel={() => setFlow({ step: "confirm", source: flow.source })}
            onImport={(src, choices) => beginWithChoices(src, choices)}
          />
        )}

        {flow?.step === "grant" && (
          <>
            <FlowHeader
              source={flow.source}
              title="Your Mac may ask for your password"
              description={`It guards ${flow.source.name}'s sign-ins and passwords. Type the password you log in to this Mac with, then choose Allow. Brigadier never sees it.`}
            />
            <KeychainPermissionGuide source={flow.source} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setFlow({ step: "confirm", source: flow.source })}>
                Back
              </Button>
              <Primary onClick={() => importProfiles(flow.source, flow.choices)}>Continue</Primary>
            </DialogFooter>
          </>
        )}

        {flow?.step === "safariZip" && (
          <>
            <FlowHeader
              source={flow.source}
              title="Export your Safari data first"
              description="In Safari, choose File › Export Browsing Data to File…, then upload the ZIP file it creates."
            />
            <SafariExportGuide />
            <DialogFooter>
              <Button variant="ghost" size="sm" className="me-auto self-center text-muted-foreground" onClick={() => fromSafari(flow.source)}>
                Read Safari directly instead
              </Button>
              <Button variant="ghost" onClick={() => setFlow({ step: "confirm", source: flow.source })}>
                Back
              </Button>
              <Primary onClick={() => void uploadSafariZip(flow.source)}>
                <Download className="size-icon-sm" />
                Upload file
              </Primary>
            </DialogFooter>
          </>
        )}

        {flow?.step === "importing" && (
          <>
            <FlowHeader source={flow.source} title={`Importing from ${flow.source.name}…`} description={progressLine(flow.progress, flow.source.name)} />
            <UsageBar value={share} fill="bg-toggle-on" label="Import progress" className="mx-auto w-full max-w-card-narrow" />
            <DialogFooter>
              <Button variant="ghost" onClick={() => cancel(flow)}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}

        {flow?.step === "results" && (
          <ProfileImportResults source={flow.source} results={flow.results} stopped={flow.stopped} checking={flow.checking} onRetry={() => recheck(flow)} onDone={onClose} />
        )}

        {flow?.step === "fullDiskAccess" && (
          <>
            {/* macOS 27 keeps every app but the browser itself out of Chrome's folder (and Safari's), whatever its POSIX modes; only Full Disk Access lets Brigadier in. */}
            <FlowHeader
              source={flow.source}
              title="Allow Full Disk Access"
              description={`macOS keeps ${flow.source.name}'s data from other apps. Turn on Full Disk Access for Brigadier in System Settings › Privacy & Security, then come back.${flow.source.supportsZip ? " Or use Safari's export file instead." : ""}`}
            />
            {flow.checked && !flow.checking && (
              <p data-slot="import-still-off" className="text-center text-xs text-destructive">
                Full Disk Access is still off. macOS may need Brigadier to quit and reopen before the change applies.
              </p>
            )}
            <DialogFooter>
              {flow.source.supportsZip && (
                <Button variant="ghost" className="me-auto" onClick={() => fromFile(flow.source)}>
                  Use export file
                </Button>
              )}
              <Button variant="ghost" onClick={openFullDiskAccess}>
                Open System Settings
              </Button>
              {flow.checked && !flow.checking && (
                <Button variant="ghost" onClick={restartApp}>
                  Restart Brigadier
                </Button>
              )}
              <Primary disabled={flow.checking} onClick={() => recheck(flow)}>
                {flow.checking ? "Checking…" : "I've turned it on"}
              </Primary>
            </DialogFooter>
          </>
        )}

        {flow?.step === "blocked" && (
          <>
            <FlowHeader source={flow.source} title={`Can't import from ${flow.source.name}`} description={flow.message ?? reasonText(flow.reason, flow.source.name)} />
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
              {retryable(flow.reason) && (
                <Primary disabled={flow.checking} onClick={() => recheck(flow)}>
                  {flow.checking ? "Checking…" : flow.reason === "running" ? "I've quit it" : "Try again"}
                </Primary>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
