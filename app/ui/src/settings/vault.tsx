// Settings › Brigadier Vault: on or off, the vault itself, import and export, what agents may fill, how long a
// Touch ID check lasts and the user's own autofill. Importing a browser or a password manager, or adding a login,
// starts the vault: there is no setup step. Rust keeps every value (crates/cli/src/settings.rs) and the vault
// (crates/cli/src/browser/vault).
import { useState } from "react";

import { Button } from "../components/button";
import { Radio, RadioGroup } from "../components/radio";
import { Select } from "../components/select";
import { RowText, SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { Spinner } from "../icons";
import { errorText, run } from "../onboarding/api";
import { VAULT_AGENT_ACCESS, VAULT_AUTO_LOCK, VAULT_ROWS, vaultLine } from "../../../shared/settings";
import { type Settings, setSetting, useSettings } from "./api";
import { setVaultModal as setOpen, useVaultModal } from "./browser-parts";
import { useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { VaultExplorerDialog } from "./vault-explorer";
import { ImportCredentialsDialog } from "./vault-guide";
import { AgentAccessDialog, unlockVault, useLoadedVault } from "./vault-modals";

export { VAULT_ROWS };

const PLATFORM = window.brigadier?.platform;
const MAC = PLATFORM === "darwin";
const STORE_NAME = MAC ? "your Mac's Keychain" : PLATFORM === "win32" ? "Windows data protection" : "your system keyring";
const DESCRIPTION = vaultLine(`with ${STORE_NAME}`);

function SwitchRow({ setting, row, disabled }: { setting: "vault_autofill" | "vault_auto_submit" | "vault_allow_insecure"; row: { label: string; description: string }; disabled?: boolean }) {
  const value = useSettings().value?.[setting];
  const save = useSave();
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      <Switch aria-label={row.label} checked={value === true} disabled={disabled} onCheckedChange={(next) => save.run(() => setSetting(setting, next))} />
    </SettingsRow>
  );
}

/** Agent sign-in: when agents may fill a saved login, and the grants and fills so far. */
function AgentSignIn({ grants, fills }: { grants: number; fills: number }) {
  const policy = useSettings().value?.vault_agent_access ?? "grants";
  const save = useSave();
  const counts = [grants > 0 && `${grants} active ${grants === 1 ? "grant" : "grants"}`, fills > 0 && `${fills} recent ${fills === 1 ? "fill" : "fills"}`].filter(Boolean).join(" · ");
  return (
    <SettingsSection title={VAULT_ROWS.agentAccess.label} setting={VAULT_ROWS.agentAccess.label}>
      <RadioGroup value={policy} aria-label={VAULT_ROWS.agentAccess.label} onValueChange={(next) => save.run(() => setSetting("vault_agent_access", next as typeof policy))}>
        <SettingsCard>
          {VAULT_AGENT_ACCESS.map((choice) => (
            <label key={choice.value} className="flex cursor-pointer items-start gap-3 px-4 py-3">
              <Radio value={choice.value} className="mt-0.5" />
              <RowText title={choice.label} line={choice.hint} />
            </label>
          ))}
          <SettingsRow label={VAULT_ROWS.grants.label} description={counts || "None yet"} error={save.error}>
            <Button variant="soft" size="sm" onClick={() => setOpen("access")}>
              Manage
            </Button>
          </SettingsRow>
        </SettingsCard>
      </RadioGroup>
    </SettingsSection>
  );
}

/** Settings › Brigadier Vault: the vault with its import and export, Agent sign-in, then Security & Autofill. */
export function VaultPage() {
  const settings = useSettings().value;
  const { items, passkeys, grants, activity } = useLoadedVault();
  const saved = items.length + passkeys.length;
  const open = useVaultModal();
  const save = useSave();
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const close = () => setOpen(null);

  const exportVault = async (format: "csv" | "json") => {
    if (exporting) return;
    setExporting(format);
    try {
      if (!(await unlockVault("export your Brigadier Vault credentials", true))) return;
      const file = (await window.brigadierShell.browserImport("savePasswordsFile", { format })) as string | null;
      if (!file) return;
      const reply = await run(["browser", "-", "credentials", "export", format, file]);
      showToast(`Exported ${reply.count ?? 0} items. Delete the file once you're done with it.`);
    } catch (cause: unknown) {
      showToast(errorText(cause) || "Couldn't export.", { tone: "error" });
    } finally {
      setExporting(null);
    }
  };

  return (
    <SettingsPage title="Brigadier Vault" description={DESCRIPTION}>
      <SettingsSection title="Vault">
        <SettingsCard>
          <SettingsRow label={VAULT_ROWS.use.label} description={VAULT_ROWS.use.description} error={save.error}>
            <Switch aria-label={VAULT_ROWS.use.label} checked={settings?.vault_enabled !== false} onCheckedChange={(next) => save.run(() => setSetting("vault_enabled", next))} />
          </SettingsRow>
          <SettingsRow label={VAULT_ROWS.open.label} description={saved > 0 ? `${saved} saved · ${VAULT_ROWS.open.description}` : "Imported browser passwords and saved logins live here"}>
            <Button variant="soft" size="sm" onClick={() => setOpen("explorer")}>
              Open Vault
            </Button>
          </SettingsRow>
          <SettingsRow label={VAULT_ROWS.import.label} description={VAULT_ROWS.import.description}>
            <Button variant="soft" size="sm" onClick={() => setOpen("import")}>
              Import…
            </Button>
          </SettingsRow>
          <SettingsRow label={VAULT_ROWS.export.label} description={VAULT_ROWS.export.description}>
            <Button variant="soft" size="sm" disabled={items.length === 0 || exporting !== null} onClick={() => void exportVault("csv")}>
              {exporting === "csv" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              CSV
            </Button>
            <Button variant="soft" size="sm" disabled={items.length === 0 || exporting !== null} onClick={() => void exportVault("json")}>
              {exporting === "json" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              JSON
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <AgentSignIn grants={grants.length} fills={activity.length} />

      <SettingsSection title="Security & Autofill">
        <SettingsCard>
          {MAC && (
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
          )}
          <SwitchRow setting="vault_autofill" row={VAULT_ROWS.autofill} />
          <SwitchRow setting="vault_auto_submit" row={VAULT_ROWS.autoSubmit} disabled={settings?.vault_autofill === false} />
          <SwitchRow setting="vault_allow_insecure" row={VAULT_ROWS.insecure} disabled={settings?.vault_autofill === false} />
        </SettingsCard>
      </SettingsSection>

      <VaultExplorerDialog open={open === "explorer"} onClose={close} />
      <ImportCredentialsDialog open={open === "import"} onClose={close} />
      <AgentAccessDialog open={open === "access"} onClose={close} />
    </SettingsPage>
  );
}
