// Only supervises: opens the window, starts the daemon, wires the page to the utility process. The
// exceptions are what only a main process can do: the native folder picker, staging the window for the
// first launch's intro (intro.ts), macOS notices and the Dock badge (notices.ts) and the menu bar's item (tray.ts) (D19, D40, D71, D200).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { attachmentFile, noteImage, PLAIN, projectLogo } from "./assets";

import { hasUnsafeSwitch, refuseUnsafeSwitches } from "./browser/appPage";
import { browserData } from "./browser/browserData";
import { installBrowserHost, usePlainAgent } from "./browser/browserHost";
import { pageItem, pageItems } from "./browser/guestKeys";
import { installFieldMenu } from "./browser/guestMenu";
import { guardMockupFrames, serveMockupPages } from "./browser/mockupCheck";
import { holdForIntro, introSeen } from "./intro";
import { startDaemon } from "./daemon";
import { openLink, serveDefaultBrowser } from "./default-browser";
import { connect } from "./connect";
import { captureFile, captureResponse, ranged, serveCaptures } from "./captures";
import { openedFile, serveFiles } from "./files";
import { reloadAfterCrash, watchCrashes } from "./crashes";
import { serveDeviceWindows } from "./device-windows";
import { type ScreensAddon, serveScreens } from "./screens";
import { type PasskeyAddon, usePasskeyAddon } from "./browser/browserPasskeys";
import { type LocationAddon, useLocationAddon } from "./browser/browserPermissionsOs";
import { serveNotices } from "./notices";
import { forwardScrollWheel, type ScrollAddon, useScrollAddon } from "./scrolls";
import { askQuit, keepOnClose, serveTray } from "./tray";
import { serveUpdates } from "./update";
import { addMain, bringForward, firstPlace, frontMain, isMain, keepPlace, mainCount, mainWindows, nextTo, onMains, serveWindows } from "./windows";

import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, systemPreferences } from "electron";

const APP_NAME = "Brigadier";
const APP_ID = "sh.brigadier.app";
const ORIGIN = `app://${APP_ID}`;

const uiDir = path.join(__dirname, "../../ui");
const uiDist = path.join(uiDir, "dist");
// BRIGADIER_DATA points the app and its daemon at another data folder, as it does for the CLI.
// Linux keeps it with data, not config (Electron's appData), as the daemon does (proposed); Windows in Local, not Roaming.
const home = app.getPath("home");
const roots: Partial<Record<string, string>> = { linux: process.env.XDG_DATA_HOME || path.join(home, ".local/share"), win32: process.env.LOCALAPPDATA || path.join(home, "AppData", "Local") };
const dataRoot = roots[process.platform] ?? app.getPath("appData");
const dataDir = process.env.BRIGADIER_DATA ?? path.join(dataRoot, APP_NAME);
// Windows' daemon listens on a pipe named for the data folder as given, its sha256's first 16 digits [D172].
const pipe = `\\\\.\\pipe\\brigadier-${createHash("sha256").update(dataDir).digest("hex").slice(0, 16)}-daemon`;
const socketPath = process.platform === "win32" ? pipe : path.join(dataDir, "daemon.sock");

const theme = readFileSync(path.join(uiDir, "src/theme.css"), "utf8");
const themeBackground = /--color-background:\s*([^;]+);/.exec(theme)![1];
const themeForeground = /--color-foreground:\s*([^;]+);/.exec(theme)![1];
// Dev only: BRIGADIER_FAKE_PLATFORM=win32 (or linux) draws that layout on a Mac, with stand-in caption buttons in the page.
const platform = (!app.isPackaged && process.env.BRIGADIER_FAKE_PLATFORM) || process.platform;
// The titlebar row's height, the theme's, and the traffic lights' top: their centre (y + 7) on its middle line, with
// its controls and tabs' [D823 D832].
const TAB_BAR = Number(/--spacing-tab-bar:\s*([\d.]+)rem;/.exec(theme)![1]) * 16;
const LIGHTS_Y = TAB_BAR / 2 - 7;
// How long a window may take to paint before it's shown anyway [D285].
const FIRST_PAINT_MS = 3000;
// The intro's staging: the desktop's dim, and the clear its window shows (intro.ts).
const introColours = { dim: /--color-intro-dim:\s*([^;]+);/.exec(theme)![1], clear: /--color-intro-clear:\s*([^;]+);/.exec(theme)![1] };
// The menu's keys, from the one list of shortcuts the page shows and matches too (app/ui/src/shortcuts.ts) [D2013].
const shortcuts: { id: string; keys: string[] }[] = JSON.parse(readFileSync(path.join(uiDir, "src/shortcuts.json"), "utf8"));
const keysOf = (id: string) => shortcuts.find((shortcut) => shortcut.id === id)!.keys[0];

