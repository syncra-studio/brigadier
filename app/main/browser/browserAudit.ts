import { BrowserWindow, session } from "electron";

import { handleFromApp, isCrashError, PAGE_CRASHED } from "./appPage";
import { INSPECT_SCRIPT } from "./browserAuditScript";

/**
 * Multi-viewport offscreen layout and runtime auditor for `brigadier browser audit`.
 * Reuses one sandboxed offscreen window across viewports so sweeps stay fast, captures
 * console/page/network errors from byte 0 via CDP Runtime, and enforces per-viewport hard timeouts.
 */
const PARTITION = "browser-audit";
const MAX_DEFECTS_PER_VP = 40;

export type AuditViewport = { name: string; width: number; height: number; mobile: boolean };
export type AuditRequest = { url: string; viewports: AuditViewport[]; settleMs: number; timeoutMs: number };
export type AuditDefect = {
  kind: string;
  severity: "broken" | "weak";
  selector: string;
  tag: string;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  detail: string;
};
export type AuditViewportResult = {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  ok: boolean;
  blank: boolean;
  broken: number;
  weak: number;
  defects: AuditDefect[];
  png: string | null;
  ms: number;
};
export type AuditReply = {
  result: "audit" | "failed";
  url: string;
  broken: number;
  weak: number;
  viewports: AuditViewportResult[];
  timings: { total_ms: number; load_ms: number };
  message?: string;
};

let madeSession: Electron.Session | null = null;
const netErrors = new Map<number, string[]>();

