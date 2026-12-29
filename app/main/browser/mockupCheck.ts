import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { BlockList } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { BrowserWindow, net, protocol, session, webContents } from "electron";

import { handleFromApp } from "./appPage";
import { pngOf } from "./png";

// Shared with the phone, so outside this folder's build: package.json's `build` puts it in dist.
const { DESIGN_CSP, withHelper } = require("../design-helper.js") as { DESIGN_CSP: string; withHelper: (html: string, pin: string) => string };
// As guestFailedLoad.ts reads it: a page can't read the app's stylesheet.
const PIN = /--color-mockup-pin:\s*([^;]+);/.exec(readFileSync(path.join(__dirname, "../../../ui/src/theme.css"), "utf8"))?.[1] ?? "";

/**
 * The `mockup://` pages agents draw, walled off from this computer, and the offscreen look at one: its picture, and for a
 * page of designs their names and heights. A page that didn't load, gave no picture, lost its own script or stylesheet,
 * shows its framework's error overlay or, drawn as designs, threw is fatal; every other console or network error is a
 * warning, so harmless messages never block showing it.
 */
const PARTITION = "mockup-check";
const LOAD_MS = 10_000;

/** Or a width in CSS pixels: the one a comment was made at. */
type Viewport = "desktop" | "mobile" | number;
/** A step of an agent's own look (relay/mockup/cmd.rs `tried`): a click on words or a selector, text typed, a key pressed. */
type Step = { do: "click" | "type" | "press"; with: string };
type Heard = { fatal: string[]; errors: string[] };
/** `h` is the asked design's full height; `designs` is what a page offers when its address names none, in its order. */
type Checked = Heard & { ok: boolean; blank: boolean; png: string | null; h?: number; designs?: { name: string; h: number }[] };

const SIZES: Record<"desktop" | "mobile", { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 393, height: 852 },
};
/** A drawing with the chat's ground around it (`data-looked` in app/shared/draw/kit.css): in the chat, on a phone, in the full view. */
const DRAWN = { desktop: 800, mobile: 360, full: 1112 };
const MOST_DRAWN = 4000;
/** The most a picture can be tall (app/shared/design.ts's LIMITS). */
const TALLEST = 20_000;
/** Past any real page of designs: a broken one mustn't open windows for ever. */
const DESIGNS = 100;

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

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

/** What a design may not reach: anything but https, this computer and its network. A public name that leads here has no
 *  certificate to answer https with, so names aren't looked up. */
function walled(url: string): boolean {
  const to = URL.parse(url);
  if (to?.protocol !== "https:") return true;
  const host = to.hostname.replace(/\.$/, "");
  if (host.startsWith("[")) return PRIVATE.check(host.slice(1, -1), "ipv6");
  return !host.includes(".") || /\.(localhost|local|internal|home\.arpa)$/.test(host) || (/^[\d.]+$/.test(host) && PRIVATE.check(host, "ipv4"));
}

/** Whether a request comes from a design, or from a frame it made inside itself. */
function fromDesign(frame: Electron.WebFrameMain | null | undefined): boolean {
  for (let at = frame ?? null; at; at = at.parent) if (at.url.startsWith("mockup:")) return true;
  return false;
}

const NETWORK = { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] };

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

// A page of designs is ready too once it broke, or can't draw what its address asks: then it stays empty.
const SETTLED = `new Promise((done) => {
  const asked = new URLSearchParams(location.hash.slice(1)).get("design")?.trim().toLowerCase();
  setInterval(() => (mockup.error() !== null || (mockup.names().length && !mockup.names().some((name) => name.toLowerCase() === asked))) && done(), 50);
  ${READY}.then(done);
})`;

// The middle of what a step names, scrolled into view: its words, label or placeholder whole, then the start of them, then
// a selector; the innermost, on top first.
const FOUND = (what: string) => `(() => {
  const what = ${JSON.stringify(what)}, low = what.trim().toLowerCase();
  const all = [...document.querySelectorAll("body *")].filter((e) => !/^(SCRIPT|STYLE)$/.test(e.tagName) && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 0).reverse();
  const says = (e) => [e.innerText, e.getAttribute("aria-label"), e.getAttribute("placeholder"), e.getAttribute("title")].map((t) => (t ?? "").trim().replace(/\\s+/g, " ").toLowerCase());
  const css = () => { try { return document.querySelector(what); } catch { return null; } };
  const at = all.find((e) => says(e).includes(low)) ?? css() ?? all.find((e) => says(e).some((t) => t.startsWith(low)));
  if (!at) return null;
  at.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const box = at.getBoundingClientRect();
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
})()`;

