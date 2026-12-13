import path from "node:path";

import { reloadAfterCrash } from "./crashes";

import { app, BrowserWindow, ipcMain, screen, type WebContents } from "electron";

/*
 * Device windows (simulator.md "Several device views at once", D57): one device each, its page at `?device=`, wired as
 * the main window is, so it has its own socket and watch. The main page keeps them to the layouts Rust holds (device/views.ts),
 * every project's whichever it shows (owner, 2026-12-07): it sends the list, and hears a window closed, moved or resized.
 */
type DeviceBounds = { device: string; x: number; y: number; w: number; h: number; session?: string };
/** A device window's page: the device, and the session whose layout it is in. */
const pageOf = (origin: string, { device, session = "" }: { device: string; session?: string }) => `${origin}/?device=${encodeURIComponent(device)}&session=${encodeURIComponent(session)}`;
/**
 * What a device window takes from the main window's: the app's origin, title and theme, the page's wiring, links' way
 * out; `behind` for a test copy, whose windows open behind the user's, as its main window does.
 */
type Kit = { behind?: boolean; origin: string; title: string; background: string; foreground: string; platform: string; wire: (window: BrowserWindow) => void; openLink: (url: string) => void; openMain: (route: string) => void };
const deviceWindows = new Map<string, BrowserWindow>();
// The main page that keeps each in line with the layout: one gone (closed, or its renderer died) leaves none to close it.
const keepers = new WeakMap<BrowserWindow, WebContents>();
// Each one's session: its moves and close go to that session's layout.
const sessionOf = new WeakMap<BrowserWindow, string>();
// Quitting closes them too, and they stay in the layout, so a relaunch opens them again.
let quitting = false;

/** A test copy's windows open behind the user's (kit.behind), but not on the user's own ask, made with the app in front. */
const behindNow = (kit: Kit) => kit.behind && BrowserWindow.getFocusedWindow() === null;

function openDeviceWindow(kit: Kit, { device, x, y, w, h, session }: DeviceBounds, owner: WebContents): void {
  const behind = behindNow(kit);
  // Centred where it was asked, clamped to that display; Wayland puts it where it likes.
  const area = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y) }).workArea;
  const [width, height] = [Math.min(w, area.width), Math.min(h, area.height)];
  const clamp = (n: number, low: number, high: number) => Math.round(Math.min(Math.max(n, low), high));
  const window = new BrowserWindow({
    x: clamp(x, area.x, area.x + area.width - width),
    y: clamp(y, area.y, area.y + area.height - height),
    width,
    height,
    minWidth: 260,
    minHeight: 420,
    show: !behind,
    title: kit.title,
    backgroundColor: kit.background,
    titleBarStyle: "hidden",
    // The lights sit in the page's own header (device/window.tsx), on its middle line.
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 14, y: 14 }, acceptFirstMouse: true } : {}),
    ...(process.platform === "win32" || process.platform === "linux" ? { titleBarOverlay: { height: 39, color: kit.background, symbolColor: kit.foreground } } : {}),
    webPreferences: {
      additionalArguments: [`--brigadier-platform=${kit.platform}`],
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  deviceWindows.set(device, window);
  keepers.set(window, owner);
  sessionOf.set(window, session ?? "");
  // Its device now, which its title's picker can change (D131).
  const own = () => [...deviceWindows].find(([, each]) => each === window)?.[0];
  window.webContents.setWindowOpenHandler(({ url }) => (kit.openLink(url), { action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  kit.wire(window);
  // As the main window's: a reload wires a new connection, so the dead page's watch ends with its old one.
  reloadAfterCrash(window.webContents);
  window.on("closed", () => {
    const device = own();
    if (device === undefined) return;
    deviceWindows.delete(device);
    if (!quitting && !owner.isDestroyed()) owner.send("device-window", "closed", device, sessionOf.get(window));
  });
  const tell = (): void => {
    const b = window.getBounds();
    const device = own();
    if (device !== undefined && !owner.isDestroyed()) owner.send("device-window", "bounds", device, sessionOf.get(window), { x: b.x, y: b.y, w: b.width, h: b.height });
  };
  window.on("moved", tell);
  window.on("resized", tell);
  if (behind) window.once("ready-to-show", () => (window.showInactive(), window.blur()));
  void window.loadURL(pageOf(kit.origin, { device, session }));
}

export function serveDeviceWindows(kit: Kit): void {
  app.on("before-quit", () => (quitting = true));
  // The layout's windows: those missing open, those gone close.
  ipcMain.on("device-windows", (event, list: DeviceBounds[]) => {
    const gone = [...deviceWindows].filter(([device]) => !list.some((each) => each.device === device));
    const coming = list.filter((each) => !deviceWindows.has(each.device));
    // One device swapped for another, by the window's own picker: the same window shows the new one. Another session's
    // windows aren't a swap.
    if (gone.length === 1 && coming.length === 1 && sessionOf.get(gone[0][1]) === (coming[0].session ?? "")) {
      const [[old, window]] = gone;
      deviceWindows.delete(old);
      deviceWindows.set(coming[0].device, window);
      void window.loadURL(pageOf(kit.origin, coming[0]));
      return;
    }
    for (const [device, window] of gone) {
      deviceWindows.delete(device);
      window.destroy();
    }
    for (const each of coming) openDeviceWindow(kit, each, event.sender);
  });
  // A device window's page whose device left the layout (`sim hide`, another window's move): with its main page there,
  // that page closes it, or swaps its device, as it keeps the list; with none, it closes now.
  ipcMain.on("device-window-left", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const keeper = window && keepers.get(window);
    if (!window || (keeper && !keeper.isDestroyed())) return;
    for (const [device, each] of deviceWindows) if (each === window) deviceWindows.delete(device);
    window.destroy();
  });
  // A device window's page asks to be shown, from the main page's Show in window or an agent's `sim show --in window`:
  // a minimized one comes back first, as focus alone leaves it in the Dock.
  // A device window's Open chat: its main window comes forward on that chat, as a notice's click does (notices.ts).
  ipcMain.on("device-window-chat", (event, session: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const keeper = window && keepers.get(window);
    const main = keeper && !keeper.isDestroyed() ? BrowserWindow.fromWebContents(keeper) : null;
    // Its main window closed (Linux destroys it): a new one, opened on that chat.
    if (!main || !keeper) return kit.openMain(`#thread/${encodeURIComponent(session)}`);
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    keeper.send("notice-click", session);
  });
  ipcMain.on("device-window-focus", (_event, device: string) => {
    const window = deviceWindows.get(device);
    if (window?.isMinimized()) window.restore();
    if (behindNow(kit)) return void window?.showInactive();
    window?.show();
    window?.focus();
  });
}