app.setName(APP_NAME);
usePlainAgent();
// Windows ties notices and the taskbar's badge to the app by this id [D2].
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
// A test copy started with BRIGADIER_BEHIND=1, as computer use drives one, opens behind the user's windows.
const behind = process.env.BRIGADIER_BEHIND === "1";
app.setPath("userData", browserData(dataDir));
watchCrashes(dataDir);
// macOS keeps one copy of the app itself; elsewhere a second launch shows the first one's window instead (tray.ts), one per data folder.
if (process.platform !== "darwin" && !app.requestSingleInstanceLock()) app.exit(0);
else if (!hasUnsafeSwitch()) startDaemon();
// mockup: one-file variants' pages, never on the app's origin (browser/mockupCheck.ts) [mockup-rebuild D14].
protocol.registerSchemesAsPrivileged([
  // stream: a capture thumbnail's recording plays from it (D131); without it a <video> reads a format error.
  { scheme: "app", privileges: { standard: true, secure: true, stream: true } },
  { scheme: "mockup", privileges: { standard: true, secure: true } },
]);

// The app's addon (crates/panel), loaded once. Loading it readies the folder picker: the first open panel of a run
// loads its frameworks, about half a second, paid off the user's click so Choose folder and Change open at once (the
// old app's warm_folder_picker) [D389]. It also tells Settings what macOS lets notices do [D611].
let addon: ({ notifications?: () => string | null; haptic?: (pattern: number) => void } & ScrollAddon & LocationAddon & PasskeyAddon & ScreensAddon) | undefined;
function panel(): typeof addon {
  if (addon || process.platform !== "darwin") return addon;
  addon = {};
  const file = app.isPackaged ? path.join(process.resourcesPath, "bin/libbrigadier_panel.dylib") : path.join(__dirname, "../../../target/debug/libbrigadier_panel.dylib");
  try {
    process.dlopen({ exports: addon } as NodeJS.Module, file);
    useScrollAddon(addon);
  } catch (error) {
    console.error("Could not load the app's addon:", error);
  }
  return addon;
}
const warmFolderPanel = () => void setTimeout(panel, 1500);

/** An SVG can carry script: none runs, nothing loads, and no file is read as another kind. A fetch's headers are fixed, so they're copied. */
function locked(fetched: Response): Response {
  const headers = new Headers(fetched.headers);
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(fetched.body, { status: fetched.status, headers });
}

