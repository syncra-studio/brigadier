// Section 9: DevTools docked in a WebContentsView of the window, a device's size and user agent, and the calls of the
// tab's Pick and Screenshot (browserPick.ts). On a driven tab opening DevTools is a take-over (L128): the app's page
// pauses it as DevTools opens (pause.ts). Device sizes need no debugger. Pick holds the debugger while it is on.
//
// Not a <webview>: Electron binds DevTools' host to the contents' current frame as its first load commits, so a contents
// that has navigated comes up unconnected (inspectable_web_contents.cc, ReadyToCommitNavigation), and a <webview> can't
// attach without a load. Electron skips its own test of that case. A view lies above the app's page, so the app hides it
// while a menu or dialog is over it (BrowserDevTools.tsx).
import { BrowserWindow, webContents, WebContentsView, type IpcMainInvokeEvent, type WebContents } from "electron";

import { assertGuestAlive, handleFromApp, mapCrashError, PAGE_CRASHED } from "./appPage";
import { beforeDevTools, devToolsEnded, devToolsOpen } from "./browserAgent";
import { crop, describePicked, design, pickOff, pickOn, scrollOf, shot, spotAt, wheel } from "./browserPick";

/** The session of DevTools' front ends, in memory: it isn't a profile and holds nothing of one. */
const FRONT_PARTITION = "brigadier-devtools";

function guestFor(sender: WebContents, id: unknown): WebContents {
  const guest = typeof id === "number" ? webContents.fromId(id) : undefined;
  if (!guest || guest.isDestroyed() || guest.getType() !== "webview" || guest.hostWebContents !== sender) throw new Error("That page is gone.");
  return guest;
}

type Bounds = { x: number; y: number; width: number; height: number };

/** Each tab's DevTools: its view, and the window holding it. */
const fronts = new Map<number, { view: WebContentsView; window: BrowserWindow }>();

function placeFront(guestId: number, bounds: Bounds | null): void {
  const front = fronts.get(guestId);
  if (!front) return;
  const visible = bounds !== null && bounds.width > 0 && bounds.height > 0;
  front.view.setVisible(visible);
  if (visible) front.view.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
}

function dropFront(guestId: number): void {
  const front = fronts.get(guestId);
  if (!front) return;
  fronts.delete(guestId);
  if (!front.window.isDestroyed()) front.window.contentView.removeChildView(front.view);
  if (!front.view.webContents.isDestroyed()) front.view.webContents.close();
}

