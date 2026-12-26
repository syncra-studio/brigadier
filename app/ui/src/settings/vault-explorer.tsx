// Open Brigadier Vault: search and sort what's saved, and an item's page: copy its username, reveal or copy its
// secret and notes after Touch ID (crates/cli/src/browser/vault/cli.rs `reveal`), its live one-time code, edit and
// delete. Secrets are fetched only on a reveal or a copy and dropped when the item changes.
import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { RowText, SettingsCard } from "../components/settings-card";
import { Textarea } from "../components/textarea";
import { showToast } from "../components/toast";
import { cx } from "../components/cx";
import { Eye, EyeOff, Key, Pencil, Plus, Search, Spinner, Trash } from "../icons";
import { CreditCard, Lock, MapPin } from "../icons/browser";
import { errorText, run } from "../onboarding/api";
import { ago } from "../panel/words";
import { loadVault, unlockVault, useLoadedVault, type VaultItem, type VaultPasskey } from "./vault-modals";
import { type Details, expiryOf, Field, grouped, hiddenNumber, isAddress, WalletForm, WalletRows } from "./vault-wallet";

type Tab = "all" | "login" | "passkey" | "secret" | "card" | "address";
const TABS = [
  { value: "all", label: "All" },
  { value: "login", label: "Logins" },
  { value: "passkey", label: "Passkeys" },
  { value: "secret", label: "Secrets" },
  { value: "card", label: "Cards" },
  { value: "address", label: "Addresses" },
] as const;
const KINDS = [
  { value: "login", label: "Website login" },
  { value: "secret", label: "API key or secret" },
  { value: "card", label: "Payment card (asks, except in Full access)" },
  { value: "address", label: "Address (asks, except in Full access)" },
] as const;

type Revealed = { secret: string; notes: string; otpauth: string; details: Details };
type Code = { code: string; remaining: number; period: number };

/** The item's one-time code, fetched again as each period ends. */
function useTotp(id: string, on: boolean): Code | null {
  const [code, setCode] = useState<Code | null>(null);
  useEffect(() => {
    if (!on) return setCode(null);
    let timer: ReturnType<typeof setTimeout>;
    let live = true;
    const tick = () =>
      void run(["browser", "-", "credentials", "totp", id]).then(
        (reply) => {
          if (!live) return;
          setCode(reply as Code);
          timer = setTimeout(tick, Math.max(1, reply.remaining ?? 30) * 1000);
        },
        () => live && setCode(null),
      );
    tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, on]);
  return code;
}