function serveUi(): void {
  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    if (url.host === APP_ID && url.pathname.startsWith("/attachment/")) {
      const file = await attachmentFile(dataDir, url.pathname);
      if (!file) return new Response(null, { status: 404 });
      // A recording a reply plays seeks by ranges, as a capture does.
      if (/\.(mp4|mov|webm)$/i.test(file)) return ranged(file, request);
      const fetched = await net.fetch(pathToFileURL(file).toString());
      return /\.svg$/i.test(file) ? locked(fetched) : fetched;
    }
    if (url.host === APP_ID && url.pathname.startsWith("/capture/")) {
      // A device's screenshot or recording (captures.ts); serve ranges so <video> thumbnails seek cleanly.
      const file = captureFile(url.pathname);
      return file ? captureResponse(file, request) : new Response(null, { status: 404 });
    }
    if (url.host === APP_ID && url.pathname.startsWith("/file/")) {
      const file = openedFile(url.pathname);
      if (!file) return new Response(null, { status: 404 });
      return /\.svg$/i.test(file) ? locked(ranged(file, request)) : ranged(file, request);
    }
    if (url.host === APP_ID && url.pathname.startsWith("/note-image/")) {
      const file = await noteImage(dataDir, url.pathname);
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response(null, { status: 404 });
    }
    // A person's picture as Rust keeps it from a PR read, `/avatar/<login>` [D615].
    if (url.host === APP_ID && url.pathname.startsWith("/avatar/")) {
      const login = url.pathname.split("/")[2] ?? "";
      const file = path.join(dataDir, "avatars", `${login}.png`);
      return PLAIN.test(login) && existsSync(file) ? net.fetch(pathToFileURL(file).toString()) : new Response(null, { status: 404 });
    }
    const space = url.pathname.startsWith("/space-icon/");
    if (url.host === APP_ID && (space || url.pathname.startsWith("/project-icon/"))) {
      // `/project-icon/<id>/<file>`, `/space-icon/<id>/<file>`: the image picked for it, as Rust copied it into its folder.
      const [, , id = "", picked] = url.pathname.split("/");
      const own = picked !== undefined && PLAIN.test(id) && /^icon-\d+(-\d+)?\.(png|jpe?g|gif|webp|svg)$/.test(picked) ? path.join(dataDir, space ? "spaces" : "projects", id, picked) : null;
      const file = own ? (existsSync(own) ? own : null) : space ? null : projectLogo(dataDir, url);
      // A logo found once may since have gone: a 404 too, with the same headers.
      const missing = () => new Response(null, { status: 404 });
      const fetched = file ? await net.fetch(pathToFileURL(file).toString()).catch(missing) : missing();
      return locked(fetched);
    }
    const file = path.join(uiDist, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
    if (url.host !== APP_ID || !file.startsWith(uiDist + path.sep)) return new Response(null, { status: 403 });
    const res = await net.fetch(pathToFileURL(file).toString());
    if (url.pathname.startsWith("/assets/")) {
      const headers = new Headers(res.headers);
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  });
}

/** The smallest a main window goes. */
const LEAST = { width: 900, height: 560 };

