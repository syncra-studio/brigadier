// The app's half of a page's passkey request (main's browser/browserPasskeys.ts): which tab it is in, whether an agent
// holds that tab, and what the user chose. Rust's vault makes and uses its own passkeys; a phone's, a security key's
// and Apple's go from main straight to the page.
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";
import { getSettings } from "../settings/api";
import { loadVault, type VaultPasskey } from "../settings/vault-modals";
import { newSession } from "../home/start";
import { closeSheets } from "../shell/close-sheets";
import { hashOf, HOME, isHome, pageOf, selectTab, tabAnywhere } from "../shell/tab-store";
import { agentShields, onHoldsChanged } from "./overlay";

export type PasskeyWay = "vault" | "apple" | "qr" | "usb";
type Failure = { name: string; message: string };
type Options = { rp?: { id?: string }; rpId?: string; user?: { name: string }; authenticatorSelection?: { authenticatorAttachment?: string } };
type Request = { create: boolean; origin: string; topOrigin?: string; options: Options };
type DeviceEvent = { event: "qr"; svg: string } | { event: "status"; status: string; message?: string } | ({ event: "error" } & Failure);
/** The tab's guest, whether Apple's own window may be used, and whether a popup of its page the user saw asks: main hides that while the tab's card asks. */
type Asker = { from: number; touchId: boolean; apple: boolean; popup: boolean };
type Seen = { requestId: number } & ((Request & Asker) | { gone: true; message?: string } | { device: DeviceEvent; mode: PasskeyWay });