// Whether typing lands in a field: the one in use, else the first on the page. With none, it would break the page's frame.
const FIELD = `(() => {
  const fields = "input:not([type=button], [type=submit], [type=checkbox], [type=radio]), textarea, [contenteditable]:not([contenteditable=false])";
  if (!document.activeElement?.matches(fields)) [...document.querySelectorAll(fields)].find((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }))?.focus();
  return !!document.activeElement?.matches(fields);
})()`;

// The same page always gives the same picture, which is how a design left alone is told from one changed (relay/mockup/pages.rs
// `same`): its text cursor hidden, a movement without end at its start, any other at its end.
const STILL = `new Promise((done) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("* { caret-color: transparent !important; }");
  document.adoptedStyleSheets.push(sheet);
  for (const move of document.getAnimations()) {
    try {
      if (move.effect?.getComputedTiming().endTime === Infinity) move.pause(), (move.currentTime = 0);
      else move.finish();
    } catch {}
  }
  requestAnimationFrame(() => requestAnimationFrame(done));
})`;

/** Runs an agent's steps with real input; what stopped it, or null. */
async function run(contents: Electron.WebContents, steps: Step[]): Promise<string | null> {
  for (const step of steps) {
    if (step.do === "click") {
      const at: { x: number; y: number } | null = await within(contents.executeJavaScript(FOUND(step.with)));
      if (!at) return `Nothing on the page says or matches ${JSON.stringify(step.with)}.`;
      contents.sendInputEvent({ type: "mouseMove", ...at });
      contents.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
    } else if (step.do === "type") {
      if (!(await within(contents.executeJavaScript(FIELD)))) return `There is no field to type ${JSON.stringify(step.with)} in.`;
      await contents.insertText(step.with);
    }
    else {
      contents.sendInputEvent({ type: "keyDown", keyCode: step.with });
      if (step.with === "Enter") contents.sendInputEvent({ type: "char", keyCode: "\r" });
      contents.sendInputEvent({ type: "keyUp", keyCode: step.with });
    }
    // What it opens has moved into place.
    await new Promise((done) => setTimeout(done, 400));
  }
  return null;
}

function checkSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  ses.setPermissionCheckHandler(() => false);
  // A local preview loads its own bundles from this computer.
  ses.webRequest.onBeforeRequest(NETWORK, ({ url, frame }, answer) => answer({ cancel: walled(url) && (fromDesign(frame) || !loopback(url.replace(/^ws/i, "http"))) }));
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

/** What came of it, or null in time: a page stuck in a loop never answers. */
async function within<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(done, LOAD_MS, null)));
  return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** The look at a page; one of designs that names none is looked at once more for each it offers. */
async function check(url: string, viewport: Viewport): Promise<Checked> {
  const seen = await look(url, viewport);
  const page = /^mockup:\/\/[^/]+\/p\d+\/page$/.test(url);
  if (!page || !seen.names) return seen.checked;
  const { checked, names } = seen;
  if (names.length > DESIGNS) return { ...checked, ok: false, fatal: [...checked.fatal, `The page offers ${names.length} designs, more than ${DESIGNS}.`], designs: [] };
  const heights = new Map<string, number>();
  const left = [...new Set(names)];
  // A few windows at once, so a page of many is seen in the time its agent waits.
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let name = left.shift(); name !== undefined; name = left.shift()) {
        const one = (await look(`${url}#${new URLSearchParams({ design: name })}`, viewport)).checked;
        heights.set(name, one.h ?? 0);
        for (const kind of ["fatal", "errors"] as const) checked[kind].push(...one[kind].map((problem) => `${name}: ${problem}`));
      }
    }),
  );
  return { ...checked, ok: checked.fatal.length === 0, designs: names.map((name) => ({ name, h: heights.get(name)! })) };
}

