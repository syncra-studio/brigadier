// What an agent's verbs do to a guest (crates/cli/src/browser.rs, app/ui/src/browser/agent.ts). Agents only ever have
// verbs: nothing here takes protocol methods, so the app's page can ask for a click, never for a CDP call. Only the
// eval verb takes code, which main runs as the page's own script (browserDevtoolsEval.ts). Pages, network and console come from Electron's own events, with no debugger on the tab;
// webContents.debugger is attached only while an agent acts, for trusted input, and goes as soon as the user takes
// the tab. It is in-process, so no port and no automation switch.
import { BrowserWindow, webContents, type WebContents } from "electron";

import { handleFromApp } from "./appPage";
import { activityOf, forgetActivity, waitForRequests, watchActivity, watchNetwork } from "./browserAgentActivity";
import { AGENT_WORLD, captureClipped, EDIT_LISTENERS, forgetSecrets, keepAwake, pictureForAgent, pictureOf, runScript, runSeeingHandlers, sweptAndScrubbed } from "./browserAgentSecrets";
import { evalOnPage } from "./browserDevtoolsEval";
import { fillSecretInPage, type FillSecretCall } from "./browserFillSecret";
import { answerDialogs, dialogsCount, dialogsSaid, setConfirm, showDialogs, watchDialogs } from "./browserAgentDialogs";
import { shownTitle, shownUrl } from "./browserShownUrl";
import { stopOf } from "./browserSignIn";
import { stopForAddress } from "./browserSignInRules";
import { openerTab } from "./guestPopups";
import { screenCall, screenInput, stopWatching, watching } from "./browserScreen";

export { watchNetwork };

type AgentEvent = "devtools-opened" | "devtools-closed" | "detached" | "used" | "page-used";
type Send = (method: string, params: object) => Promise<unknown>;
/** A control's middle in its page, and how many elements up from what is there the control is. */
type Look = { x: number; y: number; depth: number };
type Held = {
  /** Calls run in order: a let-go waits for a click under way, so no button stays pressed. */
  queue: Promise<unknown>;
};
const held = new Map<number, Held>();
const releasing = new Map<number, Promise<void>>();
const captures = new Map<number, Promise<unknown>>();

/** The one press or key of an agent's that is on its way into a page, not heard there yet (watchUserInput). */
const sending = new Map<number, "mouseDown" | "keyDown">();

/** Tabs with DevTools open. `isDevToolsOpened` answers false for DevTools in a view of ours (browserDevtools.ts). */
const opened = new Set<number>();
export const devToolsOpen = (guest: WebContents): boolean => opened.has(guest.id) || guest.isDevToolsOpened();

/** The guest of a call from `sender`, which must be the page hosting it, or the tab whose window it is. */
function guestFor(sender: WebContents, id: unknown): WebContents {
  const guest = typeof id === "number" ? webContents.fromId(id) : undefined;
  const tab = guest && (openerTab(guest) ?? guest);
  if (!guest || !tab || guest.isDestroyed() || tab.isDestroyed() || tab.getType() !== "webview" || tab.hostWebContents !== sender) throw new Error("That page is gone.");
  return guest;
}

/** Tells the page hosting the tab; of a window, the tab it's of. */
function tellHost(guest: WebContents, event: AgentEvent): void {
  const tab = openerTab(guest) ?? guest;
  if (!tab.isDestroyed()) tab.hostWebContents?.send("brigadier:agent-event", { from: tab.id, event });
}

async function attach(guest: WebContents): Promise<void> {
  await releasing.get(guest.id);
  await captures.get(guest.id);
  if (held.has(guest.id)) return;
  if (devToolsOpen(guest)) throw new Error("devtools_open");
  if (!guest.debugger.isAttached()) guest.debugger.attach("1.3");
  held.set(guest.id, { queue: Promise.resolve() });
  // A page behind its tab takes input and keeps its timers, and the user's focus going back blurs nothing. The same
  // use as Orca's enablePageFocusEmulation (MIT, stablyai/orca). What this changes goes with the session.
  await guest.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  // Enabling the Overlay domain without drawing anything also makes Chromium deliver mouse moves without waiting for a frame.
  await guest.debugger.sendCommand("DOM.enable").then(() => guest.debugger.sendCommand("Overlay.enable")).catch(() => {});
  await answerDialogs(guest);
}

