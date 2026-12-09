// Import credentials to Brigadier Vault: choose the password manager exported from (Apple Passwords detected on a
// Mac, the others folded away), see how that one exports, upload the file; Rust reads its CSV or JSON
// (crates/browser-data/src/safari_zip.rs) and the vault keeps each new login once.
import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { DialogFooter } from "../components/dialog";
import { showToast } from "../components/toast";
import { ChevronDown, Download, FileSpreadsheet } from "../icons";
import { errorText, run } from "../onboarding/api";
import { ApplePasswordsIcon, loadVault, Primary, VaultDialog, VaultHeader, VaultMark } from "./vault-modals";

const MAC = window.brigadier?.platform === "darwin";

type Manager = { id: string; name: string; tile: string; steps: string[] };

/** Each manager's own export steps, from its public help pages; a tile of its initial, as no brand mark ships. */
const MANAGERS: readonly Manager[] = [
  { id: "apple", name: "Apple Passwords", tile: "", steps: ["Open the Passwords app.", "Choose File › Export All Passwords to File…", "Save the CSV file, then upload it here."] },
  { id: "1password", name: "1Password", tile: "bg-tile-sky", steps: ["In 1Password, choose File › Export, then your account.", "Pick CSV as the format and enter your password.", "Upload the CSV file here."] },
  { id: "bitwarden", name: "Bitwarden", tile: "bg-tile-periwinkle", steps: ["In Bitwarden, choose File › Export vault (or Tools › Export vault on the web).", "Pick .json or .csv, not the encrypted format.", "Upload the file here."] },
  { id: "proton", name: "Proton Pass", tile: "bg-tile-violet", steps: ["In Proton Pass, open Settings › Export.", "Pick JSON or CSV, not the PGP-encrypted file.", "Upload the file here (unzip it first if it came zipped)."] },
  { id: "nordpass", name: "NordPass", tile: "bg-tile-mint", steps: ["In NordPass, open Settings › Export Items.", "Confirm with your master password to save a CSV.", "Upload the CSV file here."] },
  { id: "dashlane", name: "Dashlane", tile: "bg-tile-lime", steps: ["In Dashlane, open Settings › Export data, and pick CSV.", "Unzip what it saves.", "Upload credentials.csv here."] },
  { id: "lastpass", name: "LastPass", tile: "bg-tile-rose", steps: ["In LastPass, open Advanced Options › Export.", "Choose LastPass CSV File and confirm with your master password.", "Upload the CSV file here."] },
  { id: "csv", name: "CSV", tile: "", steps: ["Export a CSV with url, username and password columns.", "Notes and TOTP (otpauth) columns come over too.", "Upload the CSV file here."] },
];

function ManagerIcon({ manager, className = "size-8" }: { manager: Manager; className?: string }) {
  if (manager.id === "apple") return <ApplePasswordsIcon className={className} />;
  if (manager.id === "csv")
    return (
      <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-control bg-fill text-muted-foreground", className)}>
        <FileSpreadsheet className="size-1/2" />
      </span>
    );
  return (
    <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-control text-sm font-semibold text-tile-ink", manager.tile, className)}>
      {manager.name[0]}
    </span>
  );
}

function ManagerRow({ manager, picked, onPick, onConfirm }: { manager: Manager; picked: boolean; onPick: () => void; onConfirm: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      onClick={onPick}
      onDoubleClick={onConfirm}
      className={cx(
        "flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-start text-sm not-last:border-b not-last:border-divider focus-visible:focus-ring",
        picked ? "bg-fill-active" : "hover:bg-fill-hover",
      )}
    >
      <ManagerIcon manager={manager} />
      <span className="min-w-0 flex-1 truncate">{manager.name}</span>
    </button>
  );
}

/** The Passwords app's File menu with Export All Passwords to File… picked, drawn with the theme's tokens. */
function PasswordsExportGuide() {
  const item = "px-2.5 py-1.5";
  return (
    <div aria-hidden className="mx-auto w-full max-w-card-narrow overflow-hidden rounded-settings border border-border bg-fill-subtle">
      <div className="flex items-center gap-1 border-b border-divider bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground">
        <span className="px-2 py-0.5 font-semibold text-foreground">Passwords</span>
        <span className="rounded-control bg-fill px-2 py-0.5 text-foreground">File</span>
        <span className="px-2 py-0.5">Edit</span>
        <span className="px-2 py-0.5">View</span>
        <span className="px-2 py-0.5">Window</span>
      </div>
      <div className="ms-20 me-6 mt-1 mb-5 flex flex-col gap-0.5 rounded-surface border border-popover-edge bg-popover p-1.5 text-xs text-muted-foreground shadow-material">
        <span className={item}>New Password</span>
        <span className={item}>New Shared Group…</span>
        <span className="mx-2.5 my-1 border-t border-divider" />
        <span className={item}>Import Passwords…</span>
        <span className="rounded-control bg-toggle-on px-2.5 py-1.5 font-medium text-primary">Export All Passwords to File…</span>
      </div>
    </div>
  );
}