async function look(url: string, viewport: Viewport, steps: Step[] = []): Promise<{ checked: Checked; names?: string[] }> {
  if (!/^mockup:/i.test(url) && !loopback(url)) return { checked: { ok: false, blank: true, fatal: [`unsupported mockup address: ${url}`], errors: [], png: null } };
  made ??= checkSession();
  const design = /^mockup:\/\/[^/]+\/p\d+\//i.test(url);
  const screen = viewport === "mobile" || (design && viewport === SIZES.mobile.width) ? SIZES.mobile : SIZES.desktop;
  const drawing = /^mockup:\/\/[^/]+\/d\d+\//i.test(url);
  const drawn = viewport === "mobile" ? DRAWN.mobile : url.endsWith("#full") ? DRAWN.full : DRAWN.desktop;
  const size = drawing ? { ...screen, width: drawn } : typeof viewport === "number" ? { ...screen, width: Math.min(Math.max(Math.round(viewport), 200), 4096) } : screen;
  const page = new BrowserWindow({
    show: false,
    width: size.width,
    height: size.height,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: {
      // A drawing's small words are judged by its picture, so it is sharp on any screen.
      offscreen: drawing ? { deviceScaleFactor: 2 } : true,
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
  let answers = false;
  /** The window as high as what is on its page. */
  const cut = async (high: number) => {
    page.setContentSize(size.width, high);
    await within(contents.executeJavaScript(`new Promise((done) => {
      const grown = () => (innerHeight === ${high} ? requestAnimationFrame(() => requestAnimationFrame(done)) : setTimeout(grown, 20));
      grown();
    })`));
  };
  try {
    const loaded = await new Promise<string | null>((done) => {
      const timer = setTimeout(() => done(`did not load in ${LOAD_MS / 1000} s`), LOAD_MS);
      contents.once("did-finish-load", () => (clearTimeout(timer), done(null)));
      contents.on("did-fail-load", (_event, code, description, _url, mainFrame) => mainFrame && (clearTimeout(timer), done(`${description} (${code})`)));
      contents.loadURL(url).catch(() => {});
    });
    if (loaded) return { checked: { ok: false, blank: true, fatal: [`The page did not load: ${loaded}`, ...fatal], errors, png: null } };
    await within(contents.executeJavaScript(design ? SETTLED : READY));
    const overlay: string | null = design ? null : await within(contents.executeJavaScript(OVERLAY));
    if (overlay) fatal.push(overlay);
    if (steps.length) {
      // A hidden window never has focus, so a page's own focus() would do nothing here, though it works for the user.
      contents.debugger.attach();
      await within(contents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }));
      contents.focus();
      const failed = await run(contents, steps);
      if (failed) fatal.push(failed);
      await within(contents.executeJavaScript('scrollTo({ top: 0, left: 0, behavior: "instant" })'));
    }
    let h: number | undefined;
    let names: string[] | undefined;
    if (design) {
      const said = await within(contents.executeJavaScript("({ names: mockup.names(), h: mockup.height(), error: mockup.error() })"));
      const asked = new URLSearchParams(new URL(url).hash.slice(1)).get("design");
      names = Array.isArray(said?.names) ? said.names.map(String) : [];
      answers = !!said;
      if (!answers) fatal.push("The page stopped answering: its script is stuck.");
      else if (asked !== null && !names!.some((name) => name.toLowerCase() === asked.trim().toLowerCase())) fatal.push(`The page has no design named ${JSON.stringify(asked)}.`);
      if (said?.error) fatal.push(String(said.error));
      if (asked !== null && Number.isFinite(said?.h)) await cut((h = Math.min(Math.max(Math.round(said.h), 1), TALLEST)));
    }
    if (drawing) {
      // The kit looks a page over once it loaded, and tells what it found in the console.
      const high = await within(contents.executeJavaScript("new Promise((done) => setTimeout(() => done(Math.ceil(document.documentElement.getBoundingClientRect().height)), 300))"));
      if (Number.isFinite(high)) await cut(Math.min(Math.max(high, 1), MOST_DRAWN));
    }
    if (answers) await within(contents.executeJavaScript(STILL));
    const picture = design && !answers ? null : await within(contents.capturePage());
    if (!design) answers = !!picture;
    const png = !picture || picture.isEmpty() ? null : (await pngOf(picture)).toString("base64");
    if (!png) fatal.push("No picture of the page could be taken.");
    return { checked: { ok: fatal.length === 0, blank: !png, fatal, errors, png, ...(h !== undefined && { h }) }, names };
  } finally {
    heard.delete(contents.id);
    // A closed window leaves a page stuck in a loop running for good.
    if (!answers) contents.forcefullyCrashRenderer();
    page.destroy();
  }
}

export function installMockupCheck(): void {
  handleFromApp("brigadier:presses", (event) => presses.get(event.sender) ?? 0);
  handleFromApp("brigadier:mockup-check", async (_event, url: string, viewport?: Viewport | { width: number; steps: Step[] }) => {
    if (viewport && typeof viewport === "object") return (await look(String(url), viewport.width, viewport.steps)).checked;
    return check(String(url), viewport === "mobile" || Number.isFinite(viewport) ? viewport! : "desktop");
  });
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
      return (rect?.jpeg ? image.toJPEG(80) : await pngOf(image)).toString("base64");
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
// Empty: what its agent has written so far is told it, and it draws that (app/shared/draw/live.js).
const LIVE = DRAWING_HEAD.replace("</head><body>", '<script src="live.js"></script></head><body inert></body></html>');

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
 * Serves a page of designs at `mockup://<session>/p<n>/page` from `sessions/<session>/board/pages/<n>.html`, and an older
 * board frame's own page at `mockup://<session>/<frame>/page` from `board/<frame>/page.html`, with the files beside it at
 * `mockup://<session>/<frame>/<name>`: each sandboxed, with the helper before anything of its own. A drawing's page is at
 * `mockup://<session>/<drawing>/<revision>`, with no network: the kit and the theme's tokens, then the fragment kept at
 * `sessions/<session>/drawings/<drawing>/<revision>.html`; one still being written is at `live`. A tool's own page is at `mockup://<session>/<app card>/page`,
 * with only the hosts its server declared (mcp/app.rs) open to it. A reply's code previews in
 * `mockup://<any>/preview/page`, which reads no file.
 */
export function serveMockupPages(dataDir: string, uiDist: string, theme: string): void {
  const tokens = `:root {\n  color-scheme: ${/^:root \{\s*color-scheme: (\w+);/m.exec(theme)![1]};${/^@theme static \{([\s\S]*?)^\}/m.exec(theme)![1]}}`;
  const drawn = async (session: string, drawing: string, name: string): Promise<Response> => {
    if (name === "theme.css") return new Response(tokens, { headers: { ...HEADERS, "Content-Type": ASSETS.css! } });
    if (name === "live") return new Response(LIVE, { headers: { ...HEADERS, "Content-Type": HTML } });
    const kit = /^(kit|live)\.\w+$/.test(name);
    if (!kit && !/^[1-9]\d{0,8}$/.test(name)) return new Response(null, { status: 404 });
    const file = kit ? path.join(uiDist, "draw", name) : path.join(dataDir, "sessions", session, "drawings", drawing, `${name}.html`);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) return new Response(null, { status: 404 });
    return new Response(kit ? text : `${DRAWING_HEAD}${text}</body></html>`, { headers: { ...HEADERS, "Content-Type": kit ? ASSETS[name.split(".")[1]!]! : HTML } });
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
    if (!type || !(page ? /^[fp]\d{1,9}$/ : /^f\d{1,9}$/).test(frame)) return new Response(null, { status: 404 });
    const file = path.join(dataDir, "sessions", url.host, "board", ...(frame.startsWith("p") ? ["pages", `${frame.slice(1)}.html`] : [frame, page ? "page.html" : name]));
    const fetched = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!fetched?.ok) return new Response(null, { status: 404 });
    const headers = { ...HEADERS, "Content-Type": type, "Content-Security-Policy": `${DESIGN_CSP}; sandbox allow-scripts allow-forms` };
    return new Response(page ? withHelper(await fetched.text(), PIN) : fetched.body, { status: 200, headers });
  };
  protocol.handle("mockup", handler);
  session.defaultSession.webRequest.onBeforeRequest(NETWORK, ({ url, frame }, answer) => answer({ cancel: fromDesign(frame) && walled(url) }));
  session.fromPartition(PARTITION).protocol.handle("mockup", handler);
}