/** Lets go of the tab, after what is under way. Ending the session clears any input state and the emulation. */
function release(guest: WebContents): Promise<void> {
  const pending = releasing.get(guest.id);
  if (pending) return pending;
  const hold = held.get(guest.id);
  if (!hold) return Promise.resolve();
  held.delete(guest.id);
  const run = (async () => {
    await hold.queue.catch(() => {});
    await captures.get(guest.id);
    if (guest.isDestroyed() || !guest.debugger.isAttached()) return;
    await showDialogs(guest);
    await guest.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
    if (!watching(guest.id)) guest.debugger.detach();
    else {
      await guest.debugger.sendCommand("Overlay.disable").catch(() => {});
      await guest.debugger.sendCommand("DOM.disable").catch(() => {});
    }
  })();
  releasing.set(guest.id, run);
  const forget = () => { if (releasing.get(guest.id) === run) releasing.delete(guest.id); };
  void run.then(forget, forget);
  return run;
}

/** A page can navigate away while its isolated world's observer is waiting. */
function waitInPage(guest: WebContents, kind: "quiet" | "scrolled", most: number, startUntil = 0): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (still: boolean) => {
      clearTimeout(timer);
      guest.off("did-start-navigation", navigating);
      guest.off("destroyed", gone);
      resolve(still);
    };
    const gone = () => finish(false);
    const navigating = ({ isMainFrame, isSameDocument }: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (isMainFrame && !isSameDocument) gone();
    };
    const timer = setTimeout(() => finish(true), most + 50);
    guest.on("did-start-navigation", navigating);
    guest.once("destroyed", gone);
    void runScript(guest, { kind, ms: 100, most, startUntil }).then(() => finish(true), gone);
  });
}

/** Runs `take` after the page's other captures, which scroll it and hold its debugger: one at a time per page. */
export function oneCapture<T>(guest: WebContents, take: () => Promise<T>): Promise<T> {
  const run = (captures.get(guest.id) ?? Promise.resolve()).then(take);
  const finished = run.catch(() => {});
  captures.set(guest.id, finished);
  void finished.then(() => {
    if (captures.get(guest.id) === finished) captures.delete(guest.id);
  });
  return run;
}

/** The screenshot shared by the browser command and the app. Coordinates and output use CSS pixels. Only a caller that may scroll the page gets a part out of view. */
export function pagePicture(guest: WebContents, options: { full?: boolean; ref?: string; mayScroll?: boolean } = {}): Promise<{ png: Buffer; url: string }> {
  keepAwake(guest);
  const target = options.ref ?? undefined;
  if (!options.full && target === undefined) return pictureForAgent(guest, async (width) => ({ image: await pictureOf(guest), width }));
  return oneCapture(guest, () => pictureForAgent(guest, async () => {
    const area = await runScript(guest, { kind: "area", target }) as {
      x: number; y: number; width: number; height: number; scale: number;
      viewport: { width: number; height: number }; error?: string;
    };
    if (area.error) throw new Error(area.error);
    if (area.width <= 0 || area.height <= 0 || area.viewport.width <= 0 || area.viewport.height <= 0) throw new Error("That area has no visible pixels.");
    const x = Math.floor(area.x), y = Math.floor(area.y);
    const clip = { x, y, width: Math.ceil(area.x + area.width) - x, height: Math.ceil(area.y + area.height) - y, scale: 1 / area.scale };
    if (devToolsOpen(guest)) throw new Error("Close DevTools before taking a picture.");
    const temporary = !guest.debugger.isAttached();
    if (temporary) guest.debugger.attach("1.3");
    try {
      return { ...(await captureClipped(guest, clip, area.viewport, options.mayScroll !== false)), width: clip.width, origin: { x, y } };
    } finally {
      if (temporary && !guest.isDestroyed() && guest.debugger.isAttached()) guest.debugger.detach();
    }
  }));
}

/**
 * Runs `input` in the tab's order; an answer the user's take-over overtook is `paused`. It answers what the page asked
 * in a box meanwhile; `confirm` answers OK to a confirm box, for this input only.
 */
