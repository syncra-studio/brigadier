// What counts as the app's own page, the one thing that gets the shell's IPC. A guest has no preload to reach
// it with; these checks hold if that ever stops being so, or if a window of ours is sent somewhere else.
import path from "node:path";

import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, shell, webContents } from "electron";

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
