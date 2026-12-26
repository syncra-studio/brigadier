// Shared stacked import dialog used by both Onboarding and Settings › Browser:
// Confirm data kinds (+ optional profile customization) → what the Mac's password prompt will ask (Keychain guide)
// or Safari Export ZIP guide → Live cancelable progress → Per-profile & per-kind results.
import { useEffect, useRef, useState } from "react";

import {
  type ImportChoice,
  type ImportFailure,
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
import { Dialog, DialogContent, DialogFooter } from "../components/dialog";
import { SettingsCard } from "../components/settings-card";
import { showToast } from "../components/toast";
import { UsageBar } from "../components/usage-bar";
import { Download } from "../icons";
import { errorText } from "../onboarding/api";
import { FlowHeader } from "./browser-import-cards";
import { KeychainPermissionGuide, SafariExportGuide } from "./browser-import-guide";
import { ProfileImportPick } from "./browser-import-pick";
import { ALL, DataRow, importShare, KINDS, missing, needsAccess, offered, type Pick, PICKS, progressLine, STEPS } from "./browser-import-kinds";
import { ProfileImportResults } from "./browser-import-results";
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

/** The import still running or tidying up after a cancel; the next one waits for it. */
let settling: Promise<unknown> = Promise.resolve();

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
  const absent = flow ? missing(flow.source, zip) : {};
  const picked = (kind: Pick) => ticked[kind] && kinds.includes(kind);
  const include = {
    includeCookies: picked("cookies"),
    includePasswords: picked("passwords"),
    includeAddresses: picked("addresses"),
    includeCards: picked("cards"),
    includeBookmarks: picked("bookmarks"),
    includeTabs: picked("tabs"),
    includePermissions: picked("permissions"),
    includeSearchEngines: picked("searchEngines"),
    includeHistory: picked("history"),
  };
  /** macOS asks for the user's password before it hands over the browser's key. */
  const asksForPassword = (src: ListedSource) => MAC && src.family === "chromium" && Boolean(src.keychainService) && (picked("cookies") || picked("passwords") || picked("cards"));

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
        const { outcome } = result;
        if (signal.aborted) {
          // Too late to stop, so say it's here after all.
          if (outcome.type === "done") {
            showToast(`${choice.name} finished importing before it could stop.`);
            setFlow((cur) =>
              cur?.step === "results" && cur.source === src ? { ...cur, results: [...cur.results, result], stopped: cur.stopped.filter((name) => name !== choice.name) } : cur,
            );
          }
          return;
        }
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
  const cancel = ({ source: src, progress, jobs, results }: Extract<ImportFlowStep, { step: "importing" }>) => {
    abortRef.current?.abort();
    if (!results.some((each) => each.outcome.type === "done")) {
      const current = jobs[results.length]?.choice;
      // Past its site data a replaced profile has to finish, or it would be left empty.
      const finishing = current && current.into !== "new" && STEPS.indexOf(progress.type) >= STEPS.indexOf("siteData");
      showToast(finishing ? `Finishing ${current.name}, then stopping.` : "Import cancelled");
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
      if (!fresh) return blocked(sources ? "gone" : "readFailed");
      // Safari's export file needs no access, so another try starts from the file again.
      if (zip && current.step === "results") return setFlow({ step: "confirm", source: fresh });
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
                      : "Pick what to bring over. Nothing changes there."
              }
            />

            <div className="flex flex-col gap-3">
              {!needsAccess(flow.source, zip) && (kinds.length > 0 || Object.keys(absent).length > 0) && (
                <SettingsCard>
                  {PICKS.filter(({ kind }) => kinds.includes(kind) || absent[kind]).map(({ kind, icon }) => (
                    <DataRow
                      key={kind}
                      icon={icon}
                      label={KINDS[kind].label}
                      unavailable={absent[kind]}
                      checked={picked(kind)}
                      onCheckedChange={(next) => setTicked((current) => ({ ...current, [kind]: next }))}
                    />
                  ))}
                </SettingsCard>
              )}
              {flow.source.open && picked("cookies") && (
                <p data-slot="import-open" className="px-1 text-xs text-quiet-foreground">
                  Quit {flow.source.name} first to bring its newest sign-ins too.
                </p>
              )}
              {flow.source.supportsZip && (
                <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                  <span className="min-w-0">
                    {zip ? "From Safari's export file." : `Straight from Safari.${needsAccess(flow.source, zip) ? " Its passwords and cards come only in its export file." : ""}`}
                  </span>
                  <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setSafariMode(zip ? "direct" : "zip")}>
                    {zip ? "Bring sign-ins instead…" : "Use export file"}
                  </Button>
                </div>
              )}
              {!zip && flow.source.profiles.length > 1 && (
                <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                  {WIN && <span className="min-w-0">Quit {flow.source.name} first if it's open.</span>}
                  <Button variant="ghost" size="sm" className="ms-auto shrink-0" disabled={!kinds.some(picked)} onClick={() => setFlow({ step: "choose", source: flow.source })}>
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
              description={`It guards ${flow.source.name}'s sign-ins, passwords and cards. Type the password you log in to this Mac with, then choose Allow. Brigadier never sees it.`}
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