function openWindow(route = "", replay = false, near: BrowserWindow | null = null): void {
  // On macOS a first launch holds the window clear for the intro.
  // Not behind: the intro's stage comes to the front above every window, so a test copy's intro shows unstaged;
  // a replay is the user's own press, so it stages there too. Only the first window plays it.
  const hold = process.platform === "darwin" && !introSeen(dataDir) && (replay || (!behind && mainCount() === 0));
  const window = new BrowserWindow({
    ...(nextTo(near) ?? firstPlace(dataDir, LEAST)),
    minWidth: LEAST.width,
    minHeight: LEAST.height,
    title: APP_NAME,
    // The page's fill, one surface with the sidebar, before and under it.
    backgroundColor: hold ? introColours.clear : themeBackground,
    // Shown at its first paint, the launch screen, so an empty window never shows before it [D285].
    show: false,
    // Clear for the intro and under native screens (screens.ts), which needs it transparent from birth: an opaque
    // macOS window isn't cleared over alpha=0 holes between frames, so shadows darken and flicker on every repaint.
    ...(process.platform === "darwin" ? { transparent: true } : {}),
    titleBarStyle: "hidden",
    // The lights' centre is y + 7: this puts it on the titlebar's middle line (theme's --spacing-titlebar). The
    // sidebar moves them onto the tab bar's line once it shows (traffic-lights).
    // acceptFirstMouse: a click on the window while another app is in front acts as well as bringing it forward;
    // without it a click on the chat's "…" over a window already showing its tooltip did nothing [D211].
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 13 }, acceptFirstMouse: true } : {}),
    // Windows draws its own caption buttons over the tab bar's end, in the theme's colours [new-design]; Linux the same. A pixel
    // short of the bar, so its 1px line (session-tab-bar::after) runs on under them to the window's edge. Their buttons have no
    // ground of their own, so the page's bar shows under them.
    ...(process.platform === "win32" || process.platform === "linux" ? { titleBarOverlay: { height: TAB_BAR - 1, color: introColours.clear, symbolColor: themeForeground } } : {}),
    webPreferences: {
      // Temporary, until the owner picks a look: BRIGADIER_TABS=square runs the square tabs (app/ui/src/shell/square-tabs.ts).
      additionalArguments: [`--brigadier-platform=${platform}`, ...(process.env.BRIGADIER_TABS === "square" ? ["--brigadier-tabs=square"] : [])],
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The browser's pages are <webview>s of this page, guarded by browser/browserHost.ts; plugins: the page's own PDF viewer [D146].
      webviewTag: true, plugins: true,
    },
  });
  // A web link (a sign-in's code page) opens in the browser; nothing opens in the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void openLink(url);
    return { action: "deny" };
  });
  // Only a reload of the page itself, the launch screen's Try again.
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== window.webContents.getURL()) event.preventDefault();
  });
  installFieldMenu(window.webContents);
  keepPlace(window, dataDir);

  wire(window);
  window.webContents.once("did-finish-load", () => {
    if (opened.length > 0) window.webContents.send("menu", "open-folders", opened.splice(0));
  });
  window.webContents.once("did-finish-load", warmFolderPanel);
  // A crash leaves the window blank; reloading draws it again and reconnects to the daemon.
  reloadAfterCrash(window.webContents);
  // Windows' and Linux's Back and Forward commands, from a mouse's side buttons or a keyboard's keys (shell/titlebar.tsx).
  window.on("app-command", (_event, command) => (command === "browser-backward" || command === "browser-forward") && window.webContents.send("menu", command));
  // The traffic lights go in full screen, so the titlebar's buttons move to its start (theme.css).
  const tellFullScreen = (): void => window.webContents.send("full-screen", window.isFullScreen());
  window.on("enter-full-screen", tellFullScreen);
  window.on("leave-full-screen", tellFullScreen);
  window.webContents.on("did-finish-load", tellFullScreen);
  // Native NSEvent scroll phases for the sidebar's and Back and Forward's swipes [D3110].
  forwardScrollWheel(window);
  // A reload starts with no tab bar until the new page says so.
  window.webContents.on("did-navigate", () => void (closesTab.delete(window.webContents), peekOpen.delete(window.webContents)));
  if (hold) holdForIntro(window, themeBackground, introColours);
  else {
    // One that never paints still shows, once.
    let pending = true;
    const show = (): void => {
      // Behind: shown inactive, then blur sends it behind every other window on macOS.
      if (pending && !window.isDestroyed() && !behind) window.show();
      if (pending && !window.isDestroyed() && behind) window.showInactive();
      if (pending && !window.isDestroyed() && behind) window.blur();
      pending = false;
    };
    window.once("ready-to-show", show);
    setTimeout(show, FIRST_PAINT_MS);
  }
  // The Windows or Linux stand-in on a Mac has no traffic lights; the page draws its caption buttons.
  if (process.platform === "darwin" && platform !== "darwin") window.setWindowButtonVisibility(false);
  addMain(window);
  keepOnClose(window);
  void window.loadURL(`${ORIGIN}/${route}`);
}


