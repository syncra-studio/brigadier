// Brigadier Vault's shared parts: its view from Rust (crates/cli/src/browser/vault), the Touch ID gate Auto lock
// times, the import flow's dialog craft (centred mark, no corner ✕, ↵ on the main button), and its smaller dialogs:
// Set up, Connect Apple Passwords and Agent access.
import { type ComponentProps, type ReactNode, useEffect, useMemo, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { Kbd } from "../components/kbd";
import { Radio, RadioGroup } from "../components/radio";
import { RowText, SettingsCard } from "../components/settings-card";
import { showToast } from "../components/toast";
import { Key } from "../icons";
import { errorText, run, store } from "../onboarding/api";
import { ago } from "../panel/words";
import { VAULT_AGENT_ACCESS, VAULT_LOCK_MS } from "../../../shared/settings";
import { getSettings, setSetting, useSettings } from "./api";

export type VaultItem = {
  id: string;
  kind: "login" | "secret" | "card" | "note";
  label: string;
  origin: string;
  site: string;
  username: string;
  hasTotp: boolean;
  source: string;
  updatedAtMs: number;
};
type Grant = { id: string; itemId: string; label: string; site: string; lastUsedMs: number };
type Activity = { atMs: number; agent: string; label: string; site: string; outcome: string };
type VaultView = { items: VaultItem[]; grants: Grant[]; activity: Activity[]; loaded: boolean; error?: string };

const vault = store<VaultView>({ items: [], grants: [], activity: [], loaded: false });
export const useVault = vault.use;

export function loadVault(): Promise<void> {
  return run(["browser", "-", "credentials", "view"]).then(
    (reply) => vault.set({ items: reply.items ?? [], grants: reply.grants ?? [], activity: reply.activity ?? [], loaded: true }),
    (cause: unknown) => vault.set({ ...vault.get(), loaded: true, error: errorText(cause) }),
  );
}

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

/** A vault dialog: the import flow's spacious card, Enter pressing its main button. */
export function VaultDialog({ open, onClose, frame = "max-w-import-dialog gap-6 p-8", children }: { open: boolean; onClose: () => void; frame?: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-slot="vault-dialog"
        frame={frame}
        showCloseButton={false}
        initialFocus={() => document.querySelector<HTMLElement>("[data-slot=vault-dialog]")}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || (event.target as Element).closest("button, a, input, textarea, [role=radio], [role=combobox]")) return;
          event.preventDefault();
          event.currentTarget.querySelector<HTMLButtonElement>("[data-vault-primary]:enabled")?.click();
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** The step's main button, which Enter presses. */
export function Primary({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button data-vault-primary {...props}>
      {children}
      <Kbd>↵</Kbd>
    </Button>
  );
}

/** The vault's mark: a key on a raised tile. */
export function VaultMark({ className = "size-16" }: { className?: string }) {
  return (
    <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-surface border border-divider bg-fill text-foreground shadow-material", className)}>
      <Key className="size-1/2" />
    </span>
  );
}

/** A dialog step's heading: its mark centred over the title and line. */
export function VaultHeader({ mark, title, description }: { mark?: ReactNode; title: string; description?: string }) {
  return (
    <DialogHeader className="items-center pt-2 text-center">
      {mark && <span className="mb-3">{mark}</span>}
      <DialogTitle className="text-xl">{title}</DialogTitle>
      {description && <DialogDescription className="max-w-card-narrow text-balance">{description}</DialogDescription>}
    </DialogHeader>
  );
}

const CIPHER = "abcdefghijklmnopqrstuvwxyz0123456789+/=#$%&*<>[]{}|~";

/** Set up Brigadier Vault: a band of ciphertext behind the mark, Touch ID on Create. */
export function SetupVaultDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [busy, setBusy] = useState(false);
  const noise = useMemo(() => Array.from(crypto.getRandomValues(new Uint8Array(1400)), (n) => CIPHER[n % CIPHER.length]).join(""), []);
  const create = async () => {
    setBusy(true);
    try {
      if (!(await unlockVault("set up Brigadier Vault", true))) return;
      await setSetting("vault_setup_done", true);
      onCreated();
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <VaultDialog open={open} onClose={onClose} frame="max-w-import-dialog gap-0 overflow-hidden p-0">
      <div aria-hidden className="relative flex h-48 items-center justify-center overflow-hidden border-b border-divider bg-background">
        <p className="absolute inset-0 font-mono text-2xs leading-tight break-all text-faint-foreground select-none">{noise}</p>
        <VaultMark className="relative size-24" />
      </div>
      <div className="flex flex-col gap-8 p-8">
        <VaultHeader title="Set up Brigadier Vault" description="Brigadier Vault encrypts your passwords, cards, and signed-in websites." />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Primary disabled={busy} onClick={() => void create()}>
            Create
          </Primary>
        </DialogFooter>
      </div>
    </VaultDialog>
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

/** Connect Apple Passwords: tasks pause until the user unlocks it; then an offer to import its passwords too. */
export function ConnectApplePasswordsDialog({ open, onClose, onImport }: { open: boolean; onClose: () => void; onImport: () => void }) {
  const connected = useSettings().value?.apple_passwords_mode === "pause-to-unlock";
  const [step, setStep] = useState<"choose" | "done">("choose");
  useEffect(() => void (open && setStep("choose")), [open]);
  const connect = () => {
    void setSetting("apple_passwords_mode", "pause-to-unlock").then(() => setStep("done"), (cause: unknown) => showToast(errorText(cause), { tone: "error" }));
  };
  const disconnect = () => {
    void setSetting("apple_passwords_mode", "off").then(onClose, (cause: unknown) => showToast(errorText(cause), { tone: "error" }));
  };
  return (
    <VaultDialog open={open} onClose={onClose}>
      {step === "choose" ? (
        <>
          <VaultHeader mark={<ApplePasswordsIcon className="size-14" />} title="Connect Apple Passwords" description="When Apple Passwords is locked, should Brigadier unlock it for you?" />
          <RadioGroup value="pause-to-unlock" aria-label="When Apple Passwords is locked" className="mx-auto w-full max-w-card-narrow py-6">
            <label className="flex cursor-pointer items-center gap-4 rounded-settings border border-divider bg-fill-subtle px-4 py-3.5">
              <RowText title="I'll unlock it myself" line="Tasks pause until you unlock Apple Passwords" />
              <Radio value="pause-to-unlock" />
            </label>
          </RadioGroup>
          <DialogFooter>
            {connected && (
              <Button variant="ghost" className="me-auto text-destructive" onClick={disconnect}>
                Disconnect
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Back
            </Button>
            <Primary onClick={connect}>Next</Primary>
          </DialogFooter>
        </>
      ) : (
        <>
          <VaultHeader
            mark={<ApplePasswordsIcon className="size-14" />}
            title="Apple Passwords is connected"
            description="Bring your Apple Passwords into Brigadier Vault too, so agents can fill them without waiting for you."
          />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Not now
            </Button>
            <Primary onClick={onImport}>Import passwords</Primary>
          </DialogFooter>
        </>
      )}
    </VaultDialog>
  );
}

/** Agent access: the policy, the live site grants to revoke, and what agents filled lately. */
export function AgentAccessDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const policy = useSettings().value?.vault_agent_access ?? "grants";
  const { grants, activity } = useVault();
  const now = Date.now();
  const revoke = (args: string[]) => void run(["browser", "-", "credentials", ...args]).then(loadVault, (cause: unknown) => showToast(errorText(cause), { tone: "error" }));
  return (
    <VaultDialog open={open} onClose={onClose}>
      <VaultHeader mark={<VaultMark />} title="Agent access" description="Agents fill your saved logins by reference and never see them. Choose when they may." />
      <RadioGroup
        value={policy}
        aria-label="Agent access"
        onValueChange={(next) => void setSetting("vault_agent_access", next as typeof policy).catch((cause: unknown) => showToast(errorText(cause), { tone: "error" }))}
      >
        <SettingsCard>
          {VAULT_AGENT_ACCESS.map((choice) => (
            <label key={choice.value} className="flex cursor-pointer items-center gap-4 px-4 py-3">
              <RowText title={choice.label} line={choice.hint} />
              <Radio value={choice.value} />
            </label>
          ))}
        </SettingsCard>
      </RadioGroup>
      {grants.length > 0 && (
        <SettingsCard>
          <div className="flex items-center justify-between px-4 py-2.5">
            <span className="text-xs font-medium text-quiet-foreground">Site grants, ending after 30 days unused</span>
            <Button variant="ghost" size="sm" onClick={() => revoke(["revoke-all"])}>
              Revoke all
            </Button>
          </div>
          {grants.map((grant) => (
            <div key={grant.id} className="flex items-center gap-3 px-4 py-2.5">
              <RowText title={grant.label} line={`On ${grant.site} · used ${ago(grant.lastUsedMs, now)}`} truncate />
              <Button variant="soft" size="sm" onClick={() => revoke(["revoke", grant.id])}>
                Revoke
              </Button>
            </div>
          ))}
        </SettingsCard>
      )}
      {activity.length > 0 && (
        <SettingsCard>
          <div className="px-4 py-2.5 text-xs font-medium text-quiet-foreground">Recent agent fills</div>
          {activity.slice(0, 6).map((entry, index) => (
            <div key={`${entry.atMs}-${index}`} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
              <span className="truncate">
                <span className="font-medium">{entry.outcome === "filled" ? "Filled" : "Denied"}</span> {entry.label}
                {entry.site ? ` on ${entry.site}` : ""} · {entry.agent}
              </span>
              <span className="shrink-0 text-quiet-foreground">{ago(entry.atMs, now)}</span>
            </div>
          ))}
        </SettingsCard>
      )}
      <DialogFooter>
        <Primary onClick={onClose}>Done</Primary>
      </DialogFooter>
    </VaultDialog>
  );
}
