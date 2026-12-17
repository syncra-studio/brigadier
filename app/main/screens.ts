import { BrowserWindow, ipcMain, type WebContents } from "electron";

/*
 * Device screens drawn natively (simulator.md "The tab"): on macOS the simulator helpers hand the app each device's
 * IOSurface (crates/panel/src/screens.m), and each device view's page tells main where its screen is; the addon shows
 * the surface there, under the page, which is clear over it (device/native.ts). No frame is encoded, sent or decoded.
 * Off, or with no addon, the page's views take the H.264 stream as everywhere else.
 */
export type ScreensAddon = {
  screensService?: () => string | null;
  screensReady?: (heard: (device: string, w: number, h: number) => void) => void;
  screenShow?: (window: Buffer, id: string, device: string, ...numbers: number[]) => number | null;
  screenHide?: (id: string) => void;
  screensDrawn?: () => number;
};
/**
 * Where a view's screen is, in the page's CSS pixels: its rect, the part of it not cut away, its corners and turn; the
 * colour behind its corners and the page's own, each with its alpha, which the window shows where the page is cleared for it.
 */
export type Shown = { id: string; device: string; rect: number[]; clip: number[]; radius: number; turn: number; colour: number[]; base: number[]; order: number; page?: number[] };

/**
 * A window main reshapes itself (a device window's resize and turn, device-windows.ts) places its screens from its own
 * size, in the same step, not a frame later when its page has measured and told: each view's last place, measured at
 * `page`, its page's size then, mapped to `size`, its size now, both in CSS pixels.
 */
type Reshape = (shown: Shown, size: [number, number]) => Shown;
const reshapes = new WeakMap<BrowserWindow, Reshape>();
let redraw = (_window: BrowserWindow): void => {};
export function reshapeScreens(window: BrowserWindow, map: Reshape): void {
  reshapes.set(window, map);
  window.on("resize", () => redraw(window));
}

export function serveScreens(addon: () => ScreensAddon | undefined, clear: string): void {
  // Devices whose surface the app holds, each page's views (by id, where it last put each) and the windows made clear for them.
  const surfaces = new Set<string>();
  const pages = new Map<WebContents, Map<string, Shown>>();
  const asked = new Set<WebContents>();
  const backgrounds = new Map<BrowserWindow, string>();
  let service: string | null | undefined;
  let why = "";
  const native = (): string | null => {
    if (service !== undefined) return service;
    const screens = addon();
    if (process.platform !== "darwin") why = "Native screens are macOS's only.";
    else if (process.env.BRIGADIER_NATIVE_SCREENS === "0") why = "Native screens are off (BRIGADIER_NATIVE_SCREENS=0).";
    else if (!screens?.screensService) why = "The app's addon has no native screens.";
    service = why ? null : (screens!.screensService!() ?? null);
    if (!service && !why) why = "The app's screens port couldn't be checked in.";
    if (why) console.warn(`Device screens stream instead: ${why}`);
    screens?.screensReady?.((device) => {
      surfaces.add(device);
      for (const page of asked) if (!page.isDestroyed()) page.send("screen-ready", device);
    });
    return service;
  };
  const windowOf = (page: WebContents) => BrowserWindow.fromWebContents(page);
  // A window shows its native screens through its page only while clear behind it; with none left it's its colour again.
  const clearFor = (window: BrowserWindow | null, on: boolean) => {
    if (!window) return;
    if (window.isDestroyed()) {
      backgrounds.delete(window);
      return;
    }
    if (on === backgrounds.has(window)) return;
    if (on) backgrounds.set(window, window.getBackgroundColor()), window.setBackgroundColor(clear);
    else window.setBackgroundColor(backgrounds.get(window)!), backgrounds.delete(window);
  };
  const hide = (page: WebContents, id: string) => {
    const views = pages.get(page);
    if (!views?.delete(id)) return;
    addon()?.screenHide?.(`${page.id}:${id}`);
    if (!views.size && !page.isDestroyed()) clearFor(windowOf(page), false);
  };
  const forget = (page: WebContents) => {
    for (const id of [...(pages.get(page)?.keys() ?? [])]) hide(page, id);
    pages.delete(page);
  };
  ipcMain.handle("screens-service", (event) => {
    const page = event.sender;
    if (!asked.has(page)) {
      asked.add(page);
      // A page gone or loaded again leaves no screen of its behind.
      page.once("destroyed", () => (asked.delete(page), forget(page)));
      page.on("did-start-navigation", (details) => details.isMainFrame && !details.isSameDocument && forget(page));
      page.on("render-process-gone", () => forget(page));
      const window = windowOf(page);
      window?.once("closed", () => void backgrounds.delete(window));
    }
    const at = native();
    return at ? { service: at, ready: [...surfaces] } : { error: why };
  });
  const draw = (page: WebContents, window: BrowserWindow, shown: Shown) => {
    const show = addon()?.screenShow;
    if (!show || !service || !asked.has(page)) return;
    const zoom = page.getZoomFactor();
    const [cw, ch] = window.getContentSize();
    const at = reshapes.get(window)?.(shown, [cw! / zoom, ch! / zoom]) ?? shown;
    const [x, y, w, h] = at.rect.map((n) => n * zoom);
    const [clipX, clipY, clipW, clipH] = at.clip.map((n) => n * zoom);
    const [r, g, b, a] = at.colour;
    const [br, bg, bb, ba] = at.base;
    const mounted = show(window.getNativeWindowHandle(), `${page.id}:${at.id}`, at.device, x!, y!, w!, h!, clipX!, clipY!, clipW!, clipH!, at.radius * zoom, at.turn, r!, g!, b!, a ?? 255, br!, bg!, bb!, ba ?? 255, at.order);
    if (mounted === null) {
      page.send("screen-failed", at.id, "The app couldn't mount the device screen.");
      return;
    }
    if (!pages.has(page)) pages.set(page, new Map());
    pages.get(page)!.set(at.id, shown);
    clearFor(window, true);
  };
  redraw = (window) => {
    const page = window.webContents;
    for (const shown of [...(pages.get(page)?.values() ?? [])]) draw(page, window, shown);
  };
  ipcMain.on("screen-show", (event, shown: Shown) => {
    const window = windowOf(event.sender);
    if (window) draw(event.sender, window, shown);
  });
  ipcMain.on("screen-hide", (event, id: string) => hide(event.sender, id));
}