app.on("window-all-closed", () => app.quit());
// Settings' replay, once Rust has reset the profile: the intro's staging needs a window transparent from birth, so a new
// one opens held and the old one goes. Not a relaunch: a quit stops the sessions' agents (daemon.ts).
ipcMain.on("replay-intro", (event) => {
  const old = BrowserWindow.fromWebContents(event.sender);
  openWindow("", true);
  old?.destroy();
});
// A folder the user picks, or null; what it is for is checked in Rust.
ipcMain.handle("pick-folder", async (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const options = { defaultPath: app.getPath("home"), properties: ["openDirectory" as const, "createDirectory" as const] };
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
});
// A file the user picks, titled `title` and starting in `at`, or null; what it is for is checked in Rust.
ipcMain.handle("pick-file", async (event, { title, at }: { title: string; at?: string }) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const options = { title, message: title, defaultPath: at || app.getPath("home"), properties: ["openFile" as const] };
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
});
// Folders the user picks, several with `multi`, starting at `at` (`~/` is home); what they're for is checked in Rust.
async function pickFolders(window: BrowserWindow | null, { at, multi }: { at?: string; multi?: boolean } = {}): Promise<string[]> {
  const home = app.getPath("home");
  const defaultPath = at ? at.replace(/^~(?=\/|$)/, home) : home;
  const properties = ["openDirectory" as const, "createDirectory" as const, ...(multi ? ["multiSelections" as const] : [])];
  const picked = await (window ? dialog.showOpenDialog(window, { defaultPath, properties }) : dialog.showOpenDialog({ defaultPath, properties }));
  return picked.canceled ? [] : picked.filePaths;
}
ipcMain.handle("pick-folders", (event, options) => pickFolders(BrowserWindow.fromWebContents(event.sender), options));
// Brigadier Vault asks for Touch ID before showing or exporting a secret; without Touch ID (another system, or none
// enrolled) the flow goes on, as the vault's key is already the login keychain's.
ipcMain.handle("verify-identity", async (_event, reason: string) => {
  if (process.platform !== "darwin" || !systemPreferences.canPromptTouchID()) return { ok: true, unavailable: true };
  return systemPreferences.promptTouchID(String(reason).slice(0, 200)).then(() => ({ ok: true }), () => ({ ok: false, cancelled: true }));
});
ipcMain.on("text-undo", (event) => event.sender.undo());
// While Settings › Keyboard shortcuts records a press, the menu's own keys (⌘N, ⌘W…) don't fire either.
// While a device's screen has focus ("device", live.tsx), the menu's keys its card has too (edit, reload, zoom) are
// the device's; ⌘Q, ⌘W and the rest stay the menu's.
const CARD_KEYS = /^[zxcvar0=+-]$/i;
const onDevice = new WeakSet<Electron.WebContents>();
const heard = new WeakSet<Electron.WebContents>();
ipcMain.on("ignore-menu-keys", (event, on: boolean | "device") => {
  const contents = event.sender;
  if (on !== "device") return (onDevice.delete(contents), contents.setIgnoreMenuShortcuts(on));
  onDevice.add(contents);
  if (heard.has(contents)) return;
  heard.add(contents);
  contents.on("before-input-event", (_event, input) => onDevice.has(contents) && contents.setIgnoreMenuShortcuts((input.meta || input.control) && CARD_KEYS.test(input.key)));
});
// A web link opens in the browser: from window.open, or from the page once a click's wait is over (a push, then its PR page),
// and a Browser tab's page, which may be a local server's (http:), as the old app's Open in external browser.
ipcMain.on("open-link", (_event, url: string) => void openLink(url));
// Saves a copy of a sent file where the user picks, starting in Downloads, as the old image viewer's Download [D2098].
ipcMain.handle("save-attachment", async (event, at: string, name: string) => {
  const file = (await attachmentFile(dataDir, at)) ?? (await noteImage(dataDir, at)) ?? captureFile(at);
  if (!file) throw new Error("This file is no longer here");
  const window = BrowserWindow.fromWebContents(event.sender);
  // A shown name ("Image #1", "photo.png (2)") keeps the file's own extension.
  const named = name.toLowerCase().endsWith(path.extname(file).toLowerCase()) ? name : `${name}${path.extname(file)}`;
  const options = { title: captureFile(at) ? "Save As" : "Download image", defaultPath: path.join(app.getPath("downloads"), path.basename(named)) };
  const picked = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options));
  if (picked.canceled || !picked.filePath) return false;
  await copyFile(file, picked.filePath);
  return true;
});
// The page puts the traffic lights at its x, on the tab bar's line [new-design, D48].
ipcMain.on("traffic-lights", (event, x: number) => {
  if (process.platform === "darwin" && platform === "darwin") BrowserWindow.fromWebContents(event.sender)?.setWindowButtonPosition({ x, y: LIGHTS_Y });
});
// The trackpad's tap as the sidebar lands on a space, hides or snaps, or a row moves (NSHapticFeedbackPattern's: 0
// generic, 1 alignment, 2 level change); macOS only.
ipcMain.on("haptic", (_event, pattern: "generic" | "alignment" | "level") => panel()?.haptic?.(pattern === "level" ? 2 : pattern === "alignment" ? 1 : 0));
// The windows whose ⌘W closes a tab (the tab bar says so) [D360].
const closesTab = new WeakSet<Electron.WebContents>();
ipcMain.on("closes-tab", (event, on: boolean) => void (on ? closesTab.add(event.sender) : closesTab.delete(event.sender)));
// The windows with Peek open, which ⌘W closes first (browser/peek-view.tsx).
const peekOpen = new WeakSet<Electron.WebContents>();
ipcMain.on("peek-open", (event, on: boolean) => void (on ? peekOpen.add(event.sender) : peekOpen.delete(event.sender)));