function Detail({ item, onEdit }: { item: VaultItem; onEdit: () => void }) {
  const [shown, setShown] = useState<Revealed | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState<"edit" | "reveal" | "copy" | "code" | null>(null);
  const code = useTotp(item.id, item.hasTotp && unlocked);
  useEffect(() => {
    setShown(null);
    setUnlocked(false);
    setDeleting(false);
    setBusy(null);
  }, [item.id]);
  const reveal = async (which: "reveal" | "copy" | "code"): Promise<Revealed | null> => {
    if (busy) return null;
    setBusy(which);
    try {
      if (!(await unlockVault(`show ${item.label}`))) return null;
      setUnlocked(true);
      return (await run(["browser", "-", "credentials", "reveal", item.id]).catch((cause: unknown) => {
        showToast(errorText(cause), { tone: "error" });
        return null;
      })) as Revealed | null;
    } finally {
      setBusy(null);
    }
  };
  const edit = async () => {
    if (busy) return;
    setBusy("edit");
    try {
      if (await unlockVault(`edit ${item.label}`)) onEdit();
    } finally {
      setBusy(null);
    }
  };
  const copySecret = async () => {
    const got = shown ?? (await reveal("copy"));
    if (got) void navigator.clipboard.writeText(got.secret).then(() => showToast(`Copied ${item.kind === "login" ? "password" : item.kind === "card" ? "card number" : "secret"}`, { id: "copied" }));
  };
  const remove = async () => {
    setRemoving(true);
    try {
      await run(["browser", "-", "credentials", "delete", item.id]);
      await loadVault();
      showToast(`Deleted ${item.label}`);
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
    } finally {
      setRemoving(false);
      setDeleting(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <div className="flex items-start gap-3">
        <RowText title={<span className="text-base">{item.label}</span>} line={[item.site, item.source].filter(Boolean).join(" · ")} />
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void edit()}>
          {busy === "edit" ? <Spinner aria-hidden className="size-icon-sm animate-spin motion-reduce:animate-none" /> : <Pencil className="size-icon-sm" />}
          Edit
        </Button>
      </div>
      <SettingsCard>
        {item.origin && (
          <Field label="Website">
            <span className="truncate">{item.origin}</span>
          </Field>
        )}
        {item.username && (
          <Field label="Username">
            <span className="min-w-0 flex-1 truncate">{item.username}</span>
            <CopyButton text={item.username} tooltip="Copy username" />
          </Field>
        )}
        {item.kind !== "address" && (
          <Field label={item.kind === "login" ? "Password" : item.kind === "card" ? "Card number" : "Secret"}>
            <span className="min-w-0 flex-1 truncate font-mono">{shown ? (item.kind === "card" ? grouped(shown.secret) : shown.secret) : item.kind === "card" ? hiddenNumber(item) : "••••••••••••"}</span>
            <Button variant="ghost" size="icon-sm" disabled={busy !== null} aria-label={shown ? "Hide" : "Reveal"} onClick={() => void (shown ? setShown(null) : reveal("reveal").then(setShown))}>
              {busy === "reveal" ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void copySecret()}>
              {busy === "copy" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Copy
            </Button>
          </Field>
        )}
        {(item.kind === "card" || item.kind === "address") && <WalletRows item={item} revealed={shown?.details ?? null} />}
        {item.hasTotp && (
          <Field label="One-time code">
            {code ? (
              <>
                <span className="min-w-0 flex-1 font-mono text-base tracking-widest">{code.code}</span>
                <span className="text-xs text-quiet-foreground tabular-nums">{code.remaining}s</span>
                <CopyButton text={code.code} tooltip="Copy code" />
              </>
            ) : (
              <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void reveal("code").then((got) => got && setShown(got))}>
                {busy === "code" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                Show code
              </Button>
            )}
          </Field>
        )}
        {shown?.notes && (
          <Field label="Notes">
            <span className="whitespace-pre-wrap">{shown.notes}</span>
          </Field>
        )}
      </SettingsCard>
      <div className="mt-auto flex justify-end">
        <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDeleting(true)}>
          <Trash className="size-icon-sm" />
          Delete
        </Button>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${item.label}?`}
        description="It's removed from Brigadier Vault, and agents can no longer fill it. This can't be undone."
        confirm="Delete"
        destructive
        busy={removing}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

/** A passkey's page: whose it is, and Delete. Its key is never shown, nor copied out. */
function PasskeyDetail({ passkey }: { passkey: VaultPasskey }) {
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const now = Date.now();
  const remove = async () => {
    setRemoving(true);
    try {
      await run(["browser", "-", "credentials", "passkey-delete", passkey.id]);
      await loadVault();
      showToast(`Deleted the passkey for ${passkey.rpId}`);
    } catch (cause: unknown) {
      showToast(errorText(cause), { tone: "error" });
      setRemoving(false);
      setDeleting(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <div className="flex">
        <RowText title={<span className="text-base">{passkey.rpName || passkey.rpId}</span>} line="Passkey" />
      </div>
      <SettingsCard>
        <Field label="Website">
          <span className="truncate">{passkey.rpId}</span>
        </Field>
        {passkey.userName && (
          <Field label="Username">
            <span className="min-w-0 flex-1 truncate">{passkey.userName}</span>
            <CopyButton text={passkey.userName} tooltip="Copy username" />
          </Field>
        )}
        {passkey.userDisplayName && passkey.userDisplayName !== passkey.userName && (
          <Field label="Name">
            <span className="truncate">{passkey.userDisplayName}</span>
          </Field>
        )}
        <Field label="Created">{ago(passkey.createdAtMs, now)}</Field>
        <Field label="Last used">{ago(passkey.lastUsedMs, now)}</Field>
      </SettingsCard>
      <div className="mt-auto flex justify-end">
        <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDeleting(true)}>
          <Trash className="size-icon-sm" />
          Delete
        </Button>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete the passkey for ${passkey.rpId}?`}
        description="You can no longer sign in with it, so make sure you have another way into this account. This can't be undone."
        confirm="Delete"
        destructive
        busy={removing}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

type Draft = { kind: VaultItem["kind"]; label: string; origin: string; username: string; secret: string; notes: string; otpauth: string; details: Details };

function Form({ item, onDone }: { item: VaultItem | null; onDone: (id: string | null) => void }) {
  const [draft, setDraft] = useState<Draft>({ kind: item?.kind ?? "login", label: item?.label ?? "", origin: item?.origin ?? "", username: item?.username ?? "", secret: "", notes: "", otpauth: "", details: item?.details ?? {} });
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  // Editing starts from the saved notes, code key and security code, which only a reveal reads.
  useEffect(() => {
    if (item) void run(["browser", "-", "credentials", "reveal", item.id]).then((r) => setDraft((d) => ({ ...d, notes: r.notes ?? "", otpauth: r.otpauth ?? "", details: r.details ?? d.details })), () => {});
  }, [item]);
  const set = (key: Exclude<keyof Draft, "kind" | "details">) => (event: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: event.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      const reply = item
        ? await run(["browser", "-", "credentials", "edit", item.id, JSON.stringify(draft)])
        : await run(["browser", "-", "credentials", "save", JSON.stringify({ ...draft, source: "Brigadier" })]);
      await loadVault();
      showToast(item ? "Saved changes" : "Saved to Brigadier Vault");
      onDone(reply.item?.id ?? null);
    } catch (cause: unknown) {
      showToast(errorText(cause) || "Couldn't save.", { tone: "error" });
    } finally {
      setSaving(false);
    }
  };
  const login = draft.kind === "login";
  const card = draft.kind === "card";
  const address = draft.kind === "address";
  // An address has no secret, so a saved one stays an address and nothing else becomes one.
  const kinds = item ? KINDS.filter(({ value }) => value !== "address") : KINDS;
  const secretName = login ? "Password" : card ? "Card number" : "Secret value";
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto">
      {!(item && address) && <Select label="Kind" value={draft.kind} options={kinds} onChange={(kind) => setDraft((d) => ({ ...d, kind }))} />}
      <Input value={draft.label} onChange={set("label")} placeholder={login || card || address ? "Name (optional)" : "Name, like Staging API key"} aria-label="Name" />
      {login && (
        <>
          <Input value={draft.origin} onChange={set("origin")} placeholder="Website, like https://github.com" aria-label="Website" />
          <Input value={draft.username} onChange={set("username")} placeholder="Username or email" aria-label="Username or email" autoComplete="off" />
        </>
      )}
      {!address && (
        <div className="flex items-center gap-1.5">
          <Input
            type={shown ? "text" : "password"}
            value={draft.secret}
            onChange={set("secret")}
            placeholder={item ? "Leave empty to keep the saved one" : secretName}
            aria-label={secretName}
            autoComplete="new-password"
            className="flex-1"
          />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={shown ? "Hide" : "Show"} onClick={() => setShown((v) => !v)}>
            {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </Button>
        </div>
      )}
      {(card || address) && <WalletForm kind={card ? "card" : "address"} details={draft.details} shown={shown} onChange={(details) => setDraft((d) => ({ ...d, details }))} />}
      {login && <Input value={draft.otpauth} onChange={set("otpauth")} placeholder="Two-factor key: otpauth:// link or setup key (optional)" aria-label="Two-factor key" autoComplete="off" />}
      <Textarea value={draft.notes} onChange={set("notes")} placeholder="Notes (optional)" aria-label="Notes" rows={3} />
      <DialogFooter className="mt-auto">
        <Button variant="ghost" onClick={() => onDone(item?.id ?? null)}>
          Cancel
        </Button>
        <Button disabled={saving || (address ? !isAddress(draft.details) : !item && !draft.secret)} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </div>
  );
}

const ICONS: Partial<Record<VaultItem["kind"], typeof Lock>> = { card: CreditCard, address: MapPin };
function lineOf({ kind, username, site, details }: VaultItem): string {
  if (kind === "card") return expiryOf(details) ? `Expires ${expiryOf(details)}` : "Payment card";
  if (kind === "address") return details?.["street-address"]?.split("\n")[0] ?? "Address";
  return username || site || kind;
}

/** The whole vault: search, kinds, the list, and the picked item's page or its form. */
export function VaultExplorerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { items, passkeys, loaded, error } = useLoadedVault();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  useEffect(() => {
    if (open) void loadVault();
  }, [open]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => (tab === "all" || i.kind === tab) && words.every((w) => `${i.label} ${i.site} ${i.username}`.toLowerCase().includes(w)));
  const shownPasskeys = passkeys.filter((p) => (tab === "all" || tab === "passkey") && words.every((w) => `${p.rpName} ${p.rpId} ${p.userName} ${p.userDisplayName} passkey`.toLowerCase().includes(w)));
  const empty = items.length + passkeys.length === 0;
  const passkey = editing ? null : (passkeys.find((p) => p.id === picked) ?? (shown.length === 0 && !items.some((i) => i.id === picked) ? shownPasskeys[0] : null) ?? null);
  const item = passkey ? null : (items.find((i) => i.id === picked) ?? (editing ? null : shown[0]) ?? null);
  const rows = [
    ...shown.map((i) => ({ id: i.id, Icon: ICONS[i.kind] ?? Lock, title: i.label, line: lineOf(i) })),
    ...shownPasskeys.map((p) => ({ id: p.id, Icon: Key, title: p.rpName || p.rpId, line: p.userName || p.userDisplayName || p.rpId })),
  ];
  const current = item?.id ?? passkey?.id;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent frame="max-w-wide-dialog gap-4 p-6" showCloseButton={false}>
        <div className="flex items-center gap-3">
          <DialogTitle className="me-auto text-lg">Brigadier Vault</DialogTitle>
          <Button variant="soft" size="sm" onClick={() => setEditing("new")}>
            <Plus className="size-icon-sm" />
            Add
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative flex-1">
            <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-icon-sm -translate-y-1/2 text-quiet-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search the vault" className="ps-8" />
          </div>
          <Segmented<Tab> label="Kind" value={tab} options={TABS} onChange={setTab} className="shrink-0" />
        </div>
        <ErrorLine error={error} />
        <div className="flex h-96 gap-4">
          <SettingsCard split={false} className="w-64 shrink-0 overflow-y-auto">
            {loaded && rows.length === 0 && <EmptyState variant="card" title={empty ? "Nothing saved yet" : "Nothing matches"} />}
            {rows.map(({ id, Icon, title, line }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setPicked(id);
                  setEditing(null);
                }}
                className={cx("flex cursor-pointer items-center gap-3 px-3 py-2.5 text-start not-last:border-b not-last:border-divider", id === current && !editing ? "bg-fill-active" : "hover:bg-fill-hover")}
              >
                <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle text-quiet-foreground">
                  <Icon className="size-icon-sm" />
                </span>
                <RowText title={title} line={line} truncate />
              </button>
            ))}
          </SettingsCard>
          {editing ? (
            <Form
              key={editing === "edit" ? item?.id : "new"}
              item={editing === "edit" ? item : null}
              onDone={(id) => {
                setEditing(null);
                if (id) setPicked(id);
              }}
            />
          ) : item ? (
            <Detail item={item} onEdit={() => setEditing("edit")} />
          ) : passkey ? (
            <PasskeyDetail key={passkey.id} passkey={passkey} />
          ) : (
            <EmptyState variant="centered" icon={Lock} title="Nothing picked" detail={empty ? "Import a browser or a password manager, or add an item." : "Choose an item, or add one."} className="flex-1" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
