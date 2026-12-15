// The app's half of a page's passkey request (main's browser/browserPasskeys.ts): which tab it is in, whether an agent
// holds that tab, and what the user chose. Rust's vault makes and uses its own passkeys; a phone's or a security key's
// go from main straight to the page.
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";
import { getSettings } from "../settings/api";
import { loadVault, type VaultPasskey } from "../settings/vault-modals";
import { unseenBy } from "./agent-load";
import { guestPage } from "./layer";

export type PasskeyWay = "vault" | "qr" | "usb";
type Failure = { name: string; message: string };
type Options = { rp?: { id?: string }; rpId?: string; user?: { name: string }; authenticatorSelection?: { authenticatorAttachment?: string } };
type Request = { create: boolean; origin: string; topOrigin?: string; options: Options };
type DeviceEvent = { event: "qr"; svg: string } | { event: "status"; status: string; message?: string } | ({ event: "error" } & Failure);
type Seen = { requestId: number } & ((Request & { from: number; touchId: boolean }) | { gone: true; message?: string } | { device: DeviceEvent; mode: PasskeyWay });

/** A page's request as its card shows it. */
export type PasskeyAsk = Request & {
  id: number;
  tab: string;
  touchId: boolean;
  /** The ways it can be answered here, the vault's first. */
  ways: PasskeyWay[];
  way: PasskeyWay;
  /** Why the vault isn't among them, where the user can't tell. */
  why?: string;
  /** The vault's passkeys for this site, on a sign-in. */
  passkeys: VaultPasskey[];
  /** The vault is asking for Touch ID or at work. */
  busy?: boolean;
  /** The phone's or the key's progress. */
  svg?: string;
  status?: string;
  message?: string;
  error?: Failure;
};

const WINDOWS = window.brigadier?.platform === "win32";
const NOT_ALLOWED = { name: "NotAllowedError", message: "The operation either timed out or was not allowed." };

/** The passkeys' part of the browser's door (main's preload.ts). */
const shell = window.brigadierShell as typeof window.brigadierShell & {
  passkeys(op: "verify", args: { requestId: number }): Promise<{ ok: boolean; verified: boolean }>;
  passkeys(op: "finish", args: { requestId: number; answer: { response?: unknown; error?: Failure; native?: true } }): Promise<boolean>;
  passkeys(op: "device" | "stop" | "pin", args: { requestId: number; mode?: PasskeyWay; pin?: string }): Promise<void>;
  onGuestPasskey(listener: (details: Seen) => void): void;
};

const asks = store<PasskeyAsk[]>([]);
export const usePasskeyAsk = (tab: string): PasskeyAsk | undefined => asks.use().find((ask) => ask.tab === tab);
const change = (id: number, next: Partial<PasskeyAsk>) => asks.set(asks.get().map((ask) => (ask.id === id ? { ...ask, ...next } : ask)));
const isOpen = (id: number) => asks.get().some((ask) => ask.id === id);

const finish = (requestId: number, answer: { response?: unknown; error?: Failure; native?: true }) => shell.passkeys("finish", { requestId, answer });
const refuse = (requestId: number) => finish(requestId, { error: NOT_ALLOWED });

/** Rust's answer, or its reason to turn the page down. */
async function vault(verb: "look" | "create" | "get", request: Request, more: object = {}): Promise<{ answer?: any; refused?: Failure }> {
  const { create, origin, topOrigin, options } = request;
  return run(["browser", "-", "credentials", `passkey-${verb}`, JSON.stringify({ create, origin, topOrigin, options, ...more })]);
}

/** Requests that ended while Rust was still looking: their cards never show. */
const early = new Set<number>();