/** What a menu or a device's window asks of the app: the front main window comes forward and does it; with none, a new one does. */
function toMain(command: string, args?: string[]): void {
  const main = frontMain();
  if (main) {
    bringForward(main);
    return main.webContents.send("menu", command, args);
  }
  // Made inside openWindow; its page hears menu commands from its first script on.
  app.once("browser-window-created", (_event, made) => made.webContents.once("did-finish-load", () => made.webContents.send("menu", command, args)));
  openWindow();
}
ipcMain.on("to-main", (_event, command: string, args?: string[]) => toMain(command, args));
// The first launch's window waits for its intro.
const openSettings = () => introSeen(dataDir) && toMain("settings", ["general"]);

// The standard menus plus File › New Chat (⌘N) [D184 D282] and Add project's: File › Open Folder… (⇧⌘O, the
// picker, several at once) and View › Add project…, each told to the page, which does the rest [D165].
function setMenu(): void {
  const tell = (window: BrowserWindow | undefined, command: string, paths?: string[]) => window?.webContents.send("menu", command, paths);
  // The page asks for it with its space (windows.ts); one closed to the menu bar comes back instead, and the first launch's waits for its intro.
  const newWindow = (window: BrowserWindow | undefined) => {
    const main = isMain(window) ? window : frontMain();
    if (main && !main.isVisible()) bringForward(main);
    else if (!main) openWindow();
    else if (introSeen(dataDir)) tell(main, "new-window");
  };
  const closeTabOrWindow = (window: BrowserWindow | undefined) => (window && (closesTab.has(window.webContents) || peekOpen.has(window.webContents)) ? tell(window, "close-tab") : window?.close());
  const openFolder = async (window: BrowserWindow | undefined) => {
    const paths = await pickFolders(window ?? null, { multi: true });
    if (paths.length > 0) tell(window, "open-folders", paths);
  };
  // macOS's standard app menu, with Settings… after About [D2022].
  const appMenu: Electron.MenuItemConstructorOptions = {
    label: APP_NAME,
    submenu: [
      { role: "about" },
      { type: "separator" },
      { label: "Settings…", accelerator: keysOf("settings"), click: openSettings },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      // Asks first while work runs (tray.ts); macOS's own quit (a shutdown, the Dock's Quit) doesn't come here.
      { label: `Quit ${APP_NAME}`, accelerator: "Command+Q", click: () => void askQuit() },
    ],
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [appMenu] : []),
      {
        label: "File",
        submenu: [
          { label: "New Chat", accelerator: keysOf("new-session"), click: (_item, window) => tell(window as BrowserWindow | undefined, "new-session") },
          { label: "New Window", accelerator: keysOf("new-window"), click: (_item, window) => newWindow(window as BrowserWindow | undefined) },
          { type: "separator" },
          { label: "Open Folder…", accelerator: keysOf("open-folder"), click: (_item, window) => void openFolder(window as BrowserWindow | undefined) },
          pageItem("print"),
          { type: "separator" },
          // Off the Mac there's no app menu: Settings… is here, on the same key.
          ...(process.platform === "darwin" ? [] : [{ label: "Settings…", accelerator: keysOf("settings"), click: openSettings }, { type: "separator" as const }]),
          // A window with a tab or page to close says so; anywhere else (Accounts, onboarding, Home's Chat tab with no Peek) ⌘W closes the window.
          { label: "Close", accelerator: keysOf("close"), click: (_item, window) => closeTabOrWindow(window as BrowserWindow | undefined) },
          ...(process.platform === "darwin" ? [] : [{ label: process.platform === "win32" ? "Exit" : "Quit", accelerator: process.platform === "win32" ? undefined : "Ctrl+Q", click: () => void askQuit() }]),
        ],
      },
      {
        role: "editMenu",
        submenu: [
          { label: "Undo", accelerator: keysOf("undo-archive"), click: (_item, window) => tell(window as BrowserWindow | undefined, "undo") },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          ...(process.platform === "darwin" ? [
            { role: "pasteAndMatchStyle" as const },
            { role: "delete" as const },
            { role: "selectAll" as const },
            { type: "separator" as const },
            { label: "Substitutions", submenu: [{ role: "showSubstitutions" as const }, { type: "separator" as const }, { role: "toggleSmartQuotes" as const }, { role: "toggleSmartDashes" as const }, { role: "toggleTextReplacement" as const }] },
            { label: "Speech", submenu: [{ role: "startSpeaking" as const }, { role: "stopSpeaking" as const }] },
          ] : [{ role: "delete" as const }, { type: "separator" as const }, { role: "selectAll" as const }]),
        ],
      },
      {
        label: "View",
        submenu: [
          { label: "Add project…", click: (_item, window) => tell(window as BrowserWindow | undefined, "add-project") },
          { type: "separator" },
          ...pageItems(),
          { type: "separator" },
          { role: "togglefullscreen" },
          { type: "separator" },
          { label: "Toggle Sidebar", accelerator: keysOf("sidebar"), click: (_item, window) => tell(window as BrowserWindow | undefined, "toggle-sidebar") },
          { label: "Toggle Summary", click: (_item, window) => tell(window as BrowserWindow | undefined, "toggle-summary") },
          { label: "Back", accelerator: keysOf("back"), click: (_item, window) => tell(window as BrowserWindow | undefined, "back") },
          { label: "Forward", accelerator: keysOf("forward"), click: (_item, window) => tell(window as BrowserWindow | undefined, "forward") },
        ],
      },
      { role: "help", submenu: [{ label: "Keyboard Shortcuts", accelerator: keysOf("shortcuts"), click: () => introSeen(dataDir) && toMain("settings", ["shortcuts"]) }, { label: "Send Feedback…", click: (_item, window) => tell(window as BrowserWindow | undefined, "feedback") }] },
      // macOS's own lists every window by its title, the page's "space · chat", the front one ticked; elsewhere the
      // main windows are listed here. Off macOS the stock Window menu has its own Close on the same key.
      process.platform === "darwin"
        ? { role: "windowMenu" as const }
        : {
            label: "Window",
            submenu: [
              { role: "minimize" as const },
              { role: "zoom" as const },
              { type: "separator" as const },
              ...mainWindows().map((each, at) => ({ label: each.getTitle(), type: "checkbox" as const, checked: at === 0, click: () => bringForward(each) })),
            ],
          },
    ]),
  );
}

