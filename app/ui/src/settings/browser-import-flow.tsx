// Shared stacked import dialog used by both Onboarding and Settings › Browser:
// Confirm data kinds (+ optional profile customization) → Grant permission (macOS Keychain guide)
// or Safari Export ZIP guide → Live cancelable progress → Per-profile & per-kind results.
import { type ReactNode, useEffect, useRef, useState } from "react";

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
  progressText,
  reasonText,
  restartApp,
  retryable,
} from "../browser/imports";
import { useProfiles } from "../browser/profiles";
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
import { ProfileImportResults } from "./browser-import-results";
import { enterPressesPrimary, loadVault, Primary } from "./vault-modals";

const MAC = window.brigadier?.platform === "darwin";
const WIN = window.brigadier?.platform === "win32";

type ImportFlowStep =
  | { step: "confirm"; source: ListedSource }
  | { step: "choose"; source: ListedSource }
  | { step: "grant"; source: ListedSource; choices: ImportChoice[] }
  | { step: "safariZip"; source: ListedSource }
  | { step: "importing"; source: ListedSource; progress: ImportProgress | null }
  | { step: "results"; source: ListedSource; results: ProfileImportResult[] }
  | { step: "fullDiskAccess"; source: ListedSource; checked: boolean; checking: boolean }
  | { step: "blocked"; source: ListedSource; reason: ImportFailure; message: string | null; checking: boolean };

