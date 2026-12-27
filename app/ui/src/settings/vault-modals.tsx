// Brigadier Vault's shared parts: its view from Rust (crates/cli/src/browser/vault), the Touch ID gate Auto lock
// times, the step dialogs' Enter on the ↵ button, and Site grants & fill history.
import { type ComponentProps, type KeyboardEvent, useEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { Kbd } from "../components/kbd";
import { RowText, SettingsCard } from "../components/settings-card";
import { showToast } from "../components/toast";
import { Key, Spinner } from "../icons";
import { errorText, run, store } from "../onboarding/api";
import { ago } from "../panel/words";
import { VAULT_LOCK_MS } from "../../../shared/settings";
import { getSettings } from "./api";

export type VaultItem = {
  id: string;
  kind: "login" | "secret" | "card" | "address" | "note";
  label: string;
  origin: string;
  site: string;
  username: string;
  hasTotp: boolean;
  /** An address's or card's fields by web autocomplete name; never a card's security code. */
  details?: Partial<Record<string, string>>;
  /** A card's last four digits; none when what's saved isn't a whole number. */
  last4?: string | null;
  hasCode?: boolean;
  source: string;
  updatedAtMs: number;
};
/** A passkey as Rust shows it: never its key. */
export type VaultPasskey = { id: string; rpId: string; rpName: string; origin: string; userName: string; userDisplayName: string; createdAtMs: number; lastUsedMs: number };
type Grant = { id: string; itemId: string; label: string; site: string; lastUsedMs: number };
type Activity = { atMs: number; agent: string; label: string; site: string; outcome: string };
type VaultView = { items: VaultItem[]; passkeys: VaultPasskey[]; grants: Grant[]; activity: Activity[]; loaded: boolean; error?: string };

const vault = store<VaultView>({ items: [], passkeys: [], grants: [], activity: [], loaded: false });
export const useVault = vault.use;

export function loadVault(): Promise<void> {
  return run(["browser", "-", "credentials", "view"]).then(
    (reply) => {
      vault.set({ items: reply.items ?? [], passkeys: reply.passkeys ?? [], grants: reply.grants ?? [], activity: reply.activity ?? [], loaded: true });
      // The other window (Settings or the app) reads it again; the same count again says nothing, so it ends there.
      localStorage.setItem("vaultCount", `${vault.get().items.length},${vault.get().passkeys.length}`);
    },
    (cause: unknown) => vault.set({ ...vault.get(), loaded: true, error: errorText(cause) }),
  );
}
addEventListener("storage", (event) => event.key === "vaultCount" && void loadVault());

/** Loads the vault once for a page or dialog that shows it. */
export function useLoadedVault(): VaultView {
  useEffect(() => void loadVault(), []);
  return useVault();
}

type Verified = { ok: boolean; cancelled?: boolean; unavailable?: boolean };
let verifiedAt = 0;

/** Touch ID for `reason`, good for Auto lock's time unless `fresh`; true when the user passed (or has no Touch ID). */
export async function unlockVault(reason: string, fresh = false): Promise<boolean> {
  const lock = VAULT_LOCK_MS[getSettings()?.vault_auto_lock ?? "1w"];
  if (!fresh && Date.now() - verifiedAt < lock) return true;
  const verify = (window.brigadier as unknown as { verifyIdentity?: (reason: string) => Promise<Verified> }).verifyIdentity;
  const answer = verify ? await verify(reason) : { ok: true };
  if (answer.ok) verifiedAt = Date.now();
  return answer.ok;
}

/** Enter belongs to the focused control here, not to the step. A checkbox takes only Space. */
const OWN_ENTER = "button:not([role=checkbox]), a, input:not([type=checkbox]), textarea, select, [role=radio], [role=combobox], [role=listbox], [role=option]";

/**
 * DialogContent's props for a step dialog whose Enter presses its Primary. `data-own-enter` keeps onboarding's footer
 * from taking Enter while it's open.
 */
export function enterPressesPrimary(slot: string) {
  return {
    "data-slot": slot,
    "data-own-enter": "",
    initialFocus: () => document.querySelector<HTMLElement>(`[data-slot=${slot}]`),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing || (event.target as Element).closest(OWN_ENTER)) return;
      event.preventDefault();
      event.currentTarget.querySelector<HTMLButtonElement>("[data-primary]:enabled")?.click();
    },
  };
}