async function acting(guest: WebContents, input: (send: Send) => Promise<void>, confirm = false): Promise<unknown> {
  if (devToolsOpen(guest)) return { paused: "devtools" };
  await attach(guest);
  const hold = held.get(guest.id);
  if (!hold) return { paused: "user" };
  const run = hold.queue.then(async () => {
    const stillHeld = () => held.get(guest.id) === hold;
    if (!stillHeld()) return { paused: devToolsOpen(guest) ? "devtools" : "user" };
    keepAwake(guest);
    if (confirm) await setConfirm(guest, true);
    const sentAt = Date.now();
    try {
      await input((method, params) => guest.debugger.sendCommand(method, params));
    } finally {
      sending.delete(guest.id);
      if (confirm) await setConfirm(guest, false);
    }
    // A box's words may quote a field's value: password values come out as any page text's do.
    return sweptAndScrubbed(guest, async () => ({ done: true, sentAt, dialogs: await dialogsSaid(guest) }));
  });
  hold.queue = run.catch(() => {});
  try {
    return await run;
  } catch (error) {
    if (guest.isDestroyed()) throw new Error("The tab closed.", { cause: error });
    if (devToolsOpen(guest) || !guest.debugger.isAttached()) return { paused: devToolsOpen(guest) ? "devtools" : "user" };
    throw error;
  }
}

/** Whether the page's focused element, through open shadow roots, is a password field or one that looks like it. */
const FOCUSED_SECRET = `(() => {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  if (!at || !at.getAttribute) return false;
  return at.type === "password" || /\\b(current|new)-password\\b/i.test(at.getAttribute("autocomplete") || "") || (getComputedStyle(at).webkitTextSecurity || "none") !== "none";
})()`;

/** The elements under a point of the page, the one a click there reaches first, up to `depth` of them, through open shadow roots. */
const UNDER = ({ x, y, depth }: Look) => `((x, y, depth) => {
  let at = document.elementFromPoint(x, y);
  while (at?.shadowRoot) {
    const inner = at.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === at) break;
    at = inner;
  }
  const found = [];
  for (; at && found.length < depth; at = at.parentElement || at.getRootNode().host) found.push(at);
  return found;
})(${Number(x)}, ${Number(y)}, ${Number(depth)})`;

/** Whether a click at a point of the page goes into a closed shadow root, which no script sees into: only the debugger tells. */
async function intoClosedRoot(send: Send, look: Look): Promise<boolean> {
  const { frameTree } = await send("Page.getFrameTree", {}) as { frameTree: { frame: { id: string } } };
  // A world of its own, as the agent's script has: the page can't stand in for what it calls.
  const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "brigadier-look" }) as { executionContextId: number };
  const { result: list } = await send("Runtime.evaluate", { expression: UNDER(look), contextId: executionContextId }) as { result: { objectId?: string } };
  if (!list.objectId) return false;
  const { result: members } = await send("Runtime.getProperties", { objectId: list.objectId, ownProperties: true }) as { result: { value?: { objectId?: string } }[] };
  for (const { value } of members) {
    if (!value?.objectId) continue;
    const { node } = await send("DOM.describeNode", { objectId: value.objectId, depth: 0 }) as { node: { shadowRoots?: { shadowRootType?: string }[] } };
    if (node.shadowRoots?.some((root) => root.shadowRootType === "closed")) return true;
  }
  return false;
}

/** A plain text field with no edit listeners has no work to debounce. Unknown pages keep the window. */
async function mayDebounce(guest: WebContents): Promise<boolean> {
  if (!held.has(guest.id)) return true;
  const { result } = await guest.debugger.sendCommand("Runtime.evaluate", {
    includeCommandLineAPI: true, returnByValue: true,
    expression: EDIT_LISTENERS,
  }) as { result?: { value?: boolean } };
  return result?.value !== false;
}

const mouse = (type: string, x: number, y: number, buttons: number) => ({
  type, x, y, buttons,
  button: type === "mouseMoved" ? "none" : "left",
  clickCount: type === "mouseMoved" ? 0 : 1,
});

/** The keys an agent's press names (crates/cli/src/browser/hub/asks.rs), as Electron's key codes. */
const KEY_CODES: Record<string, string> = {
  Enter: "Return", Escape: "Escape", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Space: "Space",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
};
const MODIFIERS = new Set(["shift", "control", "alt", "meta"]);

