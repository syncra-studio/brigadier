// A focused <webview> holds the keyboard: a key goes to its page first and the host page never sees it. The
// shortcuts that run the browser, its tabs and the app around them are taken here, before the page, and go on as the
// menu's items do. Every other key stays the page's: ⌘B, ⌘/ or ⌘S in an editor, ⌘← in a field, typing.
// One the page leaves unhandled still reaches the app menu.
import { type BrowserWindow, type Input, ipcMain, type MenuItemConstructorOptions, type WebContents, webContents } from "electron";

import { fromAppPage, isAppPage } from "./appPage";

type Press = Pick<Input, "type" | "key" | "code" | "meta" | "control" | "alt" | "shift" | "isComposing">;

/** ⌘ and the key, as the character it types: a menu accelerator follows the layout, not the physical key. */
const COMMAND: Record<string, string> = {
  t: "new", w: "close", l: "address", f: "find", g: "find-next", r: "reload",
  "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "0": "zoom-reset",
  "[": "back", "]": "forward",
  k: "search", j: "terminal", d: "bookmark", e: "ask-page", [process.platform === "darwin" ? "y" : "h"]: "library",
  ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [String(index + 1), `session-${index + 1}`])),
};
const COMMAND_SHIFT: Record<string, string> = {
  t: "reopen", r: "force-reload", g: "find-previous",
  "=": "zoom-in", "+": "zoom-in",
  "[": "previous", "{": "previous", "]": "next", "}": "next",
  u: "scheduled", m: "new-note", e: "show-files", a: "archive", k: "clear", p: "command-palette", b: "focus-sidebar",
};
const COMMAND_ALT: Record<string, string> = {
  w: "close-others",
  arrowleft: "previous-tab", arrowright: "next-tab",
  arrowup: "previous-session", arrowdown: "next-session",
  a: "next-waiting", b: "right-panel", p: "pin", r: "rename",
  ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [String(index + 1), `profile-${index + 1}`])),
};

/** What the key types, lowercase. Alt changes the character and layouts move the digits, so those read the key's place. */
function typed({ key, code, alt }: Press): string {
  const place = /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase() ?? /^Digit(\d)$/.exec(code)?.[1];
  if (alt) return place ?? key.toLowerCase();
  if (key.length === 1 && key >= " " && key <= "~" && !code.startsWith("Digit")) return key.toLowerCase();
  return place ?? key.toLowerCase();
}

/** The name of a press the app takes ahead of the page; null for one the page keeps. `peek`: the page is Peek's, whose ⌘O makes it a tab. */
export function guestKey(press: Press, mac = process.platform === "darwin", peek = false): string | null {
  if (press.type !== "keyDown" || press.isComposing) return null;
  const { meta, control, alt, shift } = press;
  // ⌃1–9 show a space; Alt+1–9 off macOS, where Ctrl+1–9 show a chat.
  const digit = /^Digit([1-9])$/.exec(press.code)?.[1];
  if (digit && !shift && !meta && (mac ? control && !alt : alt && !control)) return `space-${digit}`;
  if (control && !meta && !alt) {
    if (press.code === "Tab") return shift ? "cycle-previous" : "cycle-next";
    if (press.code === "Backquote") return shift ? "new-terminal" : "terminal-alternate";
    if (mac) return null;
  }
  const arrow = /^Arrow(Left|Right)$/.exec(press.code)?.[1];
  if (arrow && (mac ? control && meta && !alt && !shift : alt && shift && !control && !meta)) return arrow === "Left" ? "previous-space" : "next-space";
  // Off macOS without Ctrl, whose Ctrl+Shift+C copies a terminal's selection.
  if (press.code === "KeyC" && shift && !control && (mac ? meta && !alt : alt && !meta)) return "copy-current";
  const primary = mac ? meta && !control : control && !meta;
  if (!primary) return null;
  if (peek && !alt && !shift && typed(press) === "o") return "peek-tab";
  const table = alt ? (shift ? null : COMMAND_ALT) : shift ? COMMAND_SHIFT : COMMAND;
  return table?.[typed(press)] ?? null;
}

