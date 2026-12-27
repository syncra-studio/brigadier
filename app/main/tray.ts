// The menu bar's Brigadier item, as the old app had it (its electron/main/tray.ts): Open Brigadier, the sessions
// running now (the page says which), Quit Brigadier. It is there from the start, which is what lets closing the
// window keep the app running, out of the Dock until the window shows again. Windows' notification area has it too, and
// closing hides there as well; on Linux closing quits, since a desktop without a tray host (GNOME without AppIndicator)
// would leave no way back, and asks first while work runs, which a quit stops [D90].
// While agents use the computer or wait in line for it, the icon wears a dot and the menu names each one's chat, with
// Stop and Open chat [D907, D957].
// While sessions need you, it wears the dot and their count, the Dock badge's (notices.ts).
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { app, type BrowserWindow, dialog, type DownloadItem, ipcMain, Menu, nativeImage, powerMonitor, screen, session, type Session, Tray } from "electron";

import { cliPath } from "./daemon";
import { frontMain, mainCount, mainWindows, showChat } from "./windows";

/** A menu bar icon's height on macOS, in points: it draws the PNG by height, in its text colour. */
const ICON_POINTS = 18;
/** Longest title the Running list shows before cutting it with "…". */
const TITLE_CHARS = 48;

/** The app's own icon off macOS, for the item and the window, which a dev run has no packaged one for. */
const OWN_ICON = path.join(__dirname, `../icons/${process.platform === "win32" ? "icon.ico" : "icon.png"}`);

/**
 * The icon.ico image nearest `size` px. Windows draws the taskbar's 24 px button from the window's big icon, 32 px when
 * given the file, and that scaling blurs the stripes, so the window gets the taskbar's own size.
 */
function icoImage(size: number): Electron.NativeImage {
  const ico = readFileSync(OWN_ICON);
  const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ({
    size: ico[6 + 16 * i] || 256,
    length: ico.readUInt32LE(14 + 16 * i),
    offset: ico.readUInt32LE(18 + 16 * i),
  }));
  const best = entries.reduce((a, b) => (Math.abs(b.size - size) < Math.abs(a.size - size) ? b : a));
  return nativeImage.createFromBuffer(ico.subarray(best.offset, best.offset + best.length));
}

// Held here: a tray nobody holds is collected, and leaves the menu bar.
let tray: Tray | null = null;
let ensureTray: () => void = () => {};
let quitting = false;
let icons: { idle: Electron.NativeImage; using: Electron.NativeImage } | null = null;
let running: { id: string; title: string }[] = [];
let using: { id: string; chat: string; title: string; queued: boolean }[] = [];
let needs = 0;
/** The browser's downloads, until done: a Quit ends them too. */
const downloads = new Set<DownloadItem>();
let menuScheduled = false;
let lastMenuSig = "";
let lastIconActive: boolean | null = null;
let lastTitle: string | null = null;

const cut = (text: string) => {
  const characters = [...text];
  return characters.length > TITLE_CHARS ? `${characters.slice(0, TITLE_CHARS - 1).join("").trimEnd()}…` : text;
};

function showMain(): void {
  for (const window of mainWindows()) cancelHide(window);
  const main = frontMain();
  if (!main) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

/** Opens a session in its window, else the front one, as a notice's click does (windows.ts). */
const openSession = (id: string) => showChat(id, () => undefined);

/** Stops clicked while the page loads, when nothing hears them: sent once it says who uses the computer, its listener up. */
const stops: string[] = [];

function stopComputer(id: string): void {
  const main = frontMain();
  if (main?.webContents.isLoading()) stops.push(id);
  else main?.webContents.send("computer-stop", id);
}

function flushMenu(): void {
  menuScheduled = false;
  if (!tray) return;
  const active = using.length > 0 || (needs > 0 && process.platform !== "win32");
  if (icons && active !== lastIconActive) {
    lastIconActive = active;
    tray.setImage(active ? icons.using : icons.idle);
  }
  if (process.platform === "darwin") {
    const title = needs > 0 ? String(needs) : "";
    if (title !== lastTitle) {
      lastTitle = title;
      tray.setTitle(title, { fontType: "monospacedDigit" });
    }
  }
  const sig = JSON.stringify([using, running]);
  if (sig === lastMenuSig) return;
  lastMenuSig = sig;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...using.flatMap((user) => [
        { label: cut(`${user.queued ? "Waiting for your computer" : "Using your computer"} · ${user.title}`), enabled: false },
        // The page stops it, as the composer's Stop: the turn ends and lets the computer go [D907].
        { label: cut(`Stop “${user.title}”`), click: () => stopComputer(user.id) },
        { label: "Open chat", click: () => openSession(user.chat) },
      ]),
      ...(using.length > 0 ? [{ type: "separator" as const }] : []),
      { label: "Open Brigadier", click: showMain },
      { type: "separator" },
      ...(running.length === 0
        ? []
        : [
            { label: "Running", enabled: false },
            ...running.map(({ id, title }) => ({
              label: cut(title),
              click: () => openSession(id),
            })),
            { type: "separator" as const },
          ]),
      { label: "Quit Brigadier", click: () => void askQuit() },
    ]),
  );
}

