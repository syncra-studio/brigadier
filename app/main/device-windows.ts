import path from "node:path";

import { reloadAfterCrash } from "./crashes";
import { reshapeScreens, type Shown } from "./screens";
import { mainFor, mainWindows, oldestMain, onMains, showChat } from "./windows";

import { app, BrowserWindow, ipcMain, nativeImage, screen, shell } from "electron";

/*
 * Device windows (simulator.md "Several device views at once", D57): one device each, its page at `?device=`, wired as
 * the main window is, so it has its own socket and watch. The main page keeps them to the layouts Rust holds (device/views.ts),
 * every project's whichever it shows (owner, 2026-12-07): it sends the list, and hears a window closed, moved or resized.
 * With several main windows, the first one open keeps them; another's list waits for its turn.
 */
/** `pip`: a picture in picture, a small frameless window above every app ("Bare phone, v3"); `corner`, where a new one goes. */
type DeviceBounds = { device: string; x: number; y: number; w: number; h: number; session?: string; pip?: boolean; corner?: string };
/** A device window's page: the device, and the session whose layout it is in. */
const pageOf = (origin: string, { device, session = "", pip }: { device: string; session?: string; pip?: boolean }) =>
  `${origin}/?device=${encodeURIComponent(device)}&session=${encodeURIComponent(session)}${pip ? "&pip=1" : ""}`;
/**
 * What a device window takes from the main window's: the app's origin, title and theme, the page's wiring, links' way
 * out; `behind` for a test copy, whose windows open behind the user's, as its main window does.
 */
type Kit = { behind?: boolean; origin: string; title: string; background: string; clear: string; foreground: string; platform: string; wire: (window: BrowserWindow) => void; openLink: (url: string) => void; openMain: (route: string) => void };
const deviceWindows = new Map<string, BrowserWindow>();
// The main page that keeps them in line with the layout; with none (its renderer died) there's none to close them.
const keeper = () => oldestMain()?.webContents ?? null;
// Each main page's last list, by its page's id: the next keeper's is placed as it takes over.
const lists = new Map<number, DeviceBounds[]>();
// The layout: the keeper's windows, and every main page's own chat's PiPs, so a PiP opens from any window; none
// till the keeper has told its list.
function layout(): DeviceBounds[] | undefined {
  const keep = keeper()?.id;
  if (keep === undefined || !lists.has(keep)) return undefined;
  const pages = mainWindows().map((each) => each.webContents.id).sort((a, b) => Number(b === keep) - Number(a === keep));
  const all = pages.flatMap((page) => (lists.get(page) ?? []).filter((each) => each.pip || page === keep));
  return all.filter((each, at) => all.findIndex((other) => other.device === each.device) === at);
}
// Where a device window's moves and close are told: a PiP's to the main page showing its chat, which keeps it.
const toldOf = (window: BrowserWindow) => (pips.has(window) ? mainFor(sessionOf.get(window) ?? "")?.webContents : keeper());
// Each one's session: its moves and close go to that session's layout.
const sessionOf = new WeakMap<BrowserWindow, string>();
// The pictures in picture among them.
const pips = new WeakSet<BrowserWindow>();
// PiPs being dragged by their page: their place is told once let go.
const dragging = new WeakSet<BrowserWindow>();
// Each window's phone shape, for a turn and macOS's own resize (keep below): its stage's ratio, the window's extras round
// it and its corner; and the screen's turn once the window has turned. And those the user is resizing now, with the edges they hold.
type Shape = { ratio: number; extraW: number; extraH: number; x: number; y: number; zoomed?: boolean; turn?: number };
const shapes = new WeakMap<BrowserWindow, Shape>();
const holds = new WeakMap<BrowserWindow, { left: boolean; top: boolean; across: boolean }>();
// Where the app last put each window, or heard it was: anywhere else, the user moved it.
const placed = new WeakMap<BrowserWindow, { x: number; y: number }>();
const putAt = (window: BrowserWindow, to: Electron.Rectangle) => (placed.set(window, to), window.setBounds(to));
// A PiP's margin from its display's edges, placed at a corner.
const MARGIN = 24;
// Quitting closes them too, and they stay in the layout, so a relaunch opens them again.
let quitting = false;

/** A test copy's windows open behind the user's (kit.behind), but not on the user's own ask, made with the app in front. */
const behindNow = (kit: Kit) => kit.behind && BrowserWindow.getFocusedWindow() === null;