const presses = new WeakMap<Electron.WebContents, number>();

/** Guards sandboxed `mockup:` iframes and local preview iframes hosted inside the app page: each stays on its own origin. */
export function guardMockupFrames(contents: Electron.WebContents): void {
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  // The user's presses, in its frames too: a page can forge a link's message, not the press before it, and a drawing sends
  // one message for each (thread/drawing-frame.tsx).
  const pressed = () => void presses.set(contents, (presses.get(contents) ?? 0) + 1);
  contents.on("before-mouse-event", (_event, mouse) => mouse.type === "mouseDown" && pressed());
  contents.on("before-input-event", (_event, input) => input.type === "keyDown" && !input.isAutoRepeat && pressed());
  // Chromium checks the parent's frame-src before this event. Keep the network and data URL
  // restrictions here so a refused navigation leaves the document in place.
  const guard = (details: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>) => {
    if (details.isMainFrame) return;
    const { frame, initiator, url } = details;
    const own = frame?.url ?? "";
    // A drawing may load itself again: it keeps what was filled in.
    if (own === url && /^mockup:\/\/[^/]+\/d\d/.test(own)) return;
    if (fromDesign(frame) || fromDesign(initiator)) return details.preventDefault();
    if (url.startsWith("mockup:")) {
      if (initiator !== contents.mainFrame) details.preventDefault();
    } else if (loopback(own)) {
      if (URL.parse(url)?.origin !== URL.parse(own)?.origin) details.preventDefault();
    } else if (frame?.parent === contents.mainFrame && /^(https?|data):/i.test(url) && !loopback(url)) details.preventDefault();
  };
  contents.on("will-frame-navigate", guard);
  contents.on("will-redirect", guard);
}
