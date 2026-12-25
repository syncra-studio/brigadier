// A page's passkey request, from its guest preload (guestPasskey.ts) to the card that asks the user
// (app/ui/src/browser/passkeys.ts) and back. Main names the asking site from the frame itself, never from what the page
// says, and runs Touch ID, the phone and security key command (crates/cli/src/passkey_device) and, once Apple lets the
// app, Apple's own passkey window. Keys and signing are Rust's or the system's.
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { BrowserWindow, systemPreferences, type WebContents, type WebFrameMain } from "electron";

import { cliPath } from "../daemon";
import { handleFromApp } from "./appPage";

/** A request nobody answers ends by itself. */
const ASK_MS = 10 * 60_000;
/** More than any request a site really makes. */
const MOST_OPTIONS = 256 * 1024;
/** What ends the request when a phone or key says it; after anything else the card stays, to try again or another way. */
const FINAL = new Set(["InvalidStateError", "NotSupportedError", "SecurityError", "TypeError"]);

/** Apple's passkey window (crates/panel/src/passkeys.m). `passkey` returns the number `passkeyCancel` takes, 0 when it couldn't open. */
export type PasskeyAddon = { passkeysAllowed?: () => boolean; passkey?: (window: Buffer, request: string, done: (answer: string) => void) => number; passkeyCancel?: (opened: number) => void };
let addon: () => PasskeyAddon | undefined = () => undefined;
/** The panel addon's getter, which loads it: a page may ask before the addon's warm-up. */
export const usePasskeyAddon = (get: () => PasskeyAddon | undefined) => void (addon = get);
/** The running app is signed for Apple's window, and macOS lets it, or will ask. */
const appleAllowed = () => addon()?.passkeysAllowed?.() === true;

type Failure = { name: string; message: string };
type Answer = { response?: unknown; error?: Failure; native?: true };
type Options = { rp?: object; rpId?: string };
type Mode = "apple" | "qr" | "usb";
type Request = { create: boolean; origin: string; topOrigin?: string; options: Options };
type Asking = Request & {
  /** Whose page asked: the tab's, or a popup's. */
  asker: WebContents;
  tab: WebContents;
  tell: (details: object) => void;
  /** Answers the page, once. `message` says why to the user, for an ending they didn't choose. */
  end: (answer: Answer, message?: string) => void;
  device?: ChildProcess;
  /** Apple's window, open for `device`. */
  opened?: number;
};

const asking = new Map<number, Asking>();
let nextRequest = 1;

/** Whether `contents` waits for its passkey: a popup that does stays hidden behind its tab's card. */
export const asksPasskey = (contents: WebContents): boolean => [...asking.values()].some((each) => each.asker === contents);

const refusal = (name: string, message: string): Answer => ({ error: { name, message } });
/** Chromium's own words for a no: they don't tell the page whether there was a passkey. */
const notAllowed = () => refusal("NotAllowedError", "The operation either timed out or was not allowed.");

const touchId = () => process.platform === "darwin" && systemPreferences.canPromptTouchID();

function stopDevice(request: Asking): void {
  const { device, opened } = request;
  request.device = request.opened = undefined;
  if (opened) addon()?.passkeyCancel?.(opened);
  // Killed, it lets Bluetooth and the key go at once.
  device?.kill();
}

/** Whose request it is: the frame's own origin, and the tab's when another site's page is around it. */
function askedBy(frame: WebFrameMain): Pick<Request, "origin" | "topOrigin"> {
  const { origin } = frame;
  let crossed = false;
  let top = frame;
  while (top.parent) {
    top = top.parent;
    crossed ||= top.origin !== origin;
  }
  return { origin, ...(crossed ? { topOrigin: top.origin } : {}) };
}

/** Takes passkey requests from `contents`, a tab's guest or a popup; `tab` is the guest whose tab shows the card. */
export function installGuestPasskeys(contents: WebContents, tab: WebContents): void {
  let pending: { id: number; frame: WebFrameMain; stop: () => void } | null = null;

  contents.ipc.handle("brigadier:guest-passkey", (event, id: number, create: boolean, given: string): Answer | Promise<Answer> => {
    const frame = event.senderFrame;
    const host = tab.isDestroyed() ? null : tab.hostWebContents;
    if (!frame || !host || host.isDestroyed()) return notAllowed();
    if (pending) return refusal("OperationError", "A request is already pending.");
    if (typeof given !== "string" || given.length > MOST_OPTIONS) return refusal("TypeError", "The passkey request can't be read.");
    const request: Request = { create: create === true, ...askedBy(frame), options: JSON.parse(given) as Options };
    const requestId = nextRequest++;
    // shortcut: a popup steps aside while its tab's card asks, give popups a card of their own if that confuses.
    let popup = contents === tab ? null : BrowserWindow.fromWebContents(contents);
    const seen = popup?.isVisible() === true;
    popup?.hide();
    return new Promise((resolve) => {
      const tell = (details: object) => {
        if (!host.isDestroyed()) host.send("brigadier:guest-passkey", { requestId, ...details });
      };
      const end = (answer: Answer, message?: string) => {
        if (!asking.delete(requestId)) return;
        clearTimeout(timer);
        pending = null;
        contents.off("destroyed", gone);
        tab.off("destroyed", closed);
        stopDevice(made);
        tell({ gone: true, message });
        if (popup && !popup.isDestroyed()) popup.show();
        resolve(answer);
      };
      const closed = () => end(notAllowed());
      // Its window goes with it: shown again, it would take the app down.
      const gone = () => {
        popup = null;
        closed();
      };
      const made: Asking = { ...request, asker: contents, tab, tell, end };
      const timer = setTimeout(closed, ASK_MS);
      asking.set(requestId, made);
      pending = { id, frame, stop: closed };
      contents.once("destroyed", gone);
      if (contents !== tab) tab.once("destroyed", closed);
      tell({ from: tab.id, ...request, touchId: touchId(), apple: appleAllowed(), popup: seen });
    });
  });
  contents.ipc.on("brigadier:guest-passkey-cancel", (event, id: number) => {
    if (pending?.id === id && pending.frame === event.senderFrame) pending.stop();
  });

  // Its page or frame goes, and the request with it.
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument, frame }) => {
    if (!isSameDocument && (isMainFrame || frame === pending?.frame)) pending?.stop();
  });
  contents.on("render-process-gone", () => pending?.stop());
}

