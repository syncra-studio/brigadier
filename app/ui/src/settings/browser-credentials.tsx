// Settings › Browser's link to Settings › Brigadier Vault, where the saved logins and secrets are kept and managed.
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { ChevronRight } from "../icons";
import { BROWSER_ROWS } from "../../../shared/settings";
import { SettingsSection } from "./parts";
import { openSettings } from "./shell";
import { useLoadedVault, VaultMark } from "./vault-modals";

export function BrowserCredentialsSection() {
  const { items, loaded } = useLoadedVault();
  const count = loaded ? `${items.length} saved ${items.length === 1 ? "login" : "logins"} · ` : "";
  return (
    <SettingsSection title="Passwords" setting={BROWSER_ROWS.credentials.label}>
      <SettingsCard>
        <button type="button" onClick={() => openSettings("vault")} className="flex w-full cursor-pointer items-center gap-1 ps-4 text-start hover:bg-fill-hover focus-visible:focus-ring">
          <VaultMark className="size-8" />
          <SettingsRow className="flex-1" label={BROWSER_ROWS.credentials.label} description={`${count}Open Vault settings`}>
            <ChevronRight className="size-icon-sm text-quiet-foreground" />
          </SettingsRow>
        </button>
      </SettingsCard>
    </SettingsSection>
  );
}
