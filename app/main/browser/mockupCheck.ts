import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { BrowserWindow, net, protocol, session, webContents } from "electron";

import { handleFromApp } from "./appPage";

/**
 * Offscreen thumbnail capture and sandboxed `mockup://` file protocol for lightweight HTML mockups.
 * Captures a PNG screenshot in a no-network, sandboxed offscreen window. A page that didn't load, gave no picture,
 * lost its own script or stylesheet, or shows its framework's error overlay is fatal; every other console or network error
 * is a warning, so harmless messages never block showing the preview.
 */
const PARTITION = "mockup-check";
const LOAD_MS = 10_000;

type Viewport = "desktop" | "mobile";
type Heard = { fatal: string[]; errors: string[] };
type Checked = Heard & { ok: boolean; blank: boolean; png: string | null };

const SIZES: Record<Viewport, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 393, height: 852 },
};

const heard = new Map<number, Heard>();

/** A page on this computer: localhost, 127.0.0.1 or [::1], by http or https. */
export function loopback(url: string): boolean {
  try {
    const { protocol: scheme, hostname } = new URL(url);
    return (scheme === "http:" || scheme === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

/**
 * A page is broken when it answers with an error itself, or without its own scripts and stylesheets; any other file it
 * misses is a warning. What the capture causes itself (our own network block, requests cut off) isn't a problem.
 */
function hear(webContentsId: number | undefined, type: string, url: string, problem: string): void {
  const page = webContentsId === undefined ? undefined : heard.get(webContentsId);
  const own = loopback(url) || url.startsWith("mockup:");
  if (!page || problem === "net::ERR_ABORTED" || (problem === "net::ERR_BLOCKED_BY_CLIENT" && !own)) return;
  if (problem === "404" && URL.parse(url)?.pathname === "/favicon.ico") return;
  page[own && ["mainFrame", "script", "stylesheet"].includes(type) ? "fatal" : "errors"].push(`${problem} loading ${url}`);
}

// The framework's error overlay the page shows, in its own words. Next.js keeps its portal on every healthy dev page,
// so only a dialog showing in it counts.
const OVERLAY = `(() => {
  const words = (element, fallback) => (element?.innerText || element?.textContent || "").trim().slice(0, 500) || fallback;
  const vite = document.querySelector("vite-error-overlay");
  if (vite) return words(vite.shadowRoot?.querySelector(".message-body"), "Vite error overlay is showing");
  for (const portal of document.querySelectorAll("nextjs-portal")) {
    for (const dialog of portal.shadowRoot?.querySelectorAll('[role="dialog"], [data-nextjs-dialog], [data-nextjs-dialog-overlay]') ?? []) {
      if (dialog.checkVisibility({ visibilityProperty: true }) && (dialog.innerText.trim() || dialog.getBoundingClientRect().height > 0)) return words(dialog, "Next.js error overlay is showing");
    }
  }
  return document.querySelector("#webpack-dev-server-client-overlay") ? "Webpack error overlay is showing" : null;
})()`;

// Ready once it drew something, then stayed unchanged for 300 ms (3 s at most: a sketch in the page's HTML shows before
// its components mount), its fonts loaded, its images decoded and two frames painted. Boxes and shadow DOM draw
// without text or an image, so a page that never says so is taken at the deadline and the picture decides
// (relay/mockup/gate.rs).
const READY = `new Promise((ready) => {
  const drew = () => !!(document.body?.innerText.trim() || document.querySelector("img,svg,canvas,video"));
  const painted = () => requestAnimationFrame(() => requestAnimationFrame(() => ready(true)));
  const settle = () => {
    const images = [...document.images].filter((image) => !image.complete && image.loading !== "lazy");
    Promise.all([document.fonts.ready, ...images.map((image) => image.decode().catch(() => {}))]).then(painted);
  };
  let quiet, last;
  const done = () => (watch.disconnect(), clearTimeout(quiet), clearTimeout(last), settle());
  const changed = () => {
    if (!drew()) return;
    last ??= setTimeout(done, 3000);
    clearTimeout(quiet);
    quiet = setTimeout(done, 300);
  };
  const watch = new MutationObserver(changed);
  watch.observe(document, { subtree: true, childList: true, characterData: true });
  changed();
})`;

function checkSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  // A local preview loads its own bundles from this computer; nothing else reaches the network.
  ses.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: /^(https?|wss?):/i.test(url) && !loopback(url.replace(/^ws/i, "http")) }));
  // The page's own failed load is told by did-fail-load.
  ses.webRequest.onErrorOccurred(({ webContentsId, resourceType, url, error }) => {
    if (resourceType !== "mainFrame") hear(webContentsId, resourceType, url, error);
  });
  ses.webRequest.onCompleted(({ webContentsId, resourceType, url, statusCode }) => {
    if (statusCode >= 400) hear(webContentsId, resourceType, url, String(statusCode));
  });
  return ses;
}