/** The app menu's items for the page in front, by the name its key has: what each does to a window with no tabs of its own (a sign-in popup). */
const PAGE_ITEMS: Record<string, { label: string; accelerator: string; run: (contents: WebContents) => void }> = {
  print: { label: "Print…", accelerator: "CmdOrCtrl+P", run: (contents) => contents.print() },
  reload: { label: "Reload Page", accelerator: "CmdOrCtrl+R", run: (contents) => contents.reload() },
  "force-reload": { label: "Force Reload Page", accelerator: "Shift+CmdOrCtrl+R", run: (contents) => contents.reloadIgnoringCache() },
  devtools: { label: "Toggle Developer Tools", accelerator: process.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I", run: (contents) => contents.toggleDevTools() },
  "zoom-reset": { label: "Actual Size", accelerator: "CmdOrCtrl+0", run: (contents) => contents.setZoomLevel(0) },
  "zoom-in": { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", run: (contents) => contents.setZoomLevel(contents.getZoomLevel() + 0.5) },
  "zoom-out": { label: "Zoom Out", accelerator: "CmdOrCtrl+-", run: (contents) => contents.setZoomLevel(contents.getZoomLevel() - 0.5) },
};
/** With no page in front these are the app's own; reloading or printing it is never what was asked. */
const APP_TOO = ["devtools", "zoom-reset", "zoom-in", "zoom-out"];

export function pageItem(name: string): MenuItemConstructorOptions {
  const { label, accelerator, run } = PAGE_ITEMS[name]!;
  return {
    label,
    accelerator,
    click: (_item, window) => {
      const contents = (window as BrowserWindow | undefined)?.webContents;
      if (!contents) return;
      if (isAppPage(contents.getURL())) contents.send("brigadier:guest-shortcut", name);
      else run(contents);
    },
  };
}

/** The View menu's: the page in front takes them, never the app around it. */
export const pageItems = (): MenuItemConstructorOptions[] => [
  ...["reload", "force-reload", "devtools"].map(pageItem),
  { type: "separator" },
  ...["zoom-reset", "zoom-in", "zoom-out"].map(pageItem),
];

/** The pages Peek shows now: ⌘O is any other page's own. */
const peeks = new WeakSet<WebContents>();

/** The app's page tells which of its guests is Peek's (the UI's browser/peek-view.tsx), and which menu items no page took. */
export function installPeekKeys(): void {
  ipcMain.on("brigadier:peek-guest", (event, id: unknown, on: unknown) => {
    const guest = typeof id === "number" ? webContents.fromId(id) : undefined;
    if (!fromAppPage(event) || !guest || guest.hostWebContents?.id !== event.sender.id) return;
    if (on === true) peeks.add(guest);
    else peeks.delete(guest);
  });
  // No page in front took a menu item.
  ipcMain.on("brigadier:page-item-left", (event, name: unknown) => {
    if (fromAppPage(event) && typeof name === "string" && APP_TOO.includes(name)) PAGE_ITEMS[name]!.run(event.sender);
  });
}

export function installGuestKeys(guest: WebContents): void {
  guest.on("before-input-event", (event, input) => {
    // Not taken: the page's own Esc still happens; the find bar only hears of it.
    if (input.type === "keyDown" && input.key === "Escape") guest.hostWebContents?.send("brigadier:guest-escape", { from: guest.id });
    const key = guestKey(input, undefined, peeks.has(guest));
    if (!key) return;
    event.preventDefault();
    // Sent first: what the shortcut does may be to put the keyboard in a field of the app (the layer's takeKeyboard).
    guest.hostWebContents?.send("brigadier:guest-key");
    guest.hostWebContents?.send("brigadier:guest-shortcut", key);
  });
}