// Folders opened with the app: Finder's Open With, the Dock, `open -a`; one that launches it comes before the window,
// so it waits for the page. The page takes them as ⇧⌘O's [D165, D2004], the front window's.
const opened: string[] = [];
app.on("open-file", (event, file) => {
  event.preventDefault();
  const page = frontMain()?.webContents;
  if (page && !page.isLoading()) page.send("menu", "open-folders", [file]);
  else opened.push(file);
});

// The same app page and frame policy in the main window and a detached device window.
function wire(window: BrowserWindow): void {
  guardMockupFrames(window.webContents);
  connect(window, socketPath);
}

void app.whenReady().then(async () => {
  await refuseUnsafeSwitches();
  serveWindows((route, near) => openWindow(route, false, near), () => introSeen(dataDir));
  serveNotices(panel);
  useLocationAddon(panel);
  usePasskeyAddon(panel);
  serveTray();
  serveScreens(panel, introColours.clear);
  serveDeviceWindows({ behind, origin: ORIGIN, title: APP_NAME, background: themeBackground, clear: introColours.clear, foreground: themeForeground, platform, wire, openLink, openMain: (route) => openWindow(route) });
  serveCaptures(dataDir);
  serveFiles();
  serveUpdates(dataDir);
  serveUi();
  serveMockupPages(dataDir, uiDist, theme);
  installBrowserHost(ORIGIN);
  serveDefaultBrowser(dataDir, () => openWindow());
  openWindow();
  setMenu();
  // Off macOS the Window menu lists the windows, so it's made again as they change.
  if (process.platform !== "darwin") onMains(setMenu);
});
