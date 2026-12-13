import { BrowserWindow, ipcMain, screen } from "electron";

/*
 * The main windows (owner, 2026-12-13): several, each with its own space and chat, and a chat open in one at a time.
 * Each page says which chat it shows; every page hears the chats the others show, so their rows wear a mark, and a pick
 * of one brings its window forward. Anything that opens a chat (a notice, the menu bar, a link) goes to its window, else
 * the front one.
 */

/** The main windows, front first: the one last focused leads. */
const mains: BrowserWindow[] = [];
/** The chat each main window's page shows, by its page's id. */
const shows = new Map<number, string>();
const changed: (() => void)[] = [];
/** How far a new window opens off the one it came from, down and right, as macOS steps them. */
const STEP = 28;

const live = () => mains.filter((each) => !each.isDestroyed());
/** The main windows open now, front first. */
export const mainWindows = live;
export const frontMain = (): BrowserWindow | null => live()[0] ?? null;
export const mainCount = () => live().length;
export const isMain = (window: BrowserWindow | null | undefined): window is BrowserWindow => !!window && live().includes(window);
/** The first main window still open: it alone keeps the detached device windows (device-windows.ts). */
export const oldestMain = (): BrowserWindow | null => live().sort((a, b) => a.id - b.id)[0] ?? null;
/** The window that shows `chat`, else the front one. */
export const mainFor = (chat: string): BrowserWindow | null => live().find((each) => shows.get(each.webContents.id) === chat) ?? frontMain();
/** Runs `then` when a main window opens, comes to the front, retitles or closes. */
export const onMains = (then: () => void) => void changed.push(then);

/** A test copy (BRIGADIER_BEHIND=1) stays behind the user's windows, unless the user's own ask came with the app in front. */
export function bringForward(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  if (process.env.BRIGADIER_BEHIND === "1" && BrowserWindow.getFocusedWindow() === null) return void window.showInactive();
  window.show();
  window.focus();
}

/** Every page hears the chats the other windows show. */
function tell(): void {
  for (const window of live()) {
    const mine = window.webContents.id;
    window.webContents.send("windows", [...shows].filter(([page, chat]) => page !== mine && chat).map(([, chat]) => chat));
  }
  for (const then of changed) then();
}

/** A new main window, made by main.ts, joins the front. */
export function addMain(window: BrowserWindow): void {
  const page = window.webContents.id;
  mains.unshift(window);
  window.on("focus", () => {
    mains.splice(mains.indexOf(window), 1);
    mains.unshift(window);
    for (const then of changed) then();
  });
  window.on("page-title-updated", () => setImmediate(() => changed.forEach((then) => then())));
  window.on("closed", () => {
    mains.splice(mains.indexOf(window), 1);
    shows.delete(page);
    tell();
  });
  // A reload starts on whatever chat its page says next.
  window.webContents.on("did-finish-load", tell);
}

/** Opens `chat` where it is, else in the front window, else in a new one (`open`). */
export function showChat(chat: string, open: (route: string) => void): void {
  const window = mainFor(chat);
  if (!window) return open(`#thread/${encodeURIComponent(chat)}`);
  bringForward(window);
  window.webContents.send("notice-click", chat);
}

/** Where a window opened from `from` goes: a step down and right, back to the top left of its screen once that runs off it. */
export function nextTo(from: BrowserWindow | null): Electron.Rectangle | undefined {
  if (!from) return undefined;
  const { x, y, width, height } = from.getBounds();
  const area = screen.getDisplayMatching(from.getBounds()).workArea;
  const fits = x + STEP + width <= area.x + area.width && y + STEP + height <= area.y + area.height;
  return { x: fits ? x + STEP : area.x, y: fits ? y + STEP : area.y, width, height };
}

/**
 * `open` makes a main window at a route, `near` a window; `ready` says whether one may open now (not before the intro is
 * over).
 */
export function serveWindows(open: (route: string, near: BrowserWindow | null) => void, ready: () => boolean): void {
  ipcMain.on("window-shows", (event, chat: string | null) => {
    const page = event.sender.id;
    if (chat) shows.set(page, chat);
    else shows.delete(page);
    tell();
  });
  // A row's mark: the window that has the chat comes forward.
  ipcMain.on("focus-chat", (_event, chat: string) => {
    const window = live().find((each) => shows.get(each.webContents.id) === chat);
    if (window) bringForward(window);
  });
  // File › New Window, a chat's Open in New Window: on the asking window's space, a step off it.
  ipcMain.on("open-window", (event, { space, chat }: { space?: string; chat?: string }) => {
    if (!ready()) return;
    open(`?space=${encodeURIComponent(space ?? "")}${chat ? `#thread/${encodeURIComponent(chat)}` : ""}`, BrowserWindow.fromWebContents(event.sender));
  });
}