function openDeviceWindow(kit: Kit, { device, x, y, w, h, session, pip, corner }: DeviceBounds): void {
  const behind = behindNow(kit);
  // A new PiP at its corner of the main window's display; its page sizes it to what it shows.
  if (pip && corner) {
    const main = mainFor(session ?? "");
    const room = (main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()).workArea;
    x = corner[1] === "l" ? room.x + MARGIN : room.x + room.width - MARGIN - w;
    y = corner[0] === "t" ? room.y + MARGIN : room.y + room.height - MARGIN - h;
  }
  // Centred where it was asked, clamped to that display; Wayland puts it where it likes.
  const area = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y) }).workArea;
  const [width, height] = [Math.min(w, area.width), Math.min(h, area.height)];
  const clamp = (n: number, low: number, high: number) => Math.round(Math.min(Math.max(n, low), high));
  const window = new BrowserWindow({
    x: clamp(x, area.x, area.x + area.width - width),
    y: clamp(y, area.y, area.y + area.height - height),
    width,
    height,
    show: false,
    title: kit.title,
    // Above every other window, as the user's Stay on top keeps it (the page tells), a PiP always.
    alwaysOnTop: true,
    ...(pip
      ? // Nothing round the phone: no frame, ground or shadow, never in the taskbar; its page drags it.
        { frame: false, transparent: true, hasShadow: false, resizable: false, skipTaskbar: true, fullscreenable: false, ...(process.platform === "darwin" ? { acceptFirstMouse: true } : {}) }
      : {
          minWidth: 260,
          minHeight: 420,
          backgroundColor: kit.background,
          // Transparent from birth on macOS so native device screens clear between frames (screens.ts).
          ...(process.platform === "darwin" ? { transparent: true } : {}),
          titleBarStyle: "hidden" as const,
          // The lights sit in the page's own title row, above the bar (device/tab.tsx), on its middle line.
          ...(process.platform === "darwin" ? { trafficLightPosition: { x: 14, y: 14 }, acceptFirstMouse: true } : {}),
          ...(process.platform === "win32" || process.platform === "linux" ? { titleBarOverlay: { height: 40, color: kit.clear, symbolColor: kit.foreground } } : {}),
        }),
    webPreferences: {
      additionalArguments: [`--brigadier-platform=${kit.platform}`],
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  deviceWindows.set(device, window);
  sessionOf.set(window, session ?? "");
  placed.set(window, window.getBounds());
  if (pip) {
    pips.add(window);
    // On every Space and over the app's own full-screen window, as a PiP floats. Without skipTransformProcessType,
    // macOS's Electron hides the Dock icon to float over other apps' full screen, which leaves a full-screen main
    // window with no controls until a relaunch.
    window.setAlwaysOnTop(true, "floating");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }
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
    if (!quitting) toldOf(window)?.send("device-window", "closed", device, sessionOf.get(window));
  });
  const tell = (): void => {
    if (dragging.has(window)) return;
    const b = window.getBounds();
    const at = placed.get(window);
    const moved = at?.x !== b.x || at.y !== b.y;
    placed.set(window, b);
    const device = own();
    if (device !== undefined) toldOf(window)?.send("device-window", "bounds", device, sessionOf.get(window), { x: b.x, y: b.y, w: b.width, h: b.height, moved }, pips.has(window));
  };
  window.on("moved", tell);
  window.on("resized", () => (holds.delete(window), tell()));
  if (!pip && process.platform === "darwin") (keep(window), reshapeScreens(window, (shown, size) => reshaped(window, shown, size)));
  window.once("ready-to-show", () => {
    if (window.isDestroyed()) return;
    if (behind) (window.showInactive(), window.blur());
    else window.show();
  });
  void window.loadURL(pageOf(kit.origin, { device, session, pip }));
}

/**
 * macOS's resize, as Simulator's: the window keeps the phone's shape, the edge under the pointer follows it, the far one stays.
 * Electron's setAspectRatio there locks the whole window to the phone's ratio (its extras dropped), so a side drag jumped and
 * snapped back; each step is sized here instead, set before AppKit asks, and kept.
 */
function keep(window: BrowserWindow): void {
  window.on("will-resize", (event, want) => {
    const shape = shapes.get(window);
    if (!shape) return;
    const { ratio, extraW, extraH } = shape;
    const b = window.getBounds();
    let hold = holds.get(window);
    if (!hold) {
      if (want.width === b.width && want.height === b.height) return;
      // The left or top edge, if the pointer took one; else it grows right and down. Across follows the width, else the height.
      const at = screen.getCursorScreenPoint();
      hold = { left: Math.abs(at.x - b.x) < 12, top: Math.abs(at.y - b.y) < 12, across: Math.abs(want.width - b.width) >= Math.abs(want.height - b.height) };
      holds.set(window, hold);
    }
    event.preventDefault();
    const area = screen.getDisplayMatching(b).workArea;
    const [minW, minH] = window.getMinimumSize();
    let w = hold.across ? Math.max(want.width, minW) : extraW + ratio * (Math.max(want.height, minH) - extraH);
    w = Math.min(w, area.width, extraW + ratio * (area.height - extraH));
    const h = Math.round(extraH + (w - extraW) / ratio);
    w = Math.round(w);
    if (w === b.width && h === b.height) return;
    window.setBounds({ x: hold.left ? b.x + b.width - w : b.x, y: hold.top ? b.y + b.height - h : b.y, width: w, height: h });
  });
}