/** Opens Apple's window over the tab's own for `child`, which wrote its request and reads its answer. */
function openApple(request: Asking, child: ChildProcess, asked: object): void {
  const host = request.tab.hostWebContents;
  const window = host && BrowserWindow.fromWebContents(host);
  if (window) request.opened = addon()?.passkey?.(window.getNativeWindowHandle(), JSON.stringify(asked), (answer) => void child.stdin?.write(`${JSON.stringify({ cmd: "apple", answer })}\n`));
  // Its end tells the card.
  if (!request.opened) child.kill();
}

/** Runs the phone, security key or Apple command for a request, and passes its words on to the card. */
function startDevice(request: Asking, mode: Mode): void {
  stopDevice(request);
  const { create, origin, topOrigin, options } = request;
  const child = spawn(cliPath, ["browser", "-", "passkey-device"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  request.device = child;
  const failed = (message: string) => request.tell({ mode, device: { event: "error", name: "NotAllowedError", message } });
  child.once("error", (error) => {
    console.error("Could not start the passkey command:", error);
    if (request.device === child) failed("Brigadier couldn't start. Try again.");
  });
  // It may have ended before it reads.
  child.stdin.on("error", () => {});
  child.stdin.write(`${JSON.stringify({ mode, create, origin, topOrigin, options })}\n`);
  let ended = false;
  createInterface(child.stdout).on("line", (line) => {
    if (request.device !== child) return;
    const said = JSON.parse(line) as { event: string; response?: unknown; request: object } & Failure;
    if (said.event === "apple") return openApple(request, child, said.request);
    ended ||= said.event === "done" || said.event === "error";
    if (said.event === "done") request.end({ response: said.response });
    else if (said.event === "error" && FINAL.has(said.name)) request.end(refusal(said.name, said.message), said.message);
    else request.tell({ mode, device: said });
  });
  child.once("close", () => {
    if (request.device !== child) return;
    stopDevice(request);
    if (!ended) failed("That stopped before it finished. Try again.");
  });
}

/** Touch ID for the request's site: `ok` unless the user turned it down, `verified` only when they gave it. */
async function verify(request: Asking): Promise<{ ok: boolean; verified: boolean }> {
  // As for the vault's other secrets, no Touch ID here means nothing to ask: the user's click in the card is the yes.
  if (!touchId()) return { ok: true, verified: false };
  const site = new URL(request.origin).hostname;
  return systemPreferences.promptTouchID(request.create ? `create a passkey for ${site}` : `sign in to ${site}`).then(
    () => ({ ok: true, verified: true }),
    () => ({ ok: false, verified: false }),
  );
}

type Args = { requestId: number; mode: Mode; pin: string; answer: Answer };

/** The card's side: `verify`, `device` and `stop` for Apple's window, a phone or key, `pin`, and `finish` with the page's answer. */
export function installBrowserPasskeys(): void {
  handleFromApp("brigadier:passkeys", (_event, op: string, { requestId, mode, pin, answer }: Args) => {
    const request = asking.get(requestId);
    // The page may have ended it meanwhile; `finish` says whether it was still there to hear.
    if (!request) return op === "verify" ? { ok: false, verified: false } : false;
    if (op === "verify") return verify(request);
    // macOS may have turned Apple's window down since the card opened: the addon says so, and the card tells the user.
    if (op === "device") return startDevice(request, mode === "usb" || mode === "apple" ? mode : "qr");
    if (op === "stop") return stopDevice(request);
    if (op === "pin") return void request.device?.stdin?.write(`${JSON.stringify({ cmd: "pin", pin: String(pin) })}\n`);
    if (op === "finish") return request.end(answer), true;
    throw new Error(`No passkey operation ${op}`);
  });
}