let made: Electron.Session | null = null;

async function check(url: string, viewport: Viewport = "desktop"): Promise<Checked> {
  if (!/^mockup:/i.test(url) && !loopback(url)) return { ok: false, blank: true, fatal: [`unsupported mockup address: ${url}`], errors: [], png: null };
  made ??= checkSession();
  const size = SIZES[viewport === "mobile" ? "mobile" : "desktop"];
  const page = new BrowserWindow({
    show: false,
    width: size.width,
    height: size.height,
    useContentSize: true,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const contents = page.webContents;
  const fatal: string[] = [];
  const errors: string[] = [];
  heard.set(contents.id, { fatal, errors });
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("console-message", ({ level, message, sourceId, lineNumber }) => {
    if (level === "error") errors.push(`${message} (${sourceId}:${lineNumber})`);
  });
  try {
    const loaded = await new Promise<string | null>((done) => {
      const timer = setTimeout(() => done(`did not load in ${LOAD_MS / 1000} s`), LOAD_MS);
      contents.once("did-finish-load", () => (clearTimeout(timer), done(null)));
      contents.on("did-fail-load", (_event, code, description, _url, mainFrame) => mainFrame && (clearTimeout(timer), done(`${description} (${code})`)));
      contents.loadURL(url).catch(() => {});
    });
    if (loaded) return { ok: false, blank: true, fatal: [`The page did not load: ${loaded}`, ...fatal], errors, png: null };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise((done) => (timer = setTimeout(done, LOAD_MS)));
    await Promise.race([contents.executeJavaScript(READY).catch(() => {}), deadline]).finally(() => clearTimeout(timer));
    const overlay: string | null = await contents.executeJavaScript(OVERLAY).catch(() => null);
    if (overlay) fatal.push(overlay);
    const picture = await contents.capturePage();
    const png = picture.isEmpty() ? null : picture.toPNG().toString("base64");
    if (!png) fatal.push("No picture of the page could be taken.");
    return { ok: fatal.length === 0, blank: !png, fatal, errors, png };
  } finally {
    heard.delete(contents.id);
    page.destroy();
  }
}

export function installMockupCheck(): void {
  handleFromApp("brigadier:presses", (event) => presses.get(event.sender) ?? 0);
  handleFromApp("brigadier:mockup-check", (_event, url: string, viewport?: Viewport) =>
    check(String(url), viewport === "mobile" ? "mobile" : "desktop"),
  );
  handleFromApp(
    "brigadier:capture-rect",
    async (event, rect: { x: number; y: number; width: number; height: number; guest?: number; jpeg?: boolean }) => {
      const width = Math.max(1, Math.round(Number(rect?.width) || 0));
      const height = Math.max(1, Math.round(Number(rect?.height) || 0));
      const guest = typeof rect?.guest === "number" ? webContents.fromId(rect.guest) : undefined;
      if (rect?.guest !== undefined && (!guest || guest.hostWebContents?.id !== event.sender.id)) return null;
      const shot = guest
        ? await guest.capturePage()
        : await event.sender.capturePage({ x: Math.max(0, Math.round(Number(rect?.x) || 0)), y: Math.max(0, Math.round(Number(rect?.y) || 0)), width, height });
      if (shot.isEmpty()) return null;
      const image = rect?.jpeg && shot.getSize().width > width ? shot.resize({ width, quality: "good" }) : shot;
      return (rect?.jpeg ? image.toJPEG(80) : image.toPNG()).toString("base64");
    },
  );
}

/** The files an HTML option may load from beside it, as `brigadier mockup` copies them into its `assets/` (relay/mockup/mod.rs). */
const ASSETS: Record<string, string> = {
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; form-action 'none'; sandbox allow-scripts allow-forms",
};

const HTML = "text/html; charset=utf-8";
// First in every sealed page, before anything of its own: takes its peer connections, which no policy covers.
// shortcut: a frame the page makes in itself has them again; close it once Chromium can block them by a header.
const NO_PEERS = "<script>delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection</script>";
// What the page's own scroller takes, as `inner` in the thread has it, stays the page's.
const WHEEL = '<script>addEventListener("wheel", (e) => e.defaultPrevented || e.ctrlKey || e.shiftKey || (e.deltaY < 0 && e.composedPath().some((n) => n.scrollTop > 0)) || parent.postMessage({ brigadier: 1, type: "wheel", x: e.deltaX, y: e.deltaY }, "*"), { passive: true })</script>';
const DRAWING_HEAD = "<!doctype html>" + NO_PEERS + '<meta charset="utf-8"><link rel="stylesheet" href="kit.css"><link rel="stylesheet" href="theme.css"><script src="kit.js"></script>' + WHEEL + "</head><body>";

// A tool's own page, a stranger's: the policy names every host it may reach, and none is this app's.
// Its wheel is the thread's where nothing in the page scrolls that way.
const APP_HEAD = `<!doctype html>${NO_PEERS}<script>
addEventListener("keydown", (e) => e.key === "Escape" && setTimeout(() => e.defaultPrevented || parent.postMessage({ brigadier: 1, type: "escape" }, "*")));
addEventListener("wheel", (e) => {
  const scrolls = (n) => n.scrollHeight > n.clientHeight + 1 && (n === document.documentElement ? !/hidden|clip/ : /auto|scroll/).test(getComputedStyle(n).overflowY) && (e.deltaY < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1);
  e.defaultPrevented || e.ctrlKey || e.shiftKey || e.composedPath().some(scrolls) || parent.postMessage({ brigadier: 1, type: "wheel", x: e.deltaX, y: e.deltaY }, "*");
}, { passive: true });
</script>`;
const HOST = /^(https|wss):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i;
const hostsOf = (list: unknown) => (Array.isArray(list) ? list.filter((each) => typeof each === "string" && HOST.test(each)) : []).join(" ");
function appPolicy(hosts: { connect?: unknown; resource?: unknown }): string {
  const [connect, from] = [hostsOf(hosts.connect), hostsOf(hosts.resource)];
  return (
    `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${from}; style-src 'unsafe-inline' blob: data: ${from}; img-src blob: data: ${from}; font-src blob: data: ${from}; ` +
    `media-src blob: data: ${from}; worker-src blob:; connect-src ${connect || "'none'"}; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms`
  );
}

// A reply's HTML or SVG the user pressed Preview on (thread/code-preview.tsx): the app hands it over once per load, and it
// takes this page's place, under the same headers.
const PREVIEW = "<!doctype html>" + NO_PEERS + '<script>addEventListener("message", function take(e) { if (e.source !== parent || typeof e.data !== "string") return; removeEventListener("message", take); document.open(); document.write(e.data); document.close() })</script>';

/**
 * Serves a board frame's standalone page at `mockup://<session>/<frame>/page` from
 * `sessions/<session>/board/<frame>/page.html`, and the files beside it at `mockup://<session>/<frame>/<name>`, with a
 * strict sandboxed no-network CSP. A drawing's page is at `mockup://<session>/<drawing>/<revision>`: the kit and the
 * theme's tokens, then the fragment kept at `sessions/<session>/drawings/<drawing>/<revision>.html`. A tool's own page is
 * at `mockup://<session>/<app card>/page`, with only the hosts its server declared (mcp/app.rs) open to it. A reply's code
 * previews in `mockup://<any>/preview/page`, which reads no file.
 */
export function serveMockupPages(dataDir: string, uiDist: string, theme: string): void {
  const tokens = `:root {\n  color-scheme: ${/^:root \{\s*color-scheme: (\w+);/m.exec(theme)![1]};${/^@theme static \{([\s\S]*?)^\}/m.exec(theme)![1]}}`;
  const drawn = async (session: string, drawing: string, name: string): Promise<Response> => {
    if (name === "theme.css") return new Response(tokens, { headers: { ...HEADERS, "Content-Type": ASSETS.css! } });
    const kit = name === "kit.css" || name === "kit.js";
    if (!kit && !/^[1-9]\d{0,8}$/.test(name)) return new Response(null, { status: 404 });
    const file = kit ? path.join(uiDist, "draw", name) : path.join(dataDir, "sessions", session, "drawings", drawing, `${name}.html`);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) return new Response(null, { status: 404 });
    return new Response(kit ? text : `${DRAWING_HEAD}${text}</body></html>`, { headers: { ...HEADERS, "Content-Type": kit ? ASSETS[name.slice(4)]! : HTML } });
  };
  const appPage = async (session: string, card: string): Promise<Response> => {
    const kept = (name: string) => readFile(path.join(dataDir, "sessions", session, "apps", card, name), "utf8");
    const all = await Promise.all([kept("page.html"), kept("hosts.json")]).catch(() => null);
    if (!all) return new Response(null, { status: 404 });
    const headers = { ...HEADERS, "Content-Type": HTML, "X-DNS-Prefetch-Control": "off", "Referrer-Policy": "no-referrer", "Content-Security-Policy": appPolicy(JSON.parse(all[1])) };
    return new Response(APP_HEAD + all[0], { headers });
  };
  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const [, frame = "", name = "", ...rest] = url.pathname.split("/");
    if (rest.length > 0 || !/^[a-z0-9_][a-z0-9_-]{0,127}$/.test(url.host)) return new Response(null, { status: 404 });
    if (frame === "preview" && name === "page") return new Response(PREVIEW, { headers: { ...HEADERS, "Content-Type": HTML } });
    if (/^d\d{1,9}$/.test(frame)) return drawn(url.host, frame, name);
    if (/^a\d{1,9}$/.test(frame) && name === "page") return appPage(url.host, frame);
    const page = name === "page";
    const type = page ? HTML : ASSETS[/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.([a-z0-9]+)$/.exec(name)?.[1] ?? ""];
    if (!type || !/^f\d{1,9}$/.test(frame)) return new Response(null, { status: 404 });
    const file = path.join(dataDir, "sessions", url.host, "board", frame, page ? "page.html" : name);
    const fetched = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!fetched?.ok) return new Response(null, { status: 404 });
    // Its own doctype no longer counts after the script, so it goes before.
    const text = page ? await fetched.text() : "";
    return new Response(page ? (/<!doctype/i.test(text) ? "<!doctype html>" : "") + NO_PEERS + text : fetched.body, { status: 200, headers: { ...HEADERS, "Content-Type": type } });
  };
  protocol.handle("mockup", handler);
  session.fromPartition(PARTITION).protocol.handle("mockup", handler);
}