async function asked(id: number, { from, touchId, ...request }: Request & { from: number; touchId: boolean }): Promise<void> {
  // None for a page an agent holds or keeps unseen: a passkey is only ever the user's own to give.
  const tab = guestPage(from)?.dataset.tab;
  if (!tab || unseenBy(tab)) return void (await refuse(id));
  const { create, origin, topOrigin, options } = request;
  const ways: PasskeyWay[] = WINDOWS ? [] : ["qr", "usb"];
  let passkeys: VaultPasskey[] = [];
  let why: string | undefined;
  if (getSettings()?.vault_enabled !== false) {
    const { answer, refused } = await vault("look", request).catch((cause: unknown) => {
      // A vault that can't be read leaves the other ways.
      console.error("looking for the vault's passkeys failed", cause);
      why = `Brigadier Vault can't be opened: ${errorText(cause)}`;
      return {} as Awaited<ReturnType<typeof vault>>;
    });
    if (refused) return void (await finish(id, { error: refused }));
    const usable = answer && (!answer.verify || touchId);
    if (usable) passkeys = answer.passkeys;
    if (usable && (create ? answer.vault : passkeys.length > 0)) ways.unshift("vault");
    else if (answer && !usable && (create || answer.passkeys.length > 0)) why = "This site wants Touch ID for Brigadier Vault's passkeys, and it isn't available here.";
  }
  if (early.delete(id)) return;
  // An agent took the tab meanwhile.
  if (!guestPage(from)) return void (await refuse(id));
  // Nothing of Brigadier's to choose: Windows asks with its own window.
  if (WINDOWS && ways.length === 0) return void (await finish(id, { native: true }));
  const wantsKey = create && options.authenticatorSelection?.authenticatorAttachment === "cross-platform";
  asks.set([...asks.get(), { id, tab, touchId, create, origin, topOrigin, options, ways, way: wantsKey && ways.includes("usb") ? "usb" : (ways[0] ?? "vault"), why, passkeys }]);
}

shell?.onGuestPasskey?.((seen) => {
  const { requestId: id } = seen;
  if ("gone" in seen) {
    if (isOpen(id)) asks.set(asks.get().filter((ask) => ask.id !== id));
    else early.add(id);
    if (seen.message) showToast(seen.message, { tone: "error" });
  } else if ("device" in seen) {
    const { device, mode } = seen;
    // Sent before the user chose another way.
    if (asks.get().find((ask) => ask.id === id)?.way !== mode) return;
    if (device.event === "qr") change(id, { svg: device.svg });
    else if (device.event === "status") change(id, { status: device.status, message: device.message });
    else change(id, { error: device, status: undefined });
  } else {
    asked(id, seen).catch((cause: unknown) => {
      console.error("asking for a passkey failed", cause);
      void refuse(id);
    });
  }
});

/** The page gets a no, as from the browser's own chooser. */
export const dismissPasskey = (ask: PasskeyAsk): void => void refuse(ask.id);

/** Windows' own window takes over. */
export const askWindows = (ask: PasskeyAsk): void => void finish(ask.id, { native: true });

/** Starts over with a phone or a key; main ends whatever ran before. */
export function startDevice(ask: PasskeyAsk, way: PasskeyWay): void {
  change(ask.id, { way, svg: undefined, status: undefined, message: undefined, error: undefined });
  void shell.passkeys(way === "vault" ? "stop" : "device", { requestId: ask.id, mode: way });
}

export function sendPin(ask: PasskeyAsk, pin: string): void {
  change(ask.id, { status: "checking_pin", message: undefined });
  void shell.passkeys("pin", { requestId: ask.id, pin });
}

/** Makes the vault's new passkey for the page, or signs in with `passkey`, after Touch ID where there is one. */
export async function answerFromVault(ask: PasskeyAsk, passkey?: VaultPasskey): Promise<void> {
  change(ask.id, { busy: true, error: undefined });
  try {
    const { ok, verified } = await shell.passkeys("verify", { requestId: ask.id });
    // Turned down, the card stays: try again or choose another way.
    if (!ok || !isOpen(ask.id)) return change(ask.id, { busy: false, error: { name: "NotAllowedError", message: "Touch ID wasn't given. Try again, or choose another way." } });
    const { answer, refused } = await vault(ask.create ? "create" : "get", ask, { userVerified: verified, credentialId: passkey?.id });
    if (refused) {
      await finish(ask.id, { error: refused });
      showToast(refused.message, { tone: "error" });
      return;
    }
    const heard = await finish(ask.id, { response: answer });
    if (!ask.create) return void loadVault();
    // The page left before it got its passkey, so no site knows this one.
    if (!heard) await run(["browser", "-", "credentials", "passkey-delete", answer.id]);
    await loadVault();
    if (heard) showToast("Passkey saved to Brigadier Vault");
  } catch (cause: unknown) {
    change(ask.id, { busy: false, error: { name: "UnknownError", message: errorText(cause) } });
  }
}