/** One kind of data in the confirm list: its icon and checkbox, ticked and fixed when it always comes. */
function DataRow({ icon, label, checked = true, onCheckedChange }: { icon: ReactNode; label: string; checked?: boolean; onCheckedChange?: (next: boolean) => void }) {
  return (
    <div className="flex items-center gap-3.5 px-4 py-3">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle text-muted-foreground">
        {icon}
      </span>
      <CheckboxRow label={label} note={onCheckedChange ? undefined : "Always included"} checked={checked} disabled={!onCheckedChange} onCheckedChange={(next) => onCheckedChange?.(next)} />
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
  const [includeHistory, setIncludeHistory] = useState(true);
  const [includeBookmarks, setIncludeBookmarks] = useState(true);
  const [includePasswords, setIncludePasswords] = useState(true);
  const [safariMode, setSafariMode] = useState<"zip" | "cookies">("zip");
  const abortRef = useRef<AbortController | null>(null);
  const profiles = useProfiles();

  useEffect(() => {
    if (!source) {
      setFlow(null);
      return;
    }
    setIncludeHistory(true);
    setIncludeBookmarks(true);
    setIncludePasswords(true);
    setSafariMode("zip");
    if (initialStep === "fullDiskAccess") {
      setFlow({ step: "fullDiskAccess", source, checked: false, checking: false });
    } else if (initialStep === "blocked") {
      setFlow({ step: "blocked", source, reason: source.state === "running" ? "running" : "readFailed", message: null, checking: false });
    } else {
      setFlow({ step: "confirm", source });
    }
  }, [source, initialStep]);

  const defaultChoices = (src: ListedSource): ImportChoice[] =>
    src.profiles.map((each) => {
      const existing = profiles.find((p) => p.id === src.imports[each.id]?.into);
      return { id: each.id, name: each.name, into: existing?.id ?? "new" };
    });

  const needsKeychainWarn = (src: ListedSource) =>
    MAC && src.family === "chromium" && src.signIns && src.keychainService !== null;

  const runBatch = async (src: ListedSource, choices: ImportChoice[]) => {
    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = Date.now();
    setFlow({ step: "importing", source: src, progress: { type: "reading", profileName: choices[0]?.name, index: 0, count: choices.length } });
    const results: ProfileImportResult[] = [];
    try {
      for (let index = 0; index < choices.length; index++) {
        if (controller.signal.aborted) break;
        const choice = choices[index]!;
        const result = await importProfile(
          src,
          choice,
          (progress) => setFlow((cur) => (cur?.step === "importing" ? { ...cur, progress } : cur)),
          { includeHistory, includeBookmarks, includePasswords, signal: controller.signal },
          { index, count: choices.length },
        );
        const { outcome } = result;
        if (outcome.type === "failed" && outcome.reason === "cancelled") break;
        if (outcome.type === "failed" && opensDialog(outcome.reason)) {
          if (results.some((r) => r.outcome.type === "done")) onComplete?.(results);
          if (outcome.reason === "needsFullDiskAccess") {
            setFlow({ step: "fullDiskAccess", source: src, checked: false, checking: false });
          } else {
            setFlow({ step: "blocked", source: src, reason: outcome.reason, message: outcome.message, checking: false });
          }
          return;
        }
        results.push(result);
      }
      if (controller.signal.aborted) {
        showToast("Import cancelled");
        onClose();
        return;
      }
      // Keep the progress state visible briefly so fast imports feel intentional, never a flicker.
      const elapsed = Date.now() - startedAt;
      if (elapsed < 700) await new Promise((resolve) => setTimeout(resolve, 700 - elapsed));
      setFlow({ step: "results", source: src, results });
      const okCount = results.filter((r) => r.outcome.type === "done").length;
      if (okCount > 0) {
        showToast(`Data imported from ${src.name}`);
        onComplete?.(results);
      }
    } catch (cause: unknown) {
      onClose();
      showToast(`${src.name}: ${errorText(cause)}`, { tone: "error" });
    } finally {
      abortRef.current = null;
      void onRefresh();
      // Passwords that came over show in the vault and Autofill at once.
      void loadVault();
    }
  };

  const beginWithChoices = (src: ListedSource, choices: ImportChoice[]) => {
    if (needsKeychainWarn(src)) {
      setFlow({ step: "grant", source: src, choices });
    } else {
      void runBatch(src, choices);
    }
  };

  const uploadSafariZip = async (src: ListedSource) => {
    const zipPath = await pickSafariZip();
    if (!zipPath) return;
    setFlow({ step: "importing", source: src, progress: { type: "extras", profileName: "Safari Export" } });
    try {
      const result = await importSafariZip(zipPath, {
        includeHistory,
        includeBookmarks,
        includePasswords,
        existingProfileId: src.imports["safari/zip"]?.into,
      });
      setFlow({ step: "results", source: src, results: [result] });
      showToast("Data imported from Safari");
      onComplete?.([result]);
    } catch (cause: unknown) {
      showToast(errorText(cause) || "Could not read that Safari export ZIP.", { tone: "error" });
      setFlow({ step: "safariZip", source: src });
    } finally {
      void onRefresh();
      void loadVault();
    }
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
          return blocked("noKeychainKey");
        case "unavailable":
          return blocked("readFailed");
        default:
          return setFlow({ step: "confirm", source: fresh });
      }
    });
  };

  const importing = flow?.step === "importing";
  const share = flow?.step === "importing" && flow.progress?.type === "cookies" && flow.progress.total > 0
    ? (flow.progress.done / flow.progress.total) * 100
    : flow?.step === "importing" && flow.progress?.type === "extras"
      ? 35
      : 12;

  const readSafari = (src: ListedSource) =>
    src.state === "needsFullDiskAccess" ? setFlow({ step: "fullDiskAccess", source: src, checked: false, checking: false }) : void runBatch(src, defaultChoices(src));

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
                flow.source.profiles.length > 1 && !flow.source.supportsZip
                  ? `All ${flow.source.profiles.length} profiles come over, each into its own Brigadier profile.`
                  : "The following data will be imported into Brigadier."
              }
            />

            <div className="flex flex-col gap-3">
              <SettingsCard>
                {(!flow.source.supportsZip || safariMode === "cookies") && <DataRow icon={<Globe className="size-4" />} label="Sign-ins & cookies" />}
                {(!flow.source.supportsZip || safariMode === "zip") && (
                  <>
                    <DataRow icon={<History className="size-4" />} label="Browsing history" checked={includeHistory} onCheckedChange={setIncludeHistory} />
                    <DataRow icon={<Link className="size-4" />} label="Bookmarks" checked={includeBookmarks} onCheckedChange={setIncludeBookmarks} />
                    {(flow.source.supportsZip || (flow.source.family === "chromium" && flow.source.signIns)) && (
                      <DataRow icon={<Key className="size-4" />} label="Saved passwords" checked={includePasswords} onCheckedChange={setIncludePasswords} />
                    )}
                  </>
                )}
              </SettingsCard>
              {(!flow.source.supportsZip || safariMode === "cookies") && (
                <p className="px-1 text-xs text-quiet-foreground">
                  Protected Google sessions stay in {flow.source.name} so you stay signed in there — saved passwords still come over for quick sign-in.
                </p>
              )}
              {flow.source.supportsZip ? (
                <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                  <span className="min-w-0">
                    {safariMode === "zip" ? "From Safari's export file. Sign-ins stay in Safari." : "Reads sign-ins directly from Safari, with Full Disk Access."}
                  </span>
                  <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setSafariMode((m) => (m === "zip" ? "cookies" : "zip"))}>
                    {safariMode === "zip" ? "Bring sign-ins too…" : "Use export file"}
                  </Button>
                </div>
              ) : (
                flow.source.profiles.length > 1 && (
                  <div className="flex items-center justify-between gap-4 ps-1 text-xs text-quiet-foreground">
                    <span className="min-w-0">
                      {WIN ? `Quit ${flow.source.name} first if it's open.` : `${flow.source.name} can stay open while importing.`}
                    </span>
                    <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setFlow({ step: "choose", source: flow.source })}>
                      Choose profiles…
                    </Button>
                  </div>
                )
              )}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Primary
                disabled={
                  flow.source.supportsZip
                    ? safariMode === "zip" && !includeHistory && !includeBookmarks && !includePasswords
                    : !flow.source.signIns || flow.source.profiles.length === 0
                }
                onClick={() => {
                  if (!flow.source.supportsZip) return beginWithChoices(flow.source, defaultChoices(flow.source));
                  if (safariMode === "zip") return setFlow({ step: "safariZip", source: flow.source });
                  readSafari(flow.source);
                }}
              >
                {flow.source.supportsZip && safariMode === "zip" ? "Continue" : "Import"}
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
              title="Grant permission"
              description={`Your Mac may ask to let Brigadier read ${flow.source.name}'s saved data. Approve the prompt to continue.`}
            />
            <KeychainPermissionGuide source={flow.source} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setFlow({ step: "confirm", source: flow.source })}>
                Back
              </Button>
              <Primary onClick={() => void runBatch(flow.source, flow.choices)}>I understand</Primary>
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
              <Button variant="ghost" size="sm" className="me-auto self-center text-muted-foreground" onClick={() => readSafari(flow.source)}>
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
            <FlowHeader source={flow.source} title={`Importing from ${flow.source.name}…`} description={progressText(flow.progress)} />
            <UsageBar value={share} fill="bg-toggle-on" label="Import progress" className="mx-auto w-full max-w-card-narrow" />
            <DialogFooter>
              <Button variant="ghost" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}

        {flow?.step === "results" && <ProfileImportResults source={flow.source} results={flow.results} onDone={onClose} />}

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
                <Button variant="ghost" className="me-auto" onClick={() => setFlow({ step: "safariZip", source: flow.source })}>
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
