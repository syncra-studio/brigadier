// The address bar's key: the user's own saved logins for the page, filled by main's privileged fill (main's
// browser/browserFillSecret.ts), which also keeps the password out of every later snapshot an agent sees.
import { useEffect, useMemo, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowText } from "../components/settings-card";
import { showToast } from "../components/toast";
import { ArrowUpRight, Key } from "../icons";
import { errorText, run } from "../onboarding/api";
import { useSettings } from "../settings/api";
import { openVaultSettings } from "../settings/browser-parts";
import { unlockVault, useVault, type VaultItem } from "../settings/vault-modals";
import { guestOf } from "./layer";

/** Pages autofill is offered on without HTTPS: this computer's own. */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const seen = new Map<string, VaultItem[]>();

/** The address bar's autofill key for tab `id` showing `url`; nothing when no saved login matches. */
export function BrowserAutofillButton({ id, url }: { id: string; url: string }) {
  const settings = useSettings().value;
  const [open, setOpen] = useState(false);
  const page = useMemo(() => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed : null;
    } catch {
      return null;
    }
  }, [url]);
  const vaultCount = useVault().items.length;
  const secure = page?.protocol === "https:" || LOCAL.test(page?.hostname ?? "") || settings?.vault_allow_insecure === true;
  const enabled = settings?.vault_enabled !== false && settings?.vault_autofill !== false;
  const origin = page && enabled && secure ? page.origin : "";
  const [logins, setLogins] = useState<VaultItem[]>([]);
  useEffect(() => {
    setLogins(seen.get(origin) ?? []);
    if (!origin) return;
    let live = true;
    const timer = setTimeout(() => {
      void run(["browser", "-", "credentials", "for-origin", origin]).then(
        (reply) => {
          seen.set(origin, reply.items ?? []);
          if (live) setLogins(reply.items ?? []);
        },
        () => {},
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [origin, vaultCount]);
  if (!origin || logins.length === 0) return null;

  const fill = async (item: VaultItem) => {
    setOpen(false);
    try {
      const got = await run(["browser", "-", "credentials", "user-fill", item.id]);
      const done = (await window.brigadierShell.agent({
        call: "fillSecret",
        guest: guestOf(id),
        field: got.username ? "both" : "password",
        username: got.username ?? "",
        value: got.secret ?? "",
        submit: settings?.vault_auto_submit === true,
      })) as { done?: boolean; error?: string } | null;
      if (!done?.done) throw new Error(done?.error ?? "No sign-in field on this page.");
      showToast(`Filled ${item.username || item.label}`);
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    }
  };
  const copyCode = async (item: VaultItem) => {
    if (!(await unlockVault(`copy the one-time code for ${item.label}`))) return;
    try {
      const reply = await run(["browser", "-", "credentials", "totp", item.id]);
      await navigator.clipboard.writeText(reply.code);
      showToast(`Copied the code, good for ${reply.remaining}s`, { id: "copied" });
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<TooltipIconButton tooltip="Fill a saved login" dot="bg-toggle-on" />}>
        <Key aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col">
        <span className="px-2.5 pt-1.5 pb-1 text-xs text-quiet-foreground">Saved for {page?.hostname}</span>
        {logins.map((item) => (
          <div key={item.id} className="flex items-center gap-1 rounded-menu-item hover:bg-fill-hover">
            <button type="button" onClick={() => void fill(item)} className="flex min-w-0 flex-1 cursor-pointer items-center px-2.5 py-1.5 text-start">
              <RowText title={item.username || item.label} line={item.username ? item.label : undefined} truncate />
            </button>
            {item.hasTotp && (
              <TooltipIconButton tooltip="Copy one-time code" onClick={() => void copyCode(item)}>
                <span className="text-2xs font-medium">123</span>
              </TooltipIconButton>
            )}
          </div>
        ))}
        <span aria-hidden className="mx-2.5 my-1 border-t border-divider" />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            openVaultSettings("explorer");
          }}
          className="flex cursor-pointer items-center justify-between gap-2 rounded-menu-item px-2.5 py-1.5 text-start text-sm hover:bg-fill-hover"
        >
          Open Brigadier Vault
          <ArrowUpRight aria-hidden className="size-icon-sm text-quiet-foreground" />
        </button>
      </PopoverContent>
    </Popover>
  );
}
