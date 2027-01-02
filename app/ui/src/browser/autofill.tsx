// The address bar's key: the user's own saved logins for the page, and their addresses and cards where it has a form for
// one, filled by main's privileged fill (main's browser/browserFillSecret.ts), which also keeps the password and the
// card's number and code out of every later snapshot an agent sees.
import { useEffect, useMemo, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowText } from "../components/settings-card";
import { showToast } from "../components/toast";
import { ArrowUpRight, Key } from "../icons";
import { errorText, run } from "../onboarding/api";
import { useSettings } from "../settings/api";
import { openVaultSettings } from "../settings/browser-parts";
import { lineOf } from "../settings/vault-wallet";
import { loadVault, unlockVault, useVault, type VaultItem } from "../settings/vault-modals";
import { isLocalHost } from "./address";
import { guestOf } from "./layer";
import { type Taken, useTaken } from "./login-offers";
import { useBrowserPage } from "./pages";
import { userUsed } from "./pause";

/** Each origin's logins, as of one load of the vault: any later load asks again. */
const seen = new Map<string, { vault: VaultItem[]; items: VaultItem[] }>();
const MAX_SEEN = 128;
const NOTHING: readonly Taken[] = [];
const HEADINGS = { address: "Addresses", card: "Payment cards" };

/** The address bar's autofill key for tab `id` showing `url`; nothing when nothing saved goes in a box the page has. */
export function BrowserAutofillButton({ id, url, active, onBeforeSettings }: { id: string; url: string; active: boolean; /** Before it opens Settings, on the Vault. */ onBeforeSettings?: () => void }) {
  const settings = useSettings().value;
  const [open, setOpen] = useState(false);
  const taken = useTaken();
  // A page has no guest to ask for until it's ready.
  const ready = useBrowserPage(id)?.ready;
  const page = useMemo(() => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed : null;
    } catch {
      return null;
    }
  }, [url]);
  const { items: vault, loaded } = useVault();
  const secure = page?.protocol === "https:" || isLocalHost(page?.hostname ?? "") || settings?.vault_allow_insecure === true;
  const enabled = settings?.vault_enabled !== false && settings?.vault_autofill !== false;
  const origin = page && enabled && secure ? page.origin : "";
  const [logins, setLogins] = useState<VaultItem[]>([]);
  useEffect(() => {
    if (!origin) {
      setLogins([]);
      return;
    }
    const cached = seen.get(origin);
    if (cached && cached.vault === vault) {
      setLogins(cached.items);
      return;
    }
    if (!active) return;
    setLogins([]);
    let live = true;
    const timer = setTimeout(() => {
      void run(["browser", "-", "credentials", "for-origin", origin]).then(
        (reply) => {
          const items = (reply.items ?? []) as VaultItem[];
          if (seen.size >= MAX_SEEN) seen.delete(seen.keys().next().value as string);
          seen.set(origin, { vault, items });
          if (live) setLogins(items);
        },
        (cause: unknown) => console.error("Couldn't read saved logins for this page", cause),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [origin, vault, active]);
  const takes = (origin && ready && taken.get(guestOf(id))) || NOTHING;
  const wallet = takes.includes("address") || takes.includes("card");
  useEffect(() => {
    if (wallet && active && !loaded) void loadVault();
  }, [wallet, active, loaded]);
  // Never a card on a page that isn't secure, whatever the setting says of logins; main holds to it too.
  const pays = page?.protocol === "https:" || isLocalHost(page?.hostname ?? "");
  const offered = [
    { heading: `Saved for ${page?.hostname}`, items: takes.includes("login") ? logins : [] },
    ...(["address", "card"] as const).map((kind) => ({ heading: HEADINGS[kind], items: takes.includes(kind) && (kind === "address" || pays) ? vault.filter((item) => item.kind === kind) : [] })),
  ].filter(({ items }) => items.length > 0);
  if (offered.length === 0) return null;

  /** The page's frames, which the vault says it may fill or not. */
  const frames = () => window.brigadierShell.agent({ call: "origins", guest: guestOf(id) }) as Promise<string[]>;
  const fillPage = async (origins: string[], field: "both" | "password" | "totp" | "form", value: string, username = "", values = {}) =>
    (await window.brigadierShell.agent({
      call: "fillSecret",
      guest: guestOf(id),
      field,
      username,
      value,
      values,
      origins,
      submit: settings?.vault_auto_submit === true,
    })) as { done?: boolean; partial?: "username"; error?: string } | null;
  const fill = async (item: VaultItem) => {
    setOpen(false);
    userUsed(id);
    try {
      const got = await run(["browser", "-", "credentials", "user-fill", item.id, ...(await frames())]);
      const done = item.kind === "address" || item.kind === "card"
        ? await fillPage(got.origins, "form", "", "", { ...got.details, ...(item.kind === "card" && { "cc-number": got.secret }) })
        : await fillPage(got.origins, got.username ? "both" : "password", got.secret ?? "", got.username ?? "");
      if (!done?.done) throw new Error(done?.error ?? "No sign-in field on this page.");
      showToast(done.partial ? "Filled the username. Fill again when the page asks for the password." : `Filled ${item.username || item.label}`);
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    }
  };
  /** The one-time code goes into the page; with no box for it there, it's copied. */
  const fillCode = async (item: VaultItem) => {
    setOpen(false);
    userUsed(id);
    const code = (...origins: string[]) => run(["browser", "-", "credentials", "totp", item.id, ...origins]);
    try {
      // A code that can't be read fails here, never as a page with no field for it.
      const { code: now, origins } = await code(...(await frames()));
      const done = await fillPage(origins, "totp", now).catch(() => null);
      if (done?.done) {
        showToast("Filled the one-time code");
        return;
      }
      if (!(await unlockVault(`copy the one-time code for ${item.label}`))) return;
      const reply = await code();
      await navigator.clipboard.writeText(reply.code);
      showToast(`No code field on this page. Copied the code, good for ${reply.remaining}s`, { id: "copied" });
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<TooltipIconButton tooltip={takes.includes("login") && !wallet ? "Fill a saved login" : "Fill from Brigadier Vault"} size="icon-md" className="shrink-0 rounded-capsule" />}>
        <Key aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col rounded-menu p-1">
        {offered.map(({ heading, items }) => (
          <div key={heading} role="group" aria-label={heading} className="flex flex-col">
            <span aria-hidden className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">{heading}</span>
            {items.map((item) => (
              <div key={item.id} className="flex items-center gap-1 rounded-menu-item hover:bg-fill">
                <button type="button" onClick={() => void fill(item)} className="flex min-w-0 flex-1 cursor-pointer items-center px-2.5 py-1.5 text-start">
                  <RowText title={item.username || item.label} line={item.kind === "login" ? (item.username ? item.label : undefined) : lineOf(item)} truncate />
                </button>
                {item.hasTotp && (
                  <TooltipIconButton tooltip="Fill one-time code" onClick={() => void fillCode(item)}>
                    <span className="text-2xs font-medium">123</span>
                  </TooltipIconButton>
                )}
              </div>
            ))}
          </div>
        ))}
        <span aria-hidden className="mx-2 my-1 h-px bg-border" />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onBeforeSettings?.();
            openVaultSettings("explorer");
          }}
          className="flex cursor-pointer items-center justify-between gap-2 rounded-menu-item px-2.5 py-1.5 text-start text-label hover:bg-fill"
        >
          Open Brigadier Vault
          <ArrowUpRight aria-hidden className="size-icon-sm text-muted-foreground" />
        </button>
      </PopoverContent>
    </Popover>
  );
}