/** A key as widget events: down, its character where it types one, up. Only a named key or one character. */
function keyEvents(key: string, modifiers: string[]): Electron.KeyboardInputEvent[] {
  const named = KEY_CODES[key] ?? (/^F([1-9]|1[0-2])$/.test(key) || [...key].length === 1 ? key : null);
  if (!named || !Array.isArray(modifiers) || !modifiers.every((each) => MODIFIERS.has(each))) throw new Error("Unknown key");
  const mods = modifiers as Electron.KeyboardInputEvent["modifiers"];
  const typing = !modifiers.includes("meta") && !modifiers.includes("control") && ([...key].length === 1 || key === "Enter" || key === "Space");
  const char = key === "Space" ? " " : named;
  return [
    { type: "keyDown", keyCode: named, modifiers: mods },
    ...(typing ? [{ type: "char" as const, keyCode: char, modifiers: mods }] : []),
    { type: "keyUp", keyCode: named, modifiers: mods },
  ];
}

/** DevTools ends a debugger session (electron.d.ts, Debugger's `detach`), so opening it counts as take-over. */
function watchDevTools(guest: WebContents): void {
  guest.on("devtools-opened", () => {
    opened.add(guest.id);
    tellHost(guest, "devtools-opened");
    void release(guest);
  });
  guest.on("devtools-closed", () => devToolsEnded(guest));
  guest.debugger.on("detach", () => {
    // Ours forgets the hold first, so a hold still here was ended from outside: nothing resumes by itself.
    if (!held.delete(guest.id) || guest.isDestroyed()) return;
    void showDialogs(guest);
    // A window that closes ends its debugger as one ended from outside does, so only its tab's own says so.
    if (devToolsOpen(guest) || !openerTab(guest)) tellHost(guest, devToolsOpen(guest) ? "devtools-opened" : "detached");
  });
}

/**
 * For whatever opens DevTools (section 9): pause first and release held input, then open. The in-flight call answers
 * "Paused: DevTools open".
 */
export async function beforeDevTools(guest: WebContents): Promise<void> {
  await stopWatching(guest.id);
  if (!held.has(guest.id)) return;
  tellHost(guest, "devtools-opened");
  await release(guest);
}

/** DevTools went from this tab. Closing DevTools held in a view of ours fires no `devtools-closed`, so its view's end says so. */
export function devToolsEnded(guest: WebContents): void {
  opened.delete(guest.id);
  if (!guest.isDestroyed()) tellHost(guest, "devtools-closed");
}

/** Waits for the next text the user composes with an input method, which reaches the page with no key; an agent composes none. */
const COMPOSED = `new Promise((told) => addEventListener("compositionstart", function heard({ isTrusted }) {
  if (!isTrusted) return;
  removeEventListener("compositionstart", heard, true);
  told(true);
}, true))`;

/**
 * The user's input in a tab or its popup. A popup can take over its tab without going through the tab's shield.
 * An agent's press or key is one event here, so one more than it sent is the user's.
 * shortcut: a click or composed text in a cross-site frame, and text with no key or composition (the
 * emoji picker, a drop, the menu's Paste), may not be heard; watch the frames' own input if that matters.
 */
function watchUserInput(window: WebContents): void {
  const event = openerTab(window) ? "used" : "page-used";
  const used = (type?: "mouseDown" | "keyDown") => {
    if (type && sending.get(window.id) === type) sending.delete(window.id);
    else tellHost(window, event);
  };
  let lastWheel = 0;
  window.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown") used(mouse.type);
    if (mouse.type === "mouseWheel" && !held.has(window.id) && Date.now() - lastWheel >= 500) {
      lastWheel = Date.now();
      used();
    }
  });
  window.on("before-input-event", (_event, input) => {
    // A modifier alone may be ⌘Tab on its way to another app.
    if (input.type === "keyDown" && !["Meta", "Shift", "Control", "Alt"].includes(input.key)) used(input.type);
  });
  window.on("dom-ready", async () => {
    // Ends with its document, when nothing answers any more.
    while (await window.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: COMPOSED }]).catch(() => false)) used();
  });
}

/** Every tab's guest, from when it is made. */
export function watchGuest(guest: WebContents): void {
  const id = guest.id;
  watchActivity(guest);
  watchUserInput(guest);
  watchDevTools(guest);
  watchDialogs(guest);
  guest.once("destroyed", () => {
    held.delete(id);
    sending.delete(id);
    // A window that closed with its DevTools open says so, or its tab would wait for them.
    if (opened.delete(id) && openerTab(guest)) tellHost(guest, "devtools-closed");
    forgetActivity(id);
    forgetSecrets(id);
  });
}

