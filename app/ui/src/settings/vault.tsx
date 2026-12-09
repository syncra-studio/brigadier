// Settings › Brigadier Vault: what it is, on or off, the vault itself, Apple Passwords, how long a Touch ID check
// lasts, what agents may fill, import and export, and the user's own autofill. Rust keeps every value
// (crates/cli/src/settings.rs) and the vault (crates/cli/src/browser/vault).
import { type ReactNode, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { ArrowUpRight, ChevronRight } from "../icons";
import { errorText, run } from "../onboarding/api";
import { VAULT_AGENT_ACCESS, VAULT_AUTO_LOCK, VAULT_ROWS } from "../../../shared/settings";
import { type Settings, setSetting, useSettings } from "./api";
import { useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { VaultExplorerDialog } from "./vault-explorer";
import { ImportCredentialsDialog } from "./vault-guide";
import { AgentAccessDialog, ApplePasswordsIcon, ConnectApplePasswordsDialog, SetupVaultDialog, unlockVault, useLoadedVault } from "./vault-modals";

export { VAULT_ROWS };

type Open = null | "setup" | "explorer" | "import" | "importApple" | "apple" | "access";

/** The hero's picture: a sign-in card where Brigadier offers a login, its password never shown. */
function HeroPicture() {
  return (
    <div aria-hidden className="relative flex min-h-56 flex-col items-center justify-end gap-3 overflow-hidden bg-tile-periwinkle px-8 pt-6">
      <span className="self-end rounded-capsule bg-background px-3 py-1.5 text-xs text-foreground shadow-material">Sign in and get this month&apos;s invoices</span>
      <div className="flex w-full max-w-64 flex-col gap-2 rounded-t-surface bg-web-page px-5 pt-4 pb-3 text-tile-ink">
        <span className="text-xs font-semibold">Sign in to your account</span>
        <span className="text-2xs">Email</span>
        <span className="h-6 rounded-control border border-tile-periwinkle" />
        <div className="flex flex-col rounded-control bg-web-page text-2xs shadow-material">
          <span className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <span className="truncate">alex@example.com</span>
            <span className="rounded-capsule bg-toggle-on px-2 py-0.5 font-medium text-primary">Brigadier</span>
          </span>
          <span className="truncate border-t border-tile-periwinkle px-2.5 py-1.5">alex@work.example.com</span>
        </div>
        <span className="rounded-control bg-tile-periwinkle py-1 text-center text-2xs font-medium">Sign in</span>
      </div>
    </div>
  );
}

function OpenRow({ label, description, onClick, end }: { label: string; description?: string; onClick: () => void; end: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="w-full cursor-pointer text-start hover:bg-fill-hover focus-visible:focus-ring">
      <SettingsRow label={label} description={description}>
        <span className="text-quiet-foreground">{end}</span>
      </SettingsRow>
    </button>
  );
}

function SwitchRow({ setting, row, disabled }: { setting: "vault_autofill" | "vault_auto_submit" | "vault_allow_insecure"; row: { label: string; description: string }; disabled?: boolean }) {
  const value = useSettings().value?.[setting];
  const save = useSave();
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      <Switch aria-label={row.label} checked={value === true} disabled={disabled} onCheckedChange={(next) => save.run(() => setSetting(setting, next))} />
    </SettingsRow>
  );
}

/** Settings › Brigadier Vault. */
export function VaultPage() {
  const settings = useSettings().value;
  const { items, grants, loaded } = useLoadedVault();
  const [open, setOpen] = useState<Open>(null);
  const save = useSave();
  const close = () => setOpen(null);
  const enabled = settings?.vault_enabled !== false;
  const started = settings?.vault_setup_done === true || items.length > 0;
  const connected = settings?.apple_passwords_mode === "pause-to-unlock";
  const policy = VAULT_AGENT_ACCESS.find((c) => c.value === settings?.vault_agent_access) ?? VAULT_AGENT_ACCESS[0]!;

  const exportVault = async (format: "csv" | "json") => {
    if (!(await unlockVault("export your Brigadier Vault credentials", true))) return;
    try {
      const file = (await window.brigadierShell.browserImport("savePasswordsFile", { format })) as string | null;
      if (!file) return;
      const reply = await run(["browser", "-", "credentials", "export", format, file]);
      showToast(`Exported ${reply.count ?? 0} items. Delete the file once you're done with it.`);
    } catch (cause: unknown) {
      showToast(errorText(cause) || "Couldn't export.", { tone: "error" });
    }
  };

  return (
    <SettingsPage title="Brigadier Vault">
      <div className="grid grid-cols-2 overflow-hidden rounded-settings border border-divider bg-card">
        <HeroPicture />
        <div className="flex flex-col gap-2 p-6">
          <h2 className="text-lg font-medium">Brigadier Vault</h2>
          <p className="text-sm text-quiet-foreground">{VAULT_ROWS.use.description}.</p>
        </div>
      </div>

      <SettingsCard>
        <SettingsRow label={VAULT_ROWS.use.label} error={save.error}>
          <Switch aria-label={VAULT_ROWS.use.label} checked={enabled} onCheckedChange={(next) => save.run(() => setSetting("vault_enabled", next))} />
        </SettingsRow>
        <OpenRow label={VAULT_ROWS.open.label} onClick={() => setOpen(started ? "explorer" : "setup")} end={<ArrowUpRight className="size-icon-sm" />} />
      </SettingsCard>

      {loaded && !started && (
        <SettingsCard>
          <SettingsRow label="Brigadier Vault" description="It starts when you save or import your first login">
            <Button variant="ghost" size="sm" onClick={() => setOpen("setup")}>
              Set up
            </Button>
            <Button variant="soft" size="sm" onClick={() => setOpen("import")}>
              Import
            </Button>
          </SettingsRow>
        </SettingsCard>
      )}

      <SettingsSection title="Password managers" description="Brigadier signs in with your saved logins on its own, so tasks keep going instead of stopping at a login">
        <SettingsCard>
          <div className="flex items-center gap-3 px-4 py-3">
            <ApplePasswordsIcon />
            <span className="min-w-0 flex-1 text-label font-medium">{VAULT_ROWS.apple.label}</span>
            {connected && <Badge variant="secondary">Connected</Badge>}
            <Button variant="soft" size="sm" onClick={() => setOpen("apple")}>
              {connected ? "Manage" : "Connect"}
            </Button>
          </div>
        </SettingsCard>
      </SettingsSection>

      {started && (
        <>
          <SettingsSection title="General">
            <SettingsCard>
              <SettingsRow label={VAULT_ROWS.autoLock.label} description={VAULT_ROWS.autoLock.description}>
                {settings && (
                  <Select<Settings["vault_auto_lock"]>
                    label={VAULT_ROWS.autoLock.label}
                    value={settings.vault_auto_lock}
                    options={VAULT_AUTO_LOCK}
                    onChange={(next) => save.run(() => setSetting("vault_auto_lock", next))}
                  />
                )}
              </SettingsRow>
              <OpenRow
                label={VAULT_ROWS.agentAccess.label}
                description={`${policy.label}${grants.length > 0 ? ` · ${grants.length} active ${grants.length === 1 ? "grant" : "grants"}` : ""}`}
                onClick={() => setOpen("access")}
                end={<ChevronRight className="size-icon-sm" />}
              />
            </SettingsCard>
          </SettingsSection>

        <SettingsSection title="Data management">
          <SettingsCard>
            <OpenRow label={VAULT_ROWS.import.label} description={VAULT_ROWS.import.description} onClick={() => setOpen("import")} end={<ChevronRight className="size-icon-sm" />} />
            <SettingsRow label={VAULT_ROWS.export.label} description={VAULT_ROWS.export.description}>
              <Button variant="soft" size="sm" disabled={items.length === 0} onClick={() => void exportVault("csv")}>
                CSV
              </Button>
              <Button variant="soft" size="sm" disabled={items.length === 0} onClick={() => void exportVault("json")}>
                JSON
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Autofill">
          <SettingsCard>
            <SwitchRow setting="vault_autofill" row={VAULT_ROWS.autofill} />
            <SwitchRow setting="vault_auto_submit" row={VAULT_ROWS.autoSubmit} disabled={settings?.vault_autofill === false} />
            <SwitchRow setting="vault_allow_insecure" row={VAULT_ROWS.insecure} disabled={settings?.vault_autofill === false} />
          </SettingsCard>
        </SettingsSection>
        </>
      )}

      <SetupVaultDialog open={open === "setup"} onClose={close} onCreated={() => setOpen("explorer")} />
      <VaultExplorerDialog open={open === "explorer"} onClose={close} />
      <ImportCredentialsDialog open={open === "import" || open === "importApple"} start={open === "importApple" ? "apple" : undefined} onClose={close} />
      <ConnectApplePasswordsDialog open={open === "apple"} onClose={close} onImport={() => setOpen("importApple")} />
      <AgentAccessDialog open={open === "access"} onClose={close} />
    </SettingsPage>
  );
}
