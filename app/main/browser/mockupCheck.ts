import path from "node:path";
import { pathToFileURL } from "node:url";

import { BrowserWindow, net, protocol, session } from "electron";

import { handleFromApp } from "./appPage";

/**
 * Offscreen thumbnail capture and sandboxed `mockup://` file protocol for lightweight HTML mockups.
 * Captures a PNG screenshot in a no-network, sandboxed offscreen window; console/network errors are
 * reported as non-fatal warnings so harmless messages never block showing the preview.
 */
const PARTITION = "mockup-check";
const SETTLE_MS = 400;
const LOAD_MS = 10_000;

type Viewport = "desktop" | "mobile";
type Checked = { ok: boolean; blank: boolean; errors: string[]; png: string | null };

const SIZES: Record<Viewport, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 393, height: 852 },
};

const heard = new Map<number, string[]>();

/** A page on this computer: localhost, 127.0.0.1 or [::1], by http or https. */
function loopback(url: string): boolean {
  try {
    const { protocol: scheme, hostname } = new URL(url);
    return (scheme === "http:" || scheme === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

function checkSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  // A local preview loads its own bundles from this computer; nothing else reaches the network.
  ses.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: /^(https?|wss?):/i.test(url) && !loopback(url.replace(/^ws/i, "http")) }));
  ses.webRequest.onErrorOccurred(({ webContentsId, url, error }) => {
    if (webContentsId !== undefined) heard.get(webContentsId)?.push(`${error} loading ${url}`);
  });
  ses.webRequest.onCompleted(({ webContentsId, url, statusCode }) => {
    if (webContentsId !== undefined && statusCode >= 400) heard.get(webContentsId)?.push(`${statusCode} loading ${url}`);
  });
  return ses;
}

let made: Electron.Session | null = null;

async function check(url: string, viewport: Viewport = "desktop"): Promise<Checked> {
  if (!/^mockup:/i.test(url) && !loopback(url)) return { ok: false, blank: true, errors: [`unsupported mockup address: ${url}`], png: null };
  made ??= checkSession();
  const size = SIZES[viewport === "mobile" ? "mobile" : "desktop"];
  const page = new BrowserWindow({
    show: false,
    width: size.width,
    height: size.height,
    webPreferences: { offscreen: true, sandbox: true, partition: PARTITION, contextIsolation: true, nodeIntegration: false },
  });
  const contents = page.webContents;
  const errors: string[] = [];
  heard.set(contents.id, errors);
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
    if (loaded) return { ok: false, blank: true, errors: [`The page did not load: ${loaded}`, ...errors], png: null };
    const sleep = (ms: number) => new Promise((settled) => setTimeout(settled, ms));
    const drew = () =>
      contents
        .executeJavaScript("!!(document.body?.innerText.trim() || document.querySelector('img,svg,canvas,video'))")
        .then(Boolean, () => false);
    const until = Date.now() + LOAD_MS;
    while (!(await drew()) && Date.now() < until) await sleep(200);
    const blank = !(await drew());
    await sleep(SETTLE_MS);
    const picture = await contents.capturePage();
    const png = picture.isEmpty() ? null : picture.toPNG().toString("base64");
    if (blank || !png) errors.push("The page drew nothing.");
    return { ok: !blank && Boolean(png), blank, errors, png };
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