type Call =
  | { call: "windowVisible" }
  | { call: "shown"; guest?: number; url: string; title: string; query: boolean }
  | { call: "script"; guest: number; op: Record<string, unknown> }
  | { call: "screen"; guest: number; op: Record<string, unknown> }
  | { call: "screenInput"; guest: number; op: Record<string, any> }
  | { call: "attach"; guest: number }
  | { call: "release"; guest: number }
  | { call: "click"; guest: number; x: number; y: number; look: Look; confirm?: boolean }
  | { call: "enter"; guest: number }
  | { call: "key"; guest: number; key: string; modifiers: string[] }
  | { call: "hover"; guest: number; x: number; y: number }
  | { call: "scroll"; guest: number; x: number; y: number; deltaY: number }
  | { call: "wheel"; guest: number; x: number; y: number; deltaX: number; deltaY: number }
  | { call: "dialogs"; guest: number }
  | { call: "dialogsCount"; guest: number }
  | { call: "events"; guest: number; since: number; kinds: string[] }
  | { call: "quiet"; guest: number; most: number; startUntil: number }
  | { call: "requests"; guest: number; since: number; until: number; startUntil: number }
  | { call: "capture"; guest: number; full?: boolean; ref?: string; mayScroll?: boolean }
  | { call: "signInStop"; guest: number }
  | FillSecretCall;

/** The script's kinds that tell what can be clicked. */
const SEES_HANDLERS = new Set<unknown>(["read", "click", "place", "hover"]);