async function openDevTools(sender: WebContents, guest: WebContents, bounds: Bounds): Promise<void> {
  if (fronts.has(guest.id)) return placeFront(guest.id, bounds);
  const window = BrowserWindow.fromWebContents(sender);
  if (!window) throw new Error("That window is gone.");
  const view = new WebContentsView({ webPreferences: { partition: FRONT_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  // A front end stays on DevTools: whatever it opens comes through `devtools-open-url` on its tab's guest.
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event) => {
    if (!event.url.startsWith("devtools:")) event.preventDefault();
  });
  const entry = { view, window };
  fronts.set(guest.id, entry);
  guest.once("destroyed", () => dropFront(guest.id));
  view.webContents.once("destroyed", () => devToolsEnded(guest));
  placeFront(guest.id, bounds);
  window.contentView.addChildView(view);
  // DevTools takes the debugger: Pick ends first, Design's edits put back and the debugger let go; the app hears it
  // as its next ask fails.
  await pickOff(guest);
  await beforeDevTools(guest);
  // If guest was destroyed, crashed, or DevTools was closed while awaiting, clean up instead of attaching.
  if (guest.isDestroyed() || guest.isCrashed() || view.webContents.isDestroyed() || fronts.get(guest.id) !== entry) {
    if (fronts.get(guest.id) === entry) dropFront(guest.id);
    if (!guest.isDestroyed() && guest.isCrashed()) throw new Error(PAGE_CRASHED);
    return;
  }
  guest.setDevToolsWebContents(view.webContents);
  guest.openDevTools({ mode: "detach", activate: false });
}

type Device = { width: number; height: number; pixelRatio: number; userAgent: string | null; scale: number };

/** What each emulated tab was told, and its own user agent to go back to. */
const devices = new Map<number, { device: Device; ownAgent: string }>();
const deviceListeners = new WeakSet<WebContents>();
const deviceScaleOf = (guestId: number): number => devices.get(guestId)?.device.scale ?? 1;

function applyDevice(guest: WebContents, device: Device): void {
  if (guest.isDestroyed() || guest.isCrashed()) return;
  guest.enableDeviceEmulation({
    // Not "mobile", also for a phone: that lays a page out 980 wide, ignoring its width=device-width (seen on 393 and 768).
    screenPosition: "desktop",
    screenSize: { width: device.width, height: device.height },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: device.pixelRatio,
    viewSize: { width: device.width, height: device.height },
    scale: device.scale,
  });
}

/** The tab's page as `device`. Answers whether its user agent changed, which a page learns only as it loads. */
function setDevice(guest: WebContents, device: Device): boolean {
  let kept = devices.get(guest.id);
  if (!kept) {
    kept = { device, ownAgent: guest.getUserAgent() };
    devices.set(guest.id, kept);
  }
  if (!deviceListeners.has(guest)) {
    deviceListeners.add(guest);
    // Emulation belongs to a page's widget: a load that swaps the widget drops it, so each document gets it again.
    guest.on("did-start-navigation", (details) => {
      const now = devices.get(guest.id);
      if (now && details.isMainFrame) applyDevice(guest, now.device);
    });
    guest.on("dom-ready", () => {
      const now = devices.get(guest.id);
      if (now) applyDevice(guest, now.device);
    });
    guest.once("destroyed", () => devices.delete(guest.id));
  }
  kept.device = device;
  const agent = device.userAgent ?? kept.ownAgent;
  const changed = guest.getUserAgent() !== agent;
  if (changed) guest.setUserAgent(agent);
  applyDevice(guest, device);
  return changed;
}

function clearDevice(guest: WebContents): boolean {
  const kept = devices.get(guest.id);
  if (!kept) return false;
  devices.delete(guest.id);
  if (!guest.isCrashed()) guest.disableDeviceEmulation();
  const changed = guest.getUserAgent() !== kept.ownAgent;
  if (changed) guest.setUserAgent(kept.ownAgent);
  return changed;
}

type Args = {
  guest: number;
  bounds?: Bounds | null;
  device?: Device;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  node?: number;
  whole?: boolean;
  copy?: boolean;
  styles?: Record<string, string>;
  text?: string;
  end?: "restore" | "keep";
};

const SAFE_CRASHED_DEVTOOLS = new Set(["place", "close", "pickOff"]);

export function installBrowserDevtools(): void {
  handleFromApp("brigadier:devtools", async (event: IpcMainInvokeEvent, op: string, args: Args) => {
    const guest = guestFor(event.sender, args.guest);
    if (op === "deviceClear") {
      const changed = clearDevice(guest);
      assertGuestAlive(guest);
      return changed;
    }
    if (!SAFE_CRASHED_DEVTOOLS.has(op)) assertGuestAlive(guest);
    try {
      switch (op) {
        case "open":
          return await openDevTools(event.sender, guest, args.bounds as Bounds);
        case "place":
          placeFront(guest.id, args.bounds ?? null);
          return null;
        case "close":
          guest.closeDevTools();
          dropFront(guest.id);
          return null;
        case "device":
          return setDevice(guest, args.device as Device);
        case "pickOn":
          // L128: Pick holds the debugger, which DevTools holds while it is open.
          if (devToolsOpen(guest) || fronts.has(guest.id)) throw new Error("devtools_open");
          return await pickOn(guest);
        case "pickOff":
          return await pickOff(guest).then(() => null);
        case "spot":
          return await spotAt(guest, args.x ?? 0, args.y ?? 0, deviceScaleOf(guest.id));
        case "describe":
          return await describePicked(guest, args.node ?? 0);
        case "design":
          return await design(guest, args.node ?? 0, deviceScaleOf(guest.id), args.styles, args.text, args.end);
        case "scroll":
          return await scrollOf(guest);
        case "wheel":
          wheel(guest, { x: args.x ?? 0, y: args.y ?? 0, deltaX: args.deltaX ?? 0, deltaY: args.deltaY ?? 0 });
          return null;
        case "crop":
          return await crop(guest, args.bounds as Bounds, deviceScaleOf(guest.id));
        case "shot":
          return await shot(guest, args.whole === true, args.copy === true);
        default:
          throw new Error(`Unknown DevTools call ${op}`);
      }
    } catch (error) {
      mapCrashError(guest, error);
    }
  });
}

/** A link DevTools opens goes where a page's popup goes: a tab of the session. */
export function watchDevToolsLinks(guest: WebContents): void {
  guest.on("devtools-open-url", (_event, url) => {
    if (/^https?:/i.test(url)) guest.hostWebContents?.send("brigadier:guest-popup", { from: guest.id, url });
  });
}