function setMenu(): void {
  if (menuScheduled) return;
  menuScheduled = true;
  queueMicrotask(flushMenu);
}

/** The item, once the app is ready. A desktop with no menu bar host just has no item, and closing the window is a Quit. */
export function serveTray(): void {
  // Every Quit asks first, the Dock's too, but one already answered, an update's restart and a shut down or log out.
  app.on("before-quit", (event) => {
    if (quitting || mainCount() === 0) return void (quitting = true);
    event.preventDefault();
    void askQuit();
  });
  powerMonitor.on("shutdown", allowQuit);
  const watch = (target: Session) =>
    target.on("will-download", (_event, item) => {
      downloads.add(item);
      item.once("done", () => downloads.delete(item));
    });
  watch(session.defaultSession);
  app.on("session-created", watch);
  app.on("activate", showMain);
  app.on("second-instance", showMain);
  ipcMain.on("running", (_event, sessions: typeof running) => ((running = sessions), setMenu()));
  ipcMain.on("using-computer", (event, users: typeof using) => {
    using = users;
    setMenu();
    for (const id of stops.splice(0)) event.sender.send("computer-stop", id);
  });
  ipcMain.on("badge", (_event, count: number) => ((needs = count), setMenu()));
  // A test copy started behind the user's windows stays there (main.ts).
  ipcMain.on("show-window", () => process.env.BRIGADIER_BEHIND === "1" || showMain());
  // Decoding tray PNG/ICO icons and creating the native status item takes ~40 ms synchronously: defer until after the
  // first window has loaded so it never delays openWindow() or blocks app:// asset serving, with a fallback if no window loads.
  let created = false;
  const createTray = (): void => {
    if (created || quitting) return;
    created = true;
    try {
      const icon = (name: string) => {
        const png = readFileSync(path.join(__dirname, `../icons/${name}`));
        const raw = nativeImage.createFromBuffer(png);
        const image = raw.getSize().height === ICON_POINTS ? raw : nativeImage.createFromBuffer(png, { scaleFactor: raw.getSize().height / ICON_POINTS });
        image.setTemplateImage(true);
        return image;
      };
      // The black mark is macOS's template image; elsewhere the app's own icon, as the old app had on Windows. Linux's
      // comes cut for a tray's 24 px, with its @2x, since a desktop shrinking the 512 px one blurs the stripes (scripts/icons).
      if (process.platform === "darwin") icons = { idle: icon("tray.png"), using: icon("tray-active.png") };
      else {
        const own = nativeImage.createFromPath(process.platform === "linux" ? path.join(__dirname, "../icons/tray-linux.png") : OWN_ICON);
        const active = process.platform === "win32" ? nativeImage.createFromPath(path.join(__dirname, "../icons/tray-win-active.ico")) : own;
        icons = { idle: own, using: active.isEmpty() ? own : active };
      }
      tray = new Tray(icons.idle);
      tray.setToolTip(app.getName());
      // A click on Windows' item opens the app, as there; its menu is on the right button.
      if (process.platform === "win32") tray.on("click", showMain);
      setMenu();
    } catch (error) {
      console.warn("menu-bar item unavailable", error);
    }
  };
  ensureTray = createTray;
  app.once("browser-window-created", (_event, made) => {
    made.webContents.once("did-finish-load", () => setImmediate(createTray));
  });
  setTimeout(createTray, 500).unref();
}

