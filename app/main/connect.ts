import path from "node:path";

import { fromAppPage } from "./browser/appPage";
import { startDaemon } from "./daemon";

import { type BrowserWindow, MessageChannelMain, type MessagePortMain, utilityProcess, type UtilityProcess } from "electron";

/**
 * Wires `window`'s page to the daemon: its own socket in a utility process, pre-connected on fork so the daemon
 * handshake runs in parallel with page load, handed to the page as soon as its listener is ready (or on load), and
 * wired again on each reload; gone with the window.
 */
export function connect(window: BrowserWindow, socketPath: string): void {
  let utility: UtilityProcess;
  let pending: MessagePortMain | null = null;
  let wired = false;

  const prepare = (): MessagePortMain => {
    const { port1, port2 } = new MessageChannelMain();
    utility.postMessage(null, [port1]);
    return port2;
  };

  const deliver = (): void => {
    if (window.isDestroyed()) return;
    const port2 = pending ?? prepare();
    pending = null;
    // A crashed or swapping page throws "Render frame was disposed"; its next load wires again.
    try {
      window.webContents.postMessage("daemon-port", null, [port2]);
    } catch (error) {
      port2.close();
      console.warn("Page not ready for the daemon port:", error);
      return;
    }
    wired = true;
  };

  const fork = (): void => {
    utility = utilityProcess.fork(path.join(__dirname, "socket.js"), [socketPath]);
    pending = prepare();
    utility.on("message", (message) => message === "down" && startDaemon());
    // A dead utility process must not leave the page showing a stale "connected".
    utility.once("exit", () => {
      if (window.isDestroyed()) return;
      pending?.close();
      pending = null;
      fork();
      if (wired) deliver();
    });
  };

  fork();
  // A fresh top-level document (reload, Try again, crash recovery) needs a fresh port and snapshot once its listener is up.
  window.webContents.on("did-navigate", () => {
    wired = false;
  });
  window.webContents.on("render-process-gone", () => {
    wired = false;
  });
  window.webContents.ipc.on("daemon-port-ready", (event) => {
    if (fromAppPage(event) && !wired) deliver();
  });
  window.webContents.on("did-finish-load", () => {
    if (!wired) deliver();
  });
  window.on("closed", () => {
    pending?.close();
    pending = null;
    utility.kill();
  });
}