type Step = { step: "choose" } | { step: "guide"; manager: Manager } | { step: "done"; manager: Manager; imported: number; skipped: number };

/** Import credentials to Brigadier Vault, from `start` ("apple" opens straight on Apple Passwords' guide). */
export function ImportCredentialsDialog({ open, start, onClose }: { open: boolean; start?: "apple"; onClose: () => void }) {
  const [flow, setFlow] = useState<Step>({ step: "choose" });
  const [picked, setPicked] = useState<string>(MAC ? "apple" : "csv");
  const [busy, setBusy] = useState(false);
  const detected = MANAGERS.filter((m) => m.id === "apple" && MAC);
  const others = MANAGERS.filter((m) => !detected.includes(m));
  useEffect(() => {
    if (open) setFlow(start === "apple" ? { step: "guide", manager: MANAGERS[0]! } : { step: "choose" });
  }, [open, start]);

  const next = () => setFlow({ step: "guide", manager: MANAGERS.find((m) => m.id === picked) ?? MANAGERS[0]! });
  const upload = async (manager: Manager) => {
    const file = (await window.brigadierShell.browserImport("pickPasswordsFile", {})) as string | null;
    if (!file) return;
    setBusy(true);
    try {
      const reply = await run(["browser", "-", "imports", "passwords-file", file, manager.name]);
      setFlow({ step: "done", manager, imported: reply.imported ?? 0, skipped: reply.skipped ?? 0 });
      void loadVault();
    } catch (cause: unknown) {
      showToast(errorText(cause) || "Couldn't read that file.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const row = (m: Manager) => <ManagerRow key={m.id} manager={m} picked={picked === m.id} onPick={() => setPicked(m.id)} onConfirm={() => { setPicked(m.id); setFlow({ step: "guide", manager: m }); }} />;

  return (
    <VaultDialog open={open} onClose={onClose}>
      {flow.step === "choose" && (
        <>
          <VaultHeader title="Import credentials to Brigadier Vault" description="Choose the password manager you're exporting from" />
          <div role="radiogroup" aria-label="Password manager" className="mx-auto flex w-full max-w-card-narrow flex-col gap-4">
            {detected.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="ps-1 text-xs font-medium text-muted-foreground">Detected on this device</span>
                <div className="overflow-hidden rounded-settings border border-divider bg-card">{detected.map(row)}</div>
              </div>
            )}
            <Collapsible defaultOpen={!MAC}>
              <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between ps-1 pb-2 text-xs font-medium text-muted-foreground">
                Other password managers
                <ChevronDown className="size-icon-sm transition-transform group-data-panel-open:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="max-h-72 overflow-y-auto rounded-settings border border-divider bg-card">{others.map(row)}</div>
              </CollapsibleContent>
            </Collapsible>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Primary onClick={next}>Next</Primary>
          </DialogFooter>
        </>
      )}

      {flow.step === "guide" && (
        <>
          <VaultHeader mark={<ManagerIcon manager={flow.manager} className="size-14" />} title={`Export from ${flow.manager.name}`} description="Brigadier reads the file once and keeps each login encrypted. Delete the export afterwards." />
          {flow.manager.id === "apple" && <PasswordsExportGuide />}
          <ol className="mx-auto flex w-full max-w-card-narrow flex-col gap-2 text-sm text-muted-foreground">
            {flow.manager.steps.map((line, index) => (
              <li key={line} className="flex gap-3">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-capsule bg-fill text-2xs font-medium text-foreground">{index + 1}</span>
                <span>{line}</span>
              </li>
            ))}
          </ol>
          <DialogFooter>
            <Button variant="ghost" onClick={() => (start === "apple" ? onClose() : setFlow({ step: "choose" }))}>
              Back
            </Button>
            <Primary disabled={busy} onClick={() => void upload(flow.manager)}>
              <Download className="size-icon-sm" />
              {busy ? "Importing…" : "Upload file"}
            </Primary>
          </DialogFooter>
        </>
      )}

      {flow.step === "done" && (
        <>
          <VaultHeader
            mark={<VaultMark />}
            title={flow.imported > 0 ? `${flow.imported} ${flow.imported === 1 ? "login" : "logins"} imported` : "No new logins"}
            description={
              flow.imported > 0
                ? `From ${flow.manager.name}${flow.skipped > 0 ? `; ${flow.skipped} already saved or without a website were left out` : ""}. Delete the export file now.`
                : `Every login in that file was already saved, or had no website or password.`
            }
          />
          <DialogFooter>
            <Primary onClick={onClose}>Done</Primary>
          </DialogFooter>
        </>
      )}
    </VaultDialog>
  );
}
