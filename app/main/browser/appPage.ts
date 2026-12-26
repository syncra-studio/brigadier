// What counts as the app's own page, the one thing that gets the shell's IPC. A guest has no preload to reach
// it with; these checks hold if that ever stops being so, or if a window of ours is sent somewhere else.
import path from "node:path";

import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, shell, webContents, type WebContents } from "electron";

/** Plain message returned when a tab's renderer process crashed. */
export const PAGE_CRASHED = "This page crashed. Reload or open another URL.";

const CRASH_ERROR = /Render frame was disposed|Inspected target navigated or closed|Target closed|Session closed/i;

export const isCrashError = (error: unknown): boolean =>
  CRASH_ERROR.test(error instanceof Error ? error.message : String(error));

/** Throws a plain error when `guest` is closed or its renderer crashed. */
export function assertGuestAlive(guest: WebContents): void {
  if (guest.isDestroyed()) throw new Error("That page is gone.");
  if (guest.isCrashed()) throw new Error(PAGE_CRASHED);
}

/** Turns raw dead-frame or detached-debugger errors into plain words when `guest` crashed or closed. */
export function mapCrashError(guest: WebContents, error: unknown): never {
  if (guest.isDestroyed()) throw new Error("That page is gone.");
  if (guest.isCrashed() || isCrashError(error)) throw new Error(PAGE_CRASHED);
  throw error;
}

/**
 * Protects every WebContents against Electron native crashes and stuck debuggers after its renderer dies:
 * `enableDeviceEmulation`/`disableDeviceEmulation` dereference a null RenderWidgetHost (SIGSEGV on 45.8.0 and 45.8.2),
 * and an attached debugger stays attached while later `sendCommand` calls hang forever unless detached.
 */
export function guardWebContents(contents: WebContents): void {
  const enable = contents.enableDeviceEmulation.bind(contents);
  const disable = contents.disableDeviceEmulation.bind(contents);
  contents.enableDeviceEmulation = (params) => {
    if (!contents.isDestroyed() && !contents.isCrashed()) enable(params);
  };
  contents.disableDeviceEmulation = () => {
    if (!contents.isDestroyed() && !contents.isCrashed()) disable();
  };
  const dbg = contents.debugger;
  const send = dbg.sendCommand.bind(dbg);
  dbg.sendCommand = (method, commandParams, sessionId) =>
    contents.isDestroyed()
      ? Promise.reject(new Error("That page is gone."))
      : contents.isCrashed()
        ? Promise.reject(new Error(PAGE_CRASHED))
        : send(method, commandParams, sessionId);
  contents.on("render-process-gone", () => {
    if (!contents.isDestroyed() && dbg.isAttached()) {
      try {
        dbg.detach();
      } catch {}
    }
  });
}

let page: URL | null = null;

/** The app's page lives at `origin` (main.ts's ORIGIN). */
export function setAppPage(origin: string): void {
  page = new URL(origin);
}

/** By scheme and host, since Node gives `app:` an origin of "null". */
export function isAppPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return page !== null && parsed.protocol === page.protocol && parsed.host === page.host;
  } catch {
    return false;
  }
}

/** The top frame of one of the app's windows, showing the app's page. A popup is a window too, so the address counts. */
export function fromAppPage(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  return event.sender.getType() === "window" && frame !== null && frame.parent === null && isAppPage(frame.url);
}

/** Sends to one app window (the focused one if it's ours, else the first), avoiding duplicate Rust writes across windows. */
export function toOneAppPage(channel: string, payload: unknown): void {
  const focused = BrowserWindow.getFocusedWindow()?.webContents;
  if (focused && !focused.isDestroyed() && focused.getType() === "window" && isAppPage(focused.getURL())) {
    focused.send(channel, payload);
    return;
  }
  for (const contents of webContents.getAllWebContents()) {
    if (contents.getType() === "window" && isAppPage(contents.getURL())) {
      contents.send(channel, payload);
      return;
    }
  }
}

/** Sends to the app's own windows, for what no one page owns (a profile's cookies). */
export function toAppPages(channel: string, payload: unknown): void {
  for (const contents of webContents.getAllWebContents()) {
    if (contents.getType() === "window" && isAppPage(contents.getURL())) contents.send(channel, payload);
  }
}

const refused = (channel: string, event: IpcMainEvent | IpcMainInvokeEvent) =>
  console.warn("IPC refused:", channel, event.sender.id, event.senderFrame?.url ?? null);

export function handleFromApp(channel: string, handler: (event: IpcMainInvokeEvent, ...args: never[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (fromAppPage(event)) return handler(event, ...(args as never[]));
    refused(channel, event);
    throw new Error(`${channel} is for the app's own page`);
  });
}

const REFUSED_SWITCHES = ["remote-debugging-port", "remote-debugging-pipe", "no-sandbox", "disable-web-security"];
const LINUX_DEB_URL = "https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier_amd64.deb";

/** Whether a packaged launch carries a refused flag; checked before starting background work ahead of `whenReady`. */
export function hasUnsafeSwitch(): boolean {
  return app.isPackaged && REFUSED_SWITCHES.some((name) => app.commandLine.hasSwitch(name));
}

/** A packaged app won't run with a debug port or with a page's protections off, so a shell can't undo them on the user's signed-in pages. */
export async function refuseUnsafeSwitches(): Promise<void> {
  if (!app.isPackaged) return;
  const given = REFUSED_SWITCHES.find((name) => app.commandLine.hasSwitch(name));
  if (!given) return;
  const linuxSandbox = process.platform === "linux" && given === "no-sandbox";
  console.error(
    linuxSandbox
      ? `brigadier: refusing to start with --no-sandbox; on Ubuntu 24.04 and later, install the .deb package (${LINUX_DEB_URL})`
      : `brigadier: refusing to start with --${given}`,
  );
  if (linuxSandbox && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    const { response } = await dialog.showMessageBox({
      type: "info",
      title: "Brigadier",
      icon: path.join(__dirname, "../../icons/icon.png"),
      message: "Install Brigadier from the .deb package",
      detail: "Ubuntu blocks the AppImage from protecting your signed-in web pages. Install the .deb package instead, which sets this up for you.",
      buttons: ["Download .deb", "Quit"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) await shell.openExternal(LINUX_DEB_URL).catch(() => {});
  }
  app.exit(1);
  return new Promise(() => {});
}
