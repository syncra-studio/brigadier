import path from "node:path";

import { reloadAfterCrash } from "./crashes";

import { app, BrowserWindow, ipcMain, type WebContents } from "electron";

/*
 * Settings' own window, as Arc's and Safari's (owner, 2026-12-12): one, its page the app's at `?settings`, wired as the
 * main window's so it has its own socket. ⌘,, the menu or any link opens it at a page and row; a second ask brings the
 * same window forward and moves it there. What it does to the app (open a chat, the tour) goes to the main window.
 */

/** Where to open: the route after `#settings/`, the row to bring into view, what opens over the page. */
type Open = { route: string; row?: string; view?: string };
type Kit = {
  behind: boolean;
  origin: string;
  background: string;
  /** The clear fill a glass window starts from. */
  clear: string;
  foreground: string;
  platform: string;
  /** The traffic lights' place, and the overlay's height off the Mac: the tab bar's line, as the main window's. */
  lights: { x: number; y: number };
  bar: number;
  wire: (window: BrowserWindow) => void;
  openLink: (url: string) => void;
  /** The main window's page, or null while there is none, and a new one at a route. */
  main: () => WebContents | null;
  openMain: (route: string) => void;
};

let settings: BrowserWindow | null = null;

function bringForward(window: BrowserWindow, behind: boolean): void {
  if (window.isMinimized()) window.restore();
  if (behind) return void window.showInactive();
  window.show();
  window.focus();
}

/** A test copy's windows open behind the user's (kit.behind), but not on the user's own ask, made with the app in front. */
const behindNow = (kit: Kit) => kit.behind && BrowserWindow.getFocusedWindow() === null;

export function openSettingsWindow(kit: Kit, open: Open): void {
  const behind = behindNow(kit);
  if (settings && !settings.isDestroyed()) {
    settings.webContents.send("settings-open", open);
    return bringForward(settings, behind);
  }
  const window = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: "Settings",
    backgroundColor: kit.background,
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? { trafficLightPosition: kit.lights, acceptFirstMouse: true } : {}),
    // On the Mac its ground is the window's own glass, tinted by the page as a sheet's (theme's settings-glass).
    ...(kit.platform === "darwin" ? { vibrancy: "under-window" as const, visualEffectState: "active" as const, backgroundColor: kit.clear } : {}),
    ...(process.platform === "win32" || process.platform === "linux" ? { titleBarOverlay: { height: kit.bar, color: kit.background, symbolColor: kit.foreground } } : {}),
    webPreferences: {
      additionalArguments: [`--brigadier-platform=${kit.platform}`],
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  settings = window;
  window.webContents.setWindowOpenHandler(({ url }) => (kit.openLink(url), { action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.url !== window.webContents.getURL() && event.preventDefault());
  kit.wire(window);
  reloadAfterCrash(window.webContents);
  window.on("closed", () => void (settings === window && (settings = null)));
  // Named Settings, not the page's Brigadier, where the system shows it (Window menu, taskbar).
  window.on("page-title-updated", (event) => event.preventDefault());
  // Its page has the route from the start; the row and view come once it can hear them.
  window.webContents.once("did-finish-load", () => window.webContents.send("settings-open", open));
  window.once("ready-to-show", () => (behind ? (window.showInactive(), window.blur()) : window.show()));
  void window.loadURL(`${kit.origin}/?settings#settings/${open.route}`);
}

/** Whether `window` is Settings', whose menu commands are the app's. */
export const isSettingsWindow = (window: BrowserWindow | undefined) => window !== undefined && window === settings;

/** The Settings window's ask of the app, or a menu's: the main window comes forward and does it; with none, a new one does. */
export function toMain(kit: Kit, command: string, args?: string[]): void {
  const main = kit.main();
  const window = main && BrowserWindow.fromWebContents(main);
  if (!main || !window) {
    if (command === "go") return args?.[0] !== undefined ? kit.openMain(args[0]) : undefined;
    // Made inside openMain; its page hears menu commands from its first script on.
    app.once("browser-window-created", (_event, made) => made.webContents.once("did-finish-load", () => made.webContents.send("menu", command, args)));
    return kit.openMain("");
  }
  bringForward(window, behindNow(kit));
  main.send("menu", command, args);
}

export function serveSettingsWindow(kit: Kit): void {
  ipcMain.on("open-settings", (_event, open: Open) => openSettingsWindow(kit, open));
  ipcMain.on("to-main", (_event, command: string, args?: string[]) => toMain(kit, command, args));
}