/** Lets the windows close and the app quit, for the update's restart, which closes them before `before-quit` (update.ts). */
export const allowQuit = () => void (quitting = true);
const quit = () => (allowQuit(), app.quit());

/** Windows leaving full screen to hide, each with its hide: a second close waits on the same one, a show cancels it. */
const hiding = new Map<BrowserWindow, () => void>();

function cancelHide(window: BrowserWindow): void {
  const hide = hiding.get(window);
  if (!hide) return;
  hiding.delete(window);
  window.off("leave-full-screen", hide);
}

/** Hides a main window behind the item, and the Dock icon with it. */
function hideToTray(window: BrowserWindow): void {
  const hide = () => {
    hiding.delete(window);
    window.hide();
    app.dock?.hide();
  };
  if (hiding.has(window)) return;
  // Hidden while full screen, macOS brings it back square, without its buttons and stuck in place: it leaves full screen first.
  if (!window.isFullScreen()) return hide();
  hiding.set(window, hide);
  window.once("leave-full-screen", hide);
  window.setFullScreen(false);
}

let asking = false;
const NONE = { chats: 0, workers: 0, background: 0 };

/** What a real Quit would end, as Rust counts it (`brigadier quit --check`); none when it can't say. */
const working = () =>
  new Promise<typeof NONE>((resolve) =>
    execFile(cliPath, ["quit", "--check"], { timeout: 5000, windowsHide: true }, (error, stdout) => {
      try {
        resolve(error ? NONE : { ...NONE, ...(JSON.parse(stdout) as Partial<typeof NONE>) });
      } catch {
        resolve(NONE);
      }
    }),
  );
const count = (n: number, one: string, many = `${one}s`) => n > 0 && `${n} ${n === 1 ? one : many}`;

/**
 * The user's Quit (the app menu, ⌘Q, the item's, the Dock's, closing the last window with no item to hide behind): with
 * work running it asks first, keeping it running behind the item by default. An update's restart, a shutdown, a log out,
 * app.exit and a signal quit as before.
 */
export async function askQuit(): Promise<void> {
  if (asking) return;
  asking = true;
  const { chats, workers, background } = await working();
  const fetching = [...downloads].filter((item) => item.getState() === "progressing").length;
  const parts = [count(chats, "chat"), count(workers, "worker"), count(background, "background command"), count(fetching, "download")].filter((part) => part !== false);
  if (parts.length === 0) {
    asking = false;
    return quit();
  }
  // Hidden off Linux only, where closing quits (keepOnClose).
  if (process.platform !== "linux") ensureTray();
  const keep = tray !== null && process.platform !== "linux";
  const where = process.platform === "darwin" ? "the menu bar" : "the notification area";
  const buttons = [...(keep ? [`Keep running in ${where}`] : []), "Stop and quit", "Cancel"];
  const words = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const busy = chats + workers + background + fetching > 1;
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: `${words} ${busy ? "are" : "is"} still running`,
    detail: `Quitting stops ${busy ? "them" : "it"}.${keep ? ` Brigadier can keep running in ${where} instead.` : ""}`,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  }).finally(() => (asking = false));
  if (buttons[response] === "Stop and quit") quit();
  else if (keep && response === 0) for (const window of mainWindows()) hideToTray(window);
}

/** Closing the app's last window hides it, and the Dock icon with it, while the item can bring it back, else quits as the user's Quit does; any other just closes. */
export function keepOnClose(window: BrowserWindow): void {
  // shortcut: sized for the screen it opens on; a move to a screen of another scale keeps it until the next launch.
  if (process.platform === "win32") window.setIcon(icoImage(Math.round(24 * screen.getDisplayMatching(window.getBounds()).scaleFactor)));
  else if (process.platform !== "darwin") window.setIcon(OWN_ICON);
  window.on("close", (event) => {
    if (quitting || mainCount() > 1) return;
    event.preventDefault();
    if (process.platform !== "linux") ensureTray();
    if (tray && process.platform !== "linux") hideToTray(window);
    else void askQuit();
  });
  window.on("show", () => {
    if (app.dock && !app.dock.isVisible()) void app.dock.show();
  });
}