const presses = new WeakMap<Electron.WebContents, number>();

/** Guards sandboxed `mockup:` iframes and local preview iframes hosted inside the app page: each stays on its own origin. */
export function guardMockupFrames(contents: Electron.WebContents): void {
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  // The user's presses, in its frames too: a drawing sends one message for each (thread/drawing-frame.tsx).
  const pressed = () => void presses.set(contents, (presses.get(contents) ?? 0) + 1);
  contents.on("before-mouse-event", (_event, mouse) => mouse.type === "mouseDown" && pressed());
  contents.on("before-input-event", (_event, input) => input.type === "keyDown" && !input.isAutoRepeat && pressed());
  contents.on("will-frame-navigate", (details) => {
    const own = details.frame?.url ?? "";
    if (details.isMainFrame) return;
    if (loopback(own)) {
      if (URL.parse(details.url)?.origin !== URL.parse(own)?.origin) {
        console.warn("A local preview frame's navigation refused:", own, "to", details.url);
        details.preventDefault();
      }
      return;
    }
    if (!(details.url.startsWith("mockup:") || own.startsWith("mockup:"))) return;
    if (details.initiator === contents.mainFrame || details.url === own) return;
    console.warn("A mockup frame's navigation refused:", own, "to", details.url);
    details.preventDefault();
  });
}