/** The step's main button, which Enter presses. */
export function Primary({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button data-primary {...props}>
      {children}
      <Kbd>↵</Kbd>
    </Button>
  );
}

/** The vault's mark: a key on a raised tile. */
function VaultMark({ className = "size-16" }: { className?: string }) {
  return (
    <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-surface border border-divider bg-fill text-foreground shadow-material", className)}>
      <Key className="size-1/2" />
    </span>
  );
}

/** Apple Passwords' own app icon from this Mac, or the vault's key where there's none. */
export function ApplePasswordsIcon({ className = "size-8" }: { className?: string }) {
  const [icon, setIcon] = useState<string | null>(null);
  useEffect(() => {
    if (window.brigadier?.platform !== "darwin") return;
    void (window.brigadierShell.browserImport("icon", { path: "/System/Applications/Passwords.app" }) as Promise<string | null>).then(setIcon, () => {});
  }, []);
  return icon ? <img src={icon} alt="" aria-hidden className={cx("shrink-0 object-contain", className)} /> : <VaultMark className={className} />;
}

/** Site grants & fill history: the live site grants to revoke, and what agents filled lately. */
export function AgentAccessDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { grants, activity } = useVault();
  const [revoking, setRevoking] = useState<string | null>(null);
  const now = Date.now();
  const revoke = (key: string, args: string[]) => {
    if (revoking) return;
    setRevoking(key);
    void run(["browser", "-", "credentials", ...args])
      .then(loadVault, (cause: unknown) => showToast(errorText(cause), { tone: "error" }))
      .finally(() => setRevoking(null));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent frame="max-w-import-dialog gap-5 p-6" showCloseButton={false} {...enterPressesPrimary("vault-access")}>
        <DialogHeader>
          <DialogTitle>Site grants & fill history</DialogTitle>
          <DialogDescription>Agents fill your saved logins by reference and never see them.</DialogDescription>
        </DialogHeader>
        {grants.length === 0 && activity.length === 0 && (
          <SettingsCard>
            <EmptyState variant="centered" icon={Key} title="Nothing yet" detail="Site grants and agent fills show here." />
          </SettingsCard>
        )}
        {grants.length > 0 && (
          <SettingsCard>
            <div className="flex items-center gap-3 px-4 py-3">
              <RowText title="Site grants" line="Each ends after 30 days unused" />
              <Button variant="ghost" size="sm" disabled={revoking !== null} onClick={() => revoke("all", ["revoke-all"])}>
                {revoking === "all" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                Revoke all
              </Button>
            </div>
            {grants.map((grant) => (
              <div key={grant.id} className="flex items-center gap-3 px-4 py-3">
                <RowText title={grant.label} line={`On ${grant.site} · used ${ago(grant.lastUsedMs, now)}`} truncate />
                <Button variant="soft" size="sm" disabled={revoking !== null} onClick={() => revoke(grant.id, ["revoke", grant.id])}>
                  {revoking === grant.id && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                  Revoke
                </Button>
              </div>
            ))}
          </SettingsCard>
        )}
        {activity.length > 0 && (
          <SettingsCard>
            {activity.slice(0, 6).map((entry, index) => (
              <div key={`${entry.atMs}-${index}`} className="flex items-center gap-3 px-4 py-3">
                <RowText title={`${entry.outcome === "filled" ? "Filled" : "Denied"} ${entry.label}`} line={[entry.site, entry.agent].filter(Boolean).join(" · ")} truncate />
                <span className="shrink-0 text-xs text-quiet-foreground">{ago(entry.atMs, now)}</span>
              </div>
            ))}
          </SettingsCard>
        )}
        <DialogFooter>
          <Primary onClick={onClose}>Done</Primary>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