export function installBrowserAgent(): void {
  handleFromApp("brigadier:agent", async (event, call: Call) => {
    if (call.call === "windowVisible") {
      const window = BrowserWindow.fromWebContents(event.sender);
      return window?.isVisible() === true && !window.isMinimized();
    }
    // A page's address and title for its agent. Sensitive names are always hidden; an ordinary page's address stays whole,
    // as the agent may have to open it again; `query` cuts a popup's and a paused tab's, and a sign-in page's here.
    if (call.call === "shown") {
      const page = call.guest === undefined ? undefined : webContents.fromId(call.guest);
      const query = call.query || stopForAddress(call.url) !== null || (page !== undefined && (await stopOf(page)) !== null);
      return { url: shownUrl(call.url, query), title: shownTitle(call.title, call.url) };
    }
    const guest = guestFor(event.sender, call.guest);
    switch (call.call) {
      case "screen":
        if (devToolsOpen(guest) && call.op.op !== "screen_stop") throw new Error("Close DevTools to watch this tab.");
        return screenCall(guest, call.op, () => held.has(guest.id));
      case "screenInput":
        return screenInput(guest, call.op.token, async (send) => {
          const op = call.op;
          const zoom = guest.getZoomFactor();
          const coordinate = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 100_000;
          if (op.kind === "click" && coordinate(op.x) && coordinate(op.y)) {
            sending.set(guest.id, "mouseDown");
            await send("Input.dispatchMouseEvent", mouse("mousePressed", op.x / zoom, op.y / zoom, 1));
            await send("Input.dispatchMouseEvent", mouse("mouseReleased", op.x / zoom, op.y / zoom, 0));
          } else if (op.kind === "type" && typeof op.text === "string" && op.text.length <= 65_536) {
            await guest.insertText(op.text);
          } else if (op.kind === "key" && typeof op.key === "string") {
            const events = keyEvents(op.key, []);
            sending.set(guest.id, "keyDown");
            for (const each of events) guest.sendInputEvent(each);
          } else if (op.kind === "scroll" && [op.x, op.y, op.dx, op.dy].every(coordinate)) {
            await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: op.x / zoom, y: op.y / zoom, deltaX: op.dx / zoom, deltaY: op.dy / zoom });
          } else if (op.kind === "dialog" && typeof op.accept === "boolean" && typeof op.prompt === "string" && op.prompt.length <= 65_536) {
            await send("Page.handleJavaScriptDialog", { accept: op.accept, promptText: op.prompt });
            setImmediate(() => guest.isDestroyed() || guest.emit("-cancel-dialogs"));
          } else throw new Error("Unknown phone input");
        }, call.op.kind === "dialog").finally(() => sending.delete(guest.id));
      case "script":
        if (call.op.kind === "sweep" || call.op.kind === "secretFill") throw new Error("Unknown agent call");
        if (call.op.kind === "eval") return evalOnPage(guest, String(call.op.script));
        keepAwake(guest);
        if (call.op.kind === "insert") {
          const delayed = await mayDebounce(guest).catch(() => true);
          return sweptAndScrubbed(guest, async () => ({ ...(await runScript(guest, call.op) as object), delayed }));
        }
        return sweptAndScrubbed(guest, () => (SEES_HANDLERS.has(call.op.kind) ? runSeeingHandlers : runScript)(guest, call.op));
      case "attach":
        return attach(guest);
      case "release":
        // Its windows go with it.
        for (const id of held.keys()) {
          const window = webContents.fromId(id);
          if (window && openerTab(window) === guest) void release(window);
        }
        return release(guest);
      case "click":
        // The pointer is there already, put there before the last look (hands.ts): another move could change the page again.
        return acting(guest, async (send) => {
          await runScript(guest, { kind: "watchEffect" });
          if (await intoClosedRoot(send, call.look)) throw new Error("That control's middle is inside a closed shadow root, which agents can't see into, so nothing was clicked: use another control, or ask the user.");
          sending.set(guest.id, "mouseDown");
          await send("Input.dispatchMouseEvent", mouse("mousePressed", call.x, call.y, 1));
          await send("Input.dispatchMouseEvent", mouse("mouseReleased", call.x, call.y, 0));
        }, call.confirm === true);
      case "enter":
        // Widget events, not the debugger's keys, which follow the window's focus (as Orca found, its #20595).
        return acting(guest, async () => {
          await runScript(guest, { kind: "watchEffect" });
          sending.set(guest.id, "keyDown");
          guest.sendInputEvent({ type: "keyDown", keyCode: "Return" });
          guest.sendInputEvent({ type: "char", keyCode: "Return" });
          guest.sendInputEvent({ type: "keyUp", keyCode: "Return" });
        });
      case "key": {
        const events = keyEvents(call.key, call.modifiers);
        // Widget events, as Enter's. The page gets its focus first, so a focus handler that makes the field a
        // password field has run, and then the last look: keys never go into one [D518 D725].
        return acting(guest, async (send) => {
          // A window's would come to the front of the user's screen; its page has the emulated focus already.
          if (!openerTab(guest)) guest.focus();
          await runScript(guest, { kind: "watchEffect" });
          const looked = await send("Runtime.evaluate", { expression: FOCUSED_SECRET, returnByValue: true }) as { result?: { value?: unknown } };
          if (looked.result?.value !== false) throw new Error("That is a password field, and only the user fills those in, so no key was sent. Ask them to sign in in this tab, and go on when they say so.");
          sending.set(guest.id, "keyDown");
          for (const each of events) guest.sendInputEvent(each);
        });
      }
      case "hover":
        return acting(guest, async (send) => {
          await send("Input.dispatchMouseEvent", mouse("mouseMoved", call.x, call.y, 0));
        });
      case "scroll":
        // The agent's scroll: the page's own wheel under the point, as a person's, so it reaches the list there.
        return acting(guest, async (send) => {
          await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: call.x, y: call.y, deltaX: 0, deltaY: call.deltaY });
          if (!guest.isDestroyed() && !guest.isLoadingMainFrame()) await waitInPage(guest, "scrolled", 350);
        });
      case "wheel":
        // The user's own scroll, which the shield over a driven tab passes on: no debugger, and it pauses nothing.
        guest.sendInputEvent({ type: "mouseWheel", x: Math.round(call.x), y: Math.round(call.y), deltaX: -call.deltaX, deltaY: -call.deltaY });
        return null;
      case "dialogs":
        return sweptAndScrubbed(guest, () => dialogsSaid(guest));
      case "dialogsCount":
        return dialogsCount(guest);
      case "events":
        return sweptAndScrubbed(guest, () => activityOf(guest.id, call.since, call.kinds));
      case "quiet":
        keepAwake(guest);
        return waitInPage(guest, "quiet", Math.min(call.most, 1000), Math.min(call.startUntil, Date.now() + 350));
      case "requests":
        return waitForRequests(guest.id, call.since, Math.min(call.until, Date.now() + 5000), Math.min(call.startUntil, Date.now() + 350));
      case "capture":
        return pagePicture(guest, { full: call.full, ref: call.ref, mayScroll: call.mayScroll });
      case "signInStop":
        return stopOf(guest);
      case "fillSecret":
        return fillSecretInPage(guest, call);
      default:
        throw new Error("Unknown agent call");
    }
  });
}