function auditSession(): Electron.Session {
  if (madeSession) return madeSession;
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onErrorOccurred(({ webContentsId, url, error }) => {
    if (webContentsId !== undefined && error !== "net::ERR_ABORTED") {
      netErrors.get(webContentsId)?.push(`${error} loading ${url}`);
    }
  });
  ses.webRequest.onCompleted(({ webContentsId, url, statusCode, resourceType }) => {
    if (webContentsId !== undefined && statusCode >= 400) {
      if (statusCode === 404 && (/\/favicon\.ico(?:[?#]|$)/i.test(url) || resourceType === "image" && /apple-touch-icon|favicon/i.test(url))) return;
      netErrors.get(webContentsId)?.push(`network_error: HTTP ${statusCode} loading ${url}`);
    }
  });
  madeSession = ses;
  return ses;
}

function validWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    work.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

type AuditWin = {
  page: BrowserWindow;
  errors: string[];
  crashed: string | null;
  dispose: () => void;
};

function openWindow(vp: AuditViewport): AuditWin {
  auditSession();
  const page = new BrowserWindow({
    show: false,
    width: vp.width,
    height: vp.height,
    useContentSize: true,
    enableLargerThanScreen: true,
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
  const errors: string[] = [];
  let crashed: string | null = null;
  netErrors.set(contents.id, errors);
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("console-message", ({ level, message, sourceId, lineNumber }) => {
    if (level === "error") {
      const prefix = /^Uncaught\b/i.test(message) ? "page_error" : "console.error";
      errors.push(`${prefix}: ${message}${sourceId ? ` (${sourceId}:${lineNumber})` : ""}`);
    }
  });
  contents.on("render-process-gone", (_e, details) => {
    crashed = `renderer exited (${details.reason})`;
  });
  try {
    contents.debugger.attach("1.3");
    contents.debugger.on("message", (_e, method, params) => {
      if (method === "Runtime.exceptionThrown") {
        const ex = params?.exceptionDetails;
        const msg = ex?.exception?.description || ex?.text || "Uncaught exception";
        errors.push(`page_error: ${String(msg).split("\n")[0]}`);
      }
    });
    void contents.debugger.sendCommand("Runtime.enable").catch(() => {});
  } catch {
    // Console listener still captures runtime errors if debugger attach fails.
  }
  const dispose = () => {
    netErrors.delete(contents.id);
    if (!page.isDestroyed()) {
      try {
        if (contents.debugger.isAttached()) contents.debugger.detach();
      } catch {}
      page.destroy();
    }
  };
  return {
    page,
    errors,
    get crashed() {
      return crashed;
    },
    dispose,
  };
}

async function loadPage(win: AuditWin, url: string, timeoutMs: number): Promise<string | null> {
  const contents = win.page.webContents;
  return new Promise<string | null>((done) => {
    let settled = false;
    let crashGrace: ReturnType<typeof setTimeout> | undefined;
    const onFinish = () => finish(null);
    const onFail = (_e: Electron.Event, code: number, desc: string, _u: string, mainFrame: boolean) => {
      if (mainFrame && code !== -3) failOrWaitCrash(`${desc} (${code})`, code === -2);
    };
    const onGone = () => finish(PAGE_CRASHED);
    const failOrWaitCrash = (err: string, maybeCrash: boolean) => {
      if (win.crashed || contents.isCrashed()) return finish(PAGE_CRASHED);
      if (!maybeCrash || crashGrace) return finish(err);
      crashGrace = setTimeout(() => finish(win.crashed || contents.isCrashed() ? PAGE_CRASHED : err), 50);
    };
    const finish = (err: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(crashGrace);
      contents.off("did-finish-load", onFinish);
      contents.off("did-fail-load", onFail);
      contents.off("render-process-gone", onGone);
      done(err);
    };
    const timer = setTimeout(() => finish(`load timed out after ${timeoutMs} ms`), timeoutMs);
    contents.once("did-finish-load", onFinish);
    contents.on("did-fail-load", onFail);
    contents.once("render-process-gone", onGone);
    contents.loadURL(url).catch((e) => {
      if (win.crashed || contents.isCrashed() || isCrashError(e)) return finish(PAGE_CRASHED);
      const msg = String(e);
      failOrWaitCrash(msg, msg.includes("ERR_FAILED") || msg.includes("(-2)"));
    });
  });
}

async function runAudit(req: AuditRequest): Promise<AuditReply> {
  const started = Date.now();
  const url = String(req.url || "");
  if (!validWebUrl(url)) {
    return { result: "failed", url, broken: 0, weak: 0, viewports: [], timings: { total_ms: 0, load_ms: 0 }, message: `Unsupported audit URL: ${url}` };
  }
  const viewports = Array.isArray(req.viewports) && req.viewports.length > 0
    ? req.viewports
    : [{ name: "laptop", width: 1280, height: 800, mobile: false }];
  const settleMs = Math.max(0, Math.min(5000, Number(req.settleMs ?? 250)));
  const timeoutMs = Math.max(500, Math.min(30_000, Number(req.timeoutMs ?? 8000)));

  const holder: { win: AuditWin | null } = { win: null };
  let loadMs = 0;
  let loaded = false;
  const results: AuditViewportResult[] = [];
  const seenErrors = new Set<string>();

  try {
    for (let idx = 0; idx < viewports.length; idx++) {
      const vp = viewports[idx]!;
      const vpStart = Date.now();
      const defects: AuditDefect[] = [];
      let blank = false;
      let png: string | null = null;

      try {
        await withTimeout(
          (async () => {
            if (!holder.win || holder.win.page.isDestroyed() || holder.win.crashed) {
              holder.win?.dispose();
              holder.win = openWindow(vp);
              loaded = false;
            }
            const win = holder.win;
            const contents = win.page.webContents;
            const applyViewport = () => {
              win.page.setContentSize(vp.width, vp.height);
            };
            if (!loaded) {
              applyViewport();
              const t0 = Date.now();
              const loadErr = await loadPage(win, url, timeoutMs);
              loadMs += Date.now() - t0;
              if (loadErr) {
                defects.push({ kind: "page_error", severity: "broken", selector: "document", tag: "document", text: "", rect: { x: 0, y: 0, w: vp.width, h: vp.height }, detail: loadErr });
                blank = true;
                return;
              }
              loaded = true;
            } else {
              applyViewport();
              await contents.executeJavaScript("window.dispatchEvent(new Event('resize')); void document.body?.offsetHeight;").catch(() => {});
            }
            await contents.executeJavaScript(
              "Promise.race([document.fonts?.ready ?? Promise.resolve(), new Promise(r => setTimeout(r, 400))]).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))",
            ).catch(() => {});
            if (settleMs > 0) await sleep(settleMs);
            if (win.crashed || contents.isCrashed()) throw new Error(PAGE_CRASHED);

            const dom = (await contents.executeJavaScript(`${INSPECT_SCRIPT}(${JSON.stringify(vp.mobile)}, ${MAX_DEFECTS_PER_VP})`)) as {
              blank: boolean;
              defects: AuditDefect[];
            };
            blank = Boolean(dom?.blank);
            if (Array.isArray(dom?.defects)) defects.push(...dom.defects);

            for (const err of win.errors) {
              const norm = err.replace(/^(console\.error|page_error):\s*(Uncaught\s+)?/i, "").replace(/\s*\([^)]*:\d+\)\s*$/, "").trim();
              if (seenErrors.has(norm)) continue;
              seenErrors.add(norm);
              const kind = err.startsWith("console.error:")
                ? "console_error"
                : err.startsWith("network_error:")
                  ? "network_error"
                  : "page_error";
              defects.push({ kind, severity: kind === "network_error" ? "weak" : "broken", selector: "window", tag: "window", text: "", rect: { x: 0, y: 0, w: vp.width, h: vp.height }, detail: err.slice(0, 240) });
            }
            if (win.crashed || contents.isCrashed()) throw new Error(PAGE_CRASHED);

            const picture = await contents.capturePage();
            if (!picture.isEmpty()) {
              const sized = picture.getSize().width > vp.width ? picture.resize({ width: vp.width, quality: "good" }) : picture;
              png = sized.toPNG().toString("base64");
            } else {
              blank = true;
            }
          })(),
          timeoutMs,
          `viewport ${vp.name} (${vp.width}x${vp.height}) timed out after ${timeoutMs} ms`,
        );
      } catch (err) {
        const crashed = Boolean(holder.win?.crashed) || (!holder.win?.page.isDestroyed() && holder.win?.page.webContents.isCrashed()) || isCrashError(err) || (err instanceof Error && err.message === PAGE_CRASHED);
        defects.push({
          kind: crashed ? "page_error" : "viewport_timeout",
          severity: "broken",
          selector: "window",
          tag: "window",
          text: "",
          rect: { x: 0, y: 0, w: vp.width, h: vp.height },
          detail: crashed ? PAGE_CRASHED : err instanceof Error ? err.message : String(err),
        });
        blank = true;
        holder.win?.dispose();
        holder.win = null;
        loaded = false;
      }

      const broken = defects.filter((d) => d.severity === "broken").length;
      const weak = defects.filter((d) => d.severity === "weak").length;
      results.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        mobile: vp.mobile,
        ok: broken === 0 && !blank,
        blank,
        broken,
        weak,
        defects,
        png,
        ms: Date.now() - vpStart,
      });
    }
  } finally {
    holder.win?.dispose();
  }

  const broken = results.reduce((sum, vp) => sum + vp.broken, 0);
  const weak = results.reduce((sum, vp) => sum + vp.weak, 0);
  return {
    result: "audit",
    url,
    broken,
    weak,
    viewports: results,
    timings: { total_ms: Date.now() - started, load_ms: loadMs },
  };
}

export function installBrowserAudit(): void {
  handleFromApp("brigadier:browser-audit", (_event, req: AuditRequest) => runAudit(req));
}
