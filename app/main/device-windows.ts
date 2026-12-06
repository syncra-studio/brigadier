import path from "node:path";

import { reloadAfterCrash } from "./crashes";

import { app, BrowserWindow, ipcMain, screen, type WebContents } from "electron";

/*
 * Device windows (simulator.md "Several device views at once", D57): one device each, its page at `?device=`, wired as
 * the main window is, so it has its own socket and watch. The main page keeps them to the layout Rust holds (device/views.ts):
 * it sends the list, and hears a window closed, moved or resized.
 */
type DeviceBounds = { device: string; x: number; y: number; w: number; h: number };
/** What a device window takes from the main window's: the app's origin, title and theme, the page's wiring, links' way out. */
type Kit = { origin: string; title: string; background: string; foreground: string; platform: string; wire: (window: BrowserWindow) => void; openLink: (url: string) => void };
const deviceWindows = new Map<string, BrowserWindow>();
// Quitting closes them too, and they stay in the layout, so a relaunch opens them again.
let quitting = false;

function openDeviceWindow(kit: Kit, { device, x, y, w, h }: DeviceBounds, owner: WebContents): void {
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
    if (!quitting && !owner.isDestroyed()) owner.send("device-window", "closed", device);
  });
  const tell = (): void => {
    const b = window.getBounds();
    const device = own();
    if (device !== undefined && !owner.isDestroyed()) owner.send("device-window", "bounds", device, { x: b.x, y: b.y, w: b.width, h: b.height });
  };
  window.on("moved", tell);
  window.on("resized", tell);
  void window.loadURL(`${kit.origin}/?device=${encodeURIComponent(device)}`);
}

export function serveDeviceWindows(kit: Kit): void {
  app.on("before-quit", () => (quitting = true));
  // The layout's windows: those missing open, those gone close.
  ipcMain.on("device-windows", (event, list: DeviceBounds[]) => {
    const gone = [...deviceWindows].filter(([device]) => !list.some((each) => each.device === device));
    const coming = list.filter((each) => !deviceWindows.has(each.device));
    // One device swapped for another, by the window's own picker: the same window shows the new one.
    if (gone.length === 1 && coming.length === 1) {
      const [[old, window]] = gone;
      const [{ device }] = coming;
      deviceWindows.delete(old);
      deviceWindows.set(device, window);
      void window.loadURL(`${kit.origin}/?device=${encodeURIComponent(device)}`);
      return;
    }
    for (const [device, window] of gone) {
      deviceWindows.delete(device);
      window.destroy();
    }
    for (const each of coming) openDeviceWindow(kit, each, event.sender);
  });
  // A device window's page asks to be shown, from the main page's Show in window.
  ipcMain.on("device-window-focus", (_event, device: string) => deviceWindows.get(device)?.focus());
}