/**
 * Where a device window's screen is at its size now, `size`, from where its page last put it: the phone scaled from the
 * stage's corner, or, if the window turned since, turned a quarter round the stage's middle, as the page will draw it. At
 * a fixed zoom the phone keeps its size, so the page alone places it.
 */
function reshaped(window: BrowserWindow, shown: Shown, [w, h]: [number, number]): Shown {
  const shape = shapes.get(window);
  const [pw, ph] = shown.page ?? [w, h];
  if (!shape || shape.zoomed || (Math.abs(pw! - w) < 0.5 && Math.abs(ph! - h) < 0.5)) return shown;
  const { extraW, extraH, x, y } = shape;
  const [aw, ah, bw, bh] = [pw! - extraW, ph! - extraH, w - extraW, h - extraH];
  if (aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return shown;
  const across = aw > ah !== bw > bh;
  const turn = across ? (shape.turn ?? shown.turn) : shown.turn;
  const k = across ? bw / ah : bw / aw;
  const left = (((turn - shown.turn) % 4) + 4) % 4 === 1;
  const move = ([rx, ry, rw, rh]: number[]) => {
    const [u, v] = [rx! + rw! / 2 - x - aw / 2, ry! + rh! / 2 - y - ah / 2];
    const [cu, cv, cw, ch] = !across ? [u, v, rw!, rh!] : left ? [v, -u, rh!, rw!] : [-v, u, rh!, rw!];
    return [x + bw / 2 + (cu - cw / 2) * k, y + bh / 2 + (cv - ch / 2) * k, cw * k, ch * k];
  };
  const [rect, [cx, cy, cw, ch]] = [move(shown.rect), move(shown.clip)];
  const [x1, y1] = [Math.max(0, cx!), Math.max(0, cy!)];
  return { ...shown, rect, clip: [x1, y1, Math.max(0, Math.min(w, cx! + cw!) - x1), Math.max(0, Math.min(h, cy! + ch!) - y1)], radius: shown.radius * k, turn };
}

/** A device window's page fits its window to what it shows (DeviceWindowSet in preload.ts). */
function fit(window: BrowserWindow, set: { top?: boolean; aspect?: { ratio: number; extraW: number; extraH: number; minW: number; x: number; y: number; zoomed?: boolean }; size?: { w: number; h: number }; through?: boolean; move?: { x: number; y: number; done?: boolean }; turned?: number }): void {
  if (set.top !== undefined && !pips.has(window)) window.setAlwaysOnTop(set.top);
  // The phone turned a quarter (live.tsx): its sides swap round the same bar and margins, before the page turns it.
  const shape = shapes.get(window);
  if (set.turned !== undefined && shape && !pips.has(window)) {
    const { ratio, extraW, extraH } = shape;
    const [w, h] = window.getContentSize();
    const area = screen.getDisplayMatching(window.getBounds()).workArea;
    // Its size kept, but no narrower than its bar (the least width) and within the screen.
    const k = Math.min(Math.max(1, (window.getMinimumSize()[0] - extraW) / (h - extraH)), (area.width - extraW) / (h - extraH), (area.height - extraH) / (w - extraW));
    const [tw, th] = [Math.round(extraW + (h - extraH) * k), Math.round(extraH + (w - extraW) * k)];
    shapes.set(window, { ...shape, ratio: 1 / ratio, turn: set.turned });
    window.setMinimumSize(1, 1);
    const b = window.getBounds();
    putAt(window, { x: Math.max(area.x, Math.min(b.x, area.x + area.width - tw)), y: Math.max(area.y, Math.min(b.y, area.y + area.height - th)), width: tw, height: th });
  }
  if (set.through !== undefined && pips.has(window)) window.setIgnoreMouseEvents(set.through, { forward: true });
  if (set.move && pips.has(window)) {
    dragging.add(window);
    window.setPosition(Math.round(set.move.x), Math.round(set.move.y));
    if (set.move.done) (dragging.delete(window), window.emit("moved"));
  }
  // A PiP's size is its page's, its middle and top kept where they were.
  if (set.size && pips.has(window)) {
    const b = window.getBounds();
    const [w, h] = [Math.round(set.size.w), Math.round(set.size.h)];
    if (w !== b.width || h !== b.height) window.setBounds({ x: Math.round(b.x + (b.width - w) / 2), y: b.y, width: w, height: h });
  }
  // A window's resize keeps the phone's shape: the window less its bar and margins (`extra`) is the phone's.
  const aspect = set.aspect;
  if (aspect && !pips.has(window) && aspect.ratio > 0 && Number.isFinite(aspect.ratio)) {
    const { ratio, extraW, extraH, x, y, zoomed } = aspect;
    shapes.set(window, { ratio, extraW, extraH, x, y, zoomed });
    if (process.platform !== "darwin") window.setAspectRatio(ratio, { width: Math.round(extraW), height: Math.round(extraH) });
    // No taller than the screen it's on, nor wider.
    const area = screen.getDisplayMatching(window.getBounds()).workArea;
    const minH = Math.round(Math.min(extraH + (aspect.minW - extraW) / ratio, area.height));
    const minW = extraW + ratio * (minH - extraH);
    window.setMinimumSize(Math.round(minW), minH);
    const [w, h] = window.getContentSize();
    const wanted = Math.round(extraW + ratio * (h - extraH));
    const size = wanted > area.width ? [area.width, Math.round(extraH + (area.width - extraW) / ratio)] : Math.abs(wanted - w) > 2 ? [Math.max(Math.round(minW), wanted), wanted < minW ? minH : h] : undefined;
    // Not while the user drags it (keep).
    if (size && !holds.has(window)) {
      // Kept on the screen as it grows.
      const b = window.getBounds();
      putAt(window, { x: Math.max(area.x, Math.min(b.x, area.x + area.width - size[0])), y: Math.max(area.y, Math.min(b.y, area.y + area.height - size[1])), width: size[0], height: size[1] });
    }
  }
}

/** The layout's windows: those missing open, those gone close. */
function place(kit: Kit, list: DeviceBounds[]): void {
  // One that became a PiP, or back, opens afresh.
  const same = (device: string, window: BrowserWindow) => list.some((each) => each.device === device && Boolean(each.pip) === pips.has(window));
  const gone = [...deviceWindows].filter(([device, window]) => !same(device, window));
  const coming = list.filter((each) => !deviceWindows.has(each.device) || gone.some(([device]) => device === each.device));
  // One device swapped for another, by the window's own picker: the same window shows the new one. Another session's
  // windows aren't a swap.
  if (gone.length === 1 && coming.length === 1 && gone[0][0] !== coming[0].device && sessionOf.get(gone[0][1]) === (coming[0].session ?? "") && pips.has(gone[0][1]) === Boolean(coming[0].pip)) {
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
  for (const each of coming) openDeviceWindow(kit, each);
}

export function serveDeviceWindows(kit: Kit): void {
  app.on("before-quit", () => (quitting = true));
  ipcMain.on("device-windows", (event, list: DeviceBounds[]) => {
    lists.set(event.sender.id, list);
    const now = layout();
    if (now) place(kit, now);
  });
  // A main window closed or came: the keeper may be another, and a closed one's PiPs go.
  onMains(() => {
    for (const page of lists.keys()) if (!mainWindows().some((each) => each.webContents.id === page)) lists.delete(page);
    const now = layout();
    if (now) place(kit, now);
  });
  // A device window's page whose device left the layout (`sim hide`, another window's move): with its main page there,
  // that page closes it, or swaps its device, as it keeps the list; with none, it closes now.
  ipcMain.on("device-window-left", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || keeper()) return;
    for (const [device, each] of deviceWindows) if (each === window) deviceWindows.delete(device);
    window.destroy();
  });
  // A device window's page asks to be shown, from the main page's Show in window or an agent's `sim show --in window`:
  // a minimized one comes back first, as focus alone leaves it in the Dock.
  // A device window's Open chat: the window that has it comes forward, else the front one, as a notice's click does;
  // with none (Linux destroys the last), a new one opens on that chat.
  ipcMain.on("device-window-set", (event, set) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && [...deviceWindows.values()].includes(window)) fit(window, set);
  });
  // Device Hub opens on the simulator, behind the app; only a simulator's UDID goes into the link.
  ipcMain.on("open-device-hub", (_event, device: string) => {
    if (/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(device)) void shell.openExternal(`devices://device/open?id=${device}`, { activate: false });
  });
  // An SF Symbol as Device Hub draws it, for the device bar's capture buttons; null off macOS or for an unknown name.
  ipcMain.handle("symbol", (_event, name: string) => {
    const image = process.platform === "darwin" ? nativeImage.createFromNamedImage(String(name)) : null;
    return image && !image.isEmpty() ? { url: image.toDataURL(), ...image.getSize() } : null;
  });
  ipcMain.on("device-window-chat", (_event, session: string) => showChat(session, kit.openMain));
  ipcMain.on("device-window-focus", (_event, device: string) => {
    const window = deviceWindows.get(device);
    if (window?.isMinimized()) window.restore();
    if (behindNow(kit)) return void window?.showInactive();
    window?.show();
    window?.focus();
  });
}