/** A page's request as its card shows it. */
export type PasskeyAsk = Request & {
  id: number;
  tab: string;
  touchId: boolean;
  /** Apple's window was among the ways, though it may have dropped out. */
  apple: boolean;
  /** The ways it can be answered here, the vault's first. */
  ways: PasskeyWay[];
  /** The one it's being answered with; none until the user picks one. */
  way?: PasskeyWay;
  /** The user has seen its card. */
  shown?: true;
  /** Why the vault or Apple isn't among them, where the user can't tell. */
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
export const asksPasskey = (tab: string): boolean => asks.get().some((ask) => ask.tab === tab);
const change = (id: number, next: Partial<PasskeyAsk>) => asks.set(asks.get().map((ask) => (ask.id === id ? { ...ask, ...next } : ask)));
const isOpen = (id: number) => asks.get().some((ask) => ask.id === id);

const finish = (requestId: number, answer: { response?: unknown; error?: Failure; native?: true }) => shell.passkeys("finish", { requestId, answer });
const refuse = (requestId: number) => finish(requestId, { error: NOT_ALLOWED });

/** Rust's answer, or its reason to turn the page down. */
async function vault(verb: "look" | "create" | "get", request: Request, more: object = {}): Promise<{ answer?: any; refused?: Failure }> {
  const { create, origin, topOrigin, options } = request;
  return run(["browser", "-", "credentials", `passkey-${verb}`, JSON.stringify({ create, origin, topOrigin, options, ...more })]);
}

/** The tab whose page's guest is `from`: from the page's first script on, and under an agent's shield too. */
const tabOfGuest = (from: number): string | undefined =>
  [...document.querySelectorAll<HTMLElement & { getWebContentsId(): number }>("webview[data-tab]")].find((page) => {
    try {
      return page.getWebContentsId() === from;
    } catch {
      // It has no guest yet.
      return false;
    }
  })?.dataset.tab;

/** Brings tab `id` to the front, from wherever the user is: its popup is hidden while its card asks. */
function reveal(id: string): void {
  const at = tabAnywhere(id);
  // Peek's page has no tab, and its card is over it.
  if (!at) return;
  closeSheets();
  if (pageOf(at.owner)) {
    selectTab(at.owner, id);
    window.location.hash = hashOf(at.owner);
  } else if (isHome(at.owner)) {
    // Home's tabs are its project's, so that project comes first.
    newSession(at.owner.slice(HOME.length + 1) || null);
    selectTab(HOME, id);
  } else {
    selectTab(at.owner, id);
    window.location.hash = `#thread/${encodeURIComponent(at.owner)}`;
  }
}

/** Sites whose last request ended with the user closing Apple's window: the next one lets them choose another way. */
const closedApple = new Set<string>();

/** Requests that ended while Rust was still looking: their cards never show. */
const early = new Set<number>();

async function asked(id: number, { from, touchId, apple, popup, ...request }: Request & Asker): Promise<void> {
  const tab = tabOfGuest(from);
  if (!tab) return void (await refuse(id));
  const { create, origin, topOrigin, options } = request;
  const ways: PasskeyWay[] = WINDOWS ? [] : apple ? ["apple", "qr", "usb"] : ["qr", "usb"];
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
  const held = agentShields(tab);
  // Nothing of Brigadier's to choose: Windows asks with its own window, once no agent holds the tab.
  if (WINDOWS && ways.length === 0 && !held) return void (await finish(id, { native: true }));
  const wantsKey = create && options.authenticatorSelection?.authenticatorAttachment === "cross-platform";
  // Two places to save it, or Apple's window just closed: the user says which.
  const choose = closedApple.delete(origin) || (create && apple && ways.includes("vault"));
  const first = choose ? undefined : ways.find((way) => way === "vault" || way === "apple");
  asks.set([...asks.get(), { id, tab, touchId, apple, create, origin, topOrigin, options, ways, way: wantsKey && ways.includes("usb") ? "usb" : first, why, passkeys }]);
  if (!popup) return;
  if (!held) return reveal(tab);
  const off = onHoldsChanged((holds) => {
    if (isOpen(id) && holds.has(tab)) return;
    off();
    if (isOpen(id)) reveal(tab);
  });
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
    const ask = asks.get().find((each) => each.id === id);
    if (ask?.way !== mode) return;
    if (device.event === "qr") change(id, { svg: device.svg });
    else if (device.event === "status") change(id, { status: device.status, message: device.message });
    else if (device.name === "AppleCancelled") {
      closedApple.add(ask.origin);
      dismissPasskey(ask);
    } else if (device.name === "AppleUnavailable") {
      const ways = ask.ways.filter((way) => way !== "apple");
      change(id, { ways, way: ways.find((way) => way === "vault"), why: device.message });
    } else change(id, { error: device, status: undefined });
  } else {
    asked(id, seen).catch((cause: unknown) => {
      console.error("asking for a passkey failed", cause);
      void refuse(id);
    });
  }
});

/** Its card is up, for the first time or again: a way it opens on starts once, not in a tab out of sight. */
export function passkeyShown(ask: PasskeyAsk): void {
  if (ask.shown) return;
  change(ask.id, { shown: true });
  // An agent takes the tab: the card the user had ends with their turn, in a tab out of sight too.
  const off = onHoldsChanged((holds) => {
    if (isOpen(ask.id) && !holds.has(ask.tab)) return;
    off();
    dismissPasskey(ask);
  });
  if (ask.way && ask.way !== "vault") startDevice(ask, ask.way);
}

/** The page gets a no, as from the browser's own chooser. */
export const dismissPasskey = (ask: PasskeyAsk): void => void refuse(ask.id);

/** The agent goes on in tab `tab` without handing it over: what its page asked for before that ends. */
export const endPasskeys = (tab: string): void => asks.get().filter((ask) => ask.tab === tab).forEach(dismissPasskey);

/** Windows' own window takes over. */
export const askWindows = (ask: PasskeyAsk): void => void finish(ask.id, { native: true });

/** Starts over with Apple's window, a phone or a key; main ends whatever ran before. */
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
    if (!ok || !isOpen(ask.id) || agentShields(ask.tab)) return change(ask.id, { busy: false, error: { name: "NotAllowedError", message: "Touch ID wasn't given. Try again, or choose another way." } });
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
