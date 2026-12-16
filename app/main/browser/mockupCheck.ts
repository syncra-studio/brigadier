import path from "node:path";
import { pathToFileURL } from "node:url";

import { BrowserWindow, net, protocol, session } from "electron";

import { handleFromApp } from "./appPage";

/**
 * Offscreen thumbnail capture and sandboxed `mockup://` file protocol for lightweight HTML mockups.
 * Captures a PNG screenshot in a no-network, sandboxed offscreen window. A page that didn't load, gave no picture,
 * lost its own script or stylesheet, or shows its framework's error overlay is fatal; every other console or network error
 * is a warning, so harmless messages never block showing the preview.
 */
const PARTITION = "mockup-check";
const SETTLE_MS = 400;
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
  if (problem === "404" && new URL(url).pathname === "/favicon.ico") return;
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
    const sleep = (ms: number) => new Promise((settled) => setTimeout(settled, ms));
    // Only what to wait for: boxes and shadow DOM draw without it, so the picture decides (relay/mockup/gate.rs).
    const drew = () =>
      contents
        .executeJavaScript("!!(document.body?.innerText.trim() || document.querySelector('img,svg,canvas,video'))")
        .then(Boolean, () => false);
    const until = Date.now() + LOAD_MS;
    while (!(await drew()) && Date.now() < until) await sleep(200);
    await sleep(SETTLE_MS);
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
  handleFromApp("brigadier:mockup-check", (_event, url: string, viewport?: Viewport) =>
    check(String(url), viewport === "mobile" ? "mobile" : "desktop"),
  );
  handleFromApp(
    "brigadier:capture-rect",
    async (event, rect: { x: number; y: number; width: number; height: number }) => {
      const x = Math.max(0, Math.round(Number(rect?.x) || 0));
      const y = Math.max(0, Math.round(Number(rect?.y) || 0));
      const width = Math.max(1, Math.round(Number(rect?.width) || 0));
      const height = Math.max(1, Math.round(Number(rect?.height) || 0));
      const shot = await event.sender.capturePage({ x, y, width, height });
      return shot.isEmpty() ? null : shot.toPNG().toString("base64");
    },
  );
}

/**
 * Serves a session's HTML mockup at `mockup://<session>/<mid>/<key>` from
 * `sessions/<session>/mockups/<mid>/<key>.html` with a strict sandboxed no-network CSP.
 */
export function serveMockupPages(dataDir: string): void {
  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const parts = url.pathname.split("/");
    const mid = parts[1] ?? "";
    const key = parts[2] ?? "";
    if (
      parts.length !== 3 ||
      !/^[a-z0-9_][a-z0-9_-]{0,127}$/.test(url.host) ||
      !/^m-\d{1,20}$/.test(mid) ||
      !/^[A-F]$/.test(key)
    ) {
      return new Response(null, { status: 404 });
    }
    const file = path.join(dataDir, "sessions", url.host, "mockups", mid, `${key}.html`);
    const fetched = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!fetched?.ok) return new Response(null, { status: 404 });
    const headers = new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    headers.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; sandbox allow-scripts allow-forms",
    );
    return new Response(fetched.body, { status: 200, headers });
  };
  protocol.handle("mockup", handler);
  session.fromPartition(PARTITION).protocol.handle("mockup", handler);
}

/** Guards sandboxed `mockup:` iframes and local preview iframes hosted inside the app page. */
export function guardMockupFrames(contents: Electron.WebContents): void {
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.on("will-frame-navigate", (details) => {
    const own = details.frame?.url ?? "";
    if (details.isMainFrame) return;
    if (loopback(own)) {
      if (!loopback(details.url)) (console.warn("A local preview frame's navigation refused:", own, "to", details.url), details.preventDefault());
      return;
    }
    if (!(details.url.startsWith("mockup:") || own.startsWith("mockup:"))) return;
    if (details.initiator === contents.mainFrame || details.url === own) return;
    console.warn("A mockup frame's navigation refused:", own, "to", details.url);
    details.preventDefault();
  });
}
