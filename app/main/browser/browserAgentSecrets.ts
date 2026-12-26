// What keeps a password field's value from an agent, past the script's own hiding: known values scrubbed from what
// its verbs answer, and fields painted out of its pictures. The values stay here in the main process, in memory, for
// as long as the tab lives, and no call returns them. Best effort by nature: a value the page shows as text in another
// form, or a field nothing can recognise, passes.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { nativeImage, type NativeImage, type WebContents, type WebFrameMain } from "electron";

import { assertGuestAlive } from "./appPage";
import { shownUrl } from "./browserShownUrl";
import { pngOf } from "./png";

/** The script beside this file's source (main is built with tsc, which has no `?raw`); scripts/package ships it. */
const agentScript = readFileSync(path.join(__dirname, "../../browser/browser_agent.js"), "utf8");

/** The script's own world: the page can't reach its variables, or stand in for what it calls. */
export const AGENT_WORLD = 1010;
const scriptBody = agentScript.trim().replace(/;$/, "");
/** The agent's script, for what runs it elsewhere: the eval verb's answer and the picker's description. */
export const agentScriptBody = scriptBody;
const call = (op: object) => `(${scriptBody})(${JSON.stringify(op)}, ${shownUrl.toString()})`;
// Its answer first: a verb that waits answers a promise, and one inside an object can't be sent back.
const callCached = (op: object) => `globalThis.__ba ? Promise.resolve(globalThis.__ba(${JSON.stringify(op)}, ${shownUrl.toString()})).then((v) => ({ ok: true, v })) : { ok: false }`;
const installAndCall = (op: object) => `(globalThis.__ba = (${scriptBody}))(${JSON.stringify(op)}, ${shownUrl.toString()})`;

/** The debugger's own getEventListeners sees delegated listeners too, without changing the page's input handlers. */
export const EDIT_LISTENERS = `(() => {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  if (!at || at.isContentEditable || !['INPUT', 'TEXTAREA'].includes(at.tagName)) return true;
  const edits = ['beforeinput', 'input', 'change', 'select', 'selectionchange'];
  for (; at; at = at.assignedSlot || at.parentNode || at.host || (at === document ? window : null)) {
    const listeners = getEventListeners(at);
    if (edits.some((kind) => listeners[kind]?.length)) return true;
  }
  return false;
})()`;

/** The most handlers a look takes, past any page's own controls, so a control late in a long page is seen at its click too. */
const HANDLED_MOST = 10_000;
/**
 * Where the page's own click handlers are, in document order: set as `onclick`, or by React, which keeps a node's props on
 * it. Only the page's world sees those, so the page can lie here: it only names more of its elements clickable.
 */
export const HANDLED = `(() => {
  const found = [];
  const all = document.getElementsByTagName("*");
  for (let at = 0; at < all.length && found.length < ${HANDLED_MOST}; at++) {
    const element = all[at];
    const props = Object.keys(element).find((key) => key.startsWith("__reactProps$"));
    if (typeof element.onclick === "function" || (props && typeof element[props]?.onClick === "function")) found.push(at);
  }
  return found;
})()`;

/** A look at the page's click handlers; none if the page wouldn't say. */
async function handledIn(guest: WebContents): Promise<number[]> {
  return places(await guest.executeJavaScript(HANDLED).catch(() => null));
}
/** Those places as the page gave them, whatever it did. */
export const places = (answer: unknown): number[] => (Array.isArray(answer) ? answer.filter((at) => Number.isInteger(at)).slice(0, HANDLED_MOST) : []);

/** Runs the agent's script where it tells controls with no role: a read, and a click's looks. */
export const runSeeingHandlers = async (guest: WebContents, op: object): Promise<unknown> => runScript(guest, { ...op, handled: await handledIn(guest) });

/** Runs the agent's script on the tab's page, in its own world. Installed once per document to avoid reparsing 49 KB each call. */
export async function runScript(guest: WebContents, op: object): Promise<unknown> {
  const payload = { ...op, isolated: true };
  const hit = await guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: callCached(payload) }]) as { ok: boolean; v?: unknown };
  if (hit?.ok) return hit.v;
  return guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: installAndCall(payload) }]);
}

type Rect = { x: number; y: number; width: number; height: number };
type Viewport = { width: number; height: number; scale: number; resize: number };
type Sweep = Viewport & { fields: Rect[]; values: string[]; x: number; y: number; frames: { origin: string; rect: Rect }[] };

/** A value this short would blank ordinary text wherever it occurs. */
const SHORTEST = 3;
const KEPT = 50;
const HIDDEN = "(hidden)";
const FRAME_WAIT_MS = 1500;
const SWEEP_AFTER_MS = 1200;
const SWEEP_COOLDOWN_MS = 4000;

const known = new Map<number, Set<string>>();
const sweepsDue = new Map<number, ReturnType<typeof setTimeout>>();
const lastSwept = new Map<number, number>();

function keep(guest: number, values: readonly string[]): void {
  let kept = known.get(guest);
  for (const value of values) {
    if (value.length < SHORTEST) continue;
    if (!kept) known.set(guest, (kept = new Set()));
    kept.delete(value);
    kept.add(value);
    if (kept.size > KEPT) kept.delete(kept.values().next().value as string);
  }
}

/** Lightweight subframe sweep of passwords and card numbers and codes: avoids re-parsing the full 53 KB agent script in every iframe. */
const FRAME_SWEEP = `(() => {
  const fields = [], values = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll("input")) {
      const ac = el.getAttribute("autocomplete") || "";
      const sec = (getComputedStyle(el).webkitTextSecurity || "none") !== "none";
      const card = /\\bcc-(number|csc)\\b|card.?num|\\bcc.?num|\\bcvc\\b|\\bcvv\\b|\\bcsc\\b|security code/i.test([ac, el.name, el.id, el.getAttribute("aria-label"), el.placeholder].join(" "));
      if (el.type === "password" || /\\b(current|new)-password\\b/i.test(ac) || sec || card) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) fields.push({ x: r.x, y: r.y, width: r.width, height: r.height });
        if (el.value) values.push(el.value);
      }
    }
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  return { fields, values };
})()`;

/** A subframe's sweep runs in its own main world, the one way into it from here: it only reads. Answers null if it can't. */
function sweepFrame(frame: WebFrameMain): Promise<Pick<Sweep, "fields" | "values"> | null> {
  if (frame.isDestroyed()) return Promise.resolve(null);
  const asked = frame.executeJavaScript(FRAME_SWEEP).then((answer) => answer as Pick<Sweep, "fields" | "values">, () => null);
  return Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), FRAME_WAIT_MS))]);
}

const originOf = (url: string, fallback: string) => {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? fallback : origin;
  } catch {
    return fallback;
  }
};

/** The page's password and card fields and every frame's, with what they hold kept. Rejects if the page itself can't be looked at. */
async function sweep(guest: WebContents): Promise<Viewport & { rects: Rect[]; x: number; y: number; filled: boolean }> {
  const main = await runScript(guest, { kind: "sweep" }) as Sweep;
  keep(guest.id, main.values);
  const rects = [...main.fields];
  const pageOrigin = originOf(guest.getURL(), "");
  const top = guest.mainFrame;
  const subframes = top.framesInSubtree.filter((frame) => frame !== top);
  const answers = await Promise.all(subframes.map(sweepFrame));
  const suspects = new Set<string>(), filled = main.values.length > 0 || answers.some((answer) => !answer || answer.values.length > 0);
  answers.forEach((answer, index) => {
    if (answer) keep(guest.id, answer.values);
    // A frame's own coordinates mean nothing here, so a frame holding a field, or one that can't say, goes whole.
    if (answer && answer.fields.length === 0) return;
    let outer = subframes[index]!;
    while (outer.parent && outer.parent !== top) outer = outer.parent;
    suspects.add(originOf(outer.url, pageOrigin));
  });
  if (suspects.size > 0) {
    const matching = main.frames.filter((frame) => suspects.has(frame.origin));
    rects.push(...(matching.length > 0 ? matching : main.frames).map((frame) => frame.rect));
  }
  const { width, height, scale, resize, x, y } = main;
  return { rects, width, height, scale, resize, x, y, filled };
}

/** Whether a password field there holds anything, or a frame can't say. */
export const passwordShows = async (guest: WebContents): Promise<boolean> => (await sweep(guest)).filled;

/** Looks for values soon: a page that logs often is looked at once per cooldown instead of every 400 ms. */
export function sweepSoon(guest: WebContents): void {
  if (sweepsDue.has(guest.id)) return;
  const wait = Math.max(SWEEP_AFTER_MS, SWEEP_COOLDOWN_MS - (Date.now() - (lastSwept.get(guest.id) ?? 0)));
  sweepsDue.set(guest.id, setTimeout(() => {
    sweepsDue.delete(guest.id);
    if (!guest.isDestroyed()) {
      lastSwept.set(guest.id, Date.now());
      sweep(guest).catch(() => {});
    }
  }, wait));
}

/** Looks now: the document that holds them may be about to go. */
export function sweepNow(guest: WebContents): void {
  lastSwept.set(guest.id, Date.now());
  sweep(guest).catch(() => {});
}

/** Registers a secret value filled by Brigadier so it is scrubbed from all future reads on this tab. */
export function rememberSecret(guest: number, value: string): void {
  if (value) keep(guest, [value]);
}

export function forgetSecrets(guest: number): void {
  known.delete(guest);
  lastSwept.delete(guest);
  const due = sweepsDue.get(guest);
  if (due) clearTimeout(due);
  sweepsDue.delete(guest);
}

function scrubText(text: string, values: readonly string[]): string {
  let clean = text;
  // A card's code is three or four digits: only where it stands alone, or it would eat a ref or a year in passing.
  for (const value of values) clean = /^\d{3,4}$/.test(value) ? clean.replace(new RegExp(`(?<!\\w)${value}(?!\\w)`, "g"), HIDDEN) : clean.split(value).join(HIDDEN);
  return clean;
}

/** `answer` with every value known on the tab taken out of its strings, as written and as an address or form writes it. */
export function scrubbed<T>(guest: number, answer: T): T {
  const kept = known.get(guest);
  if (!kept) return answer;
  const forms = new Set<string>();
  for (const value of kept) {
    forms.add(value);
    forms.add(encodeURIComponent(value));
    forms.add(encodeURIComponent(value).replace(/%20/g, "+"));
  }
  const values = [...forms].toSorted((a, b) => b.length - a.length);
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return scrubText(value, values);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  return walk(answer) as T;
}

/** Looks for values, then answers with them scrubbed. A failed look still scrubs what is known. */
export async function sweptAndScrubbed<T>(guest: WebContents, answer: () => T | Promise<T>): Promise<T> {
  if (!guest.isDestroyed() && !guest.isCrashed()) await sweep(guest).catch(() => {});
  return scrubbed(guest.id, await answer());
}

async function paint(image: NativeImage, rects: readonly Rect[], pageWidth: number, keepRetina = false): Promise<Buffer> {
  if (image.isEmpty()) throw new Error("The page drew nothing to take a picture of.");
  const scaleFactor = image.getScaleFactors()[0] ?? 1;
  const { width, height } = image.getSize(scaleFactor);
  if (rects.length === 0 && (keepRetina || (width === pageWidth && scaleFactor === 1))) return pngOf(image);
  const bitmap = image.toBitmap({ scaleFactor });
  const scale = width / pageWidth;
  for (const rect of rects) {
    const left = Math.max(0, Math.floor(rect.x * scale) - 1);
    const right = Math.min(width, Math.ceil((rect.x + rect.width) * scale) + 1);
    const top = Math.max(0, Math.floor(rect.y * scale) - 1);
    const bottom = Math.min(height, Math.ceil((rect.y + rect.height) * scale) + 1);
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const at = (y * width + x) * 4;
        // Black in either byte order, opaque.
        bitmap[at] = 0;
        bitmap[at + 1] = 0;
        bitmap[at + 2] = 0;
        bitmap[at + 3] = 255;
      }
    }
  }
  const painted = nativeImage.createFromBitmap(bitmap, { width, height });
  if (keepRetina) return pngOf(painted);
  // In CSS pixels for agent models: a Retina picture is four times the bytes and no more use to a model.
  return pngOf(width === pageWidth ? painted : painted.resize({ width: pageWidth, quality: "good" }));
}

/** How long a page gets to draw its first frame, and how often it's asked. */
const DRAW_MS = 4000;
const DRAW_STEP_MS = 150;
/**
 * Frames the page starts before it is taken. What it was before the first is drawn by the fourth: the one after next
 * starts only once it is up, and one more is for its way to the screen.
 */
export const FRAMES = `new Promise((drawn) => {
  let left = 4;
  const next = () => (left-- > 0 ? requestAnimationFrame(next) : drawn(true));
  next();
})`;
/** How long after its agent's last call a page's window goes on as if it were on screen: longer than a take. */
const AWAKE_MS = 5000;
const awake = new Map<WebContents, NodeJS.Timeout>();

/**
 * Keeps a page and its host window from being throttled while its agent acts or captures a picture.
 */
export function keepAwake(guest: WebContents): void {
  for (const target of new Set([guest, guest.hostWebContents].filter((c): c is WebContents => Boolean(c && !c.isDestroyed())))) {
    const last = awake.get(target);
    if (last) clearTimeout(last);
    else target.setBackgroundThrottling(false);
    awake.set(target, setTimeout(() => {
      awake.delete(target);
      if (!target.isDestroyed()) target.setBackgroundThrottling(true);
    }, AWAKE_MS));
  }
}

/**
 * The page as drawn. A window that is hidden, covered or on another Space draws nothing, and neither do the pages in it:
 * no surface to take (UnknownVizError), or the last one they drew. It draws while it's kept awake, and the page's first
 * frame takes a moment, and for some a take that fails: one taken before the page drew again is thrown away.
 */
export async function pictureOf(guest: WebContents): Promise<NativeImage> {
  let asked = Promise.resolve();
  let drew = false;
  const ask = () => {
    drew = false;
    const mine = (asked = guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: FRAMES }]).then(() => { drew ||= asked === mine; }, () => {}));
  };
  guest.on("did-navigate", ask);
  try {
    const until = Date.now() + DRAW_MS;
    ask();
    for (;;) {
      assertGuestAlive(guest);
      keepAwake(guest);
      await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, DRAW_STEP_MS))]);
      const fresh = drew;
      const taken = await Promise.race([guest.capturePage(), new Promise<null>((resolve) => setTimeout(() => resolve(null), DRAW_MS))]).catch((error: unknown) => {
        if (guest.isDestroyed()) throw error;
        return null;
      });
      if (fresh && taken && !taken.isEmpty()) return taken;
      if (Date.now() >= until) throw new Error("The page drew nothing to take a picture of, as when the Mac's screen is off. Read it instead, or try again later.");
      await new Promise((resolve) => setTimeout(resolve, DRAW_STEP_MS));
    }
  } finally {
    guest.off("did-navigate", ask);
  }
}

/**
 * A webview draws only what shows: a CDP capture of anything else comes out blank, and captureBeyondViewport spins some
 * pages' renderer for good (Wikipedia's). So a part out of view goes in pieces the viewport's size, each scrolled into
 * view, its password fields looked for there, and the page scrolled back after, unless it went to another meanwhile.
 * A part in view is taken where it is. `mayScroll` false (a tab the caller may only read) refuses a part out of view.
 * Its `fields` are where password fields showed in the pieces, in document coordinates. While in pieces an overlay
 * scrollbar is hidden, and in each piece after the first what is fixed is see-through and what is sticky stays in its
 * place, so neither covers a seam: by a stylesheet of the user's over the page's own, for marks the page can read
 * meanwhile, all gone after.
 */
export async function captureClipped(guest: WebContents, clip: Rect & { scale: number }, viewport: { width: number; height: number }, mayScroll = true): Promise<{ image: NativeImage; fields: Rect[] }> {
  const { width, height } = clip;
  if (width * height > 64 * 1024 * 1024) throw new Error("The page is too large to take in one picture.");
  const scrolled = async () => {
    const [x, y, wide, tall] = await guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{
      code: "[scrollX, scrollY, Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0), Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)]",
    }]) as number[];
    return { x, y, wide, tall };
  };
  const scroll = async (x: number, y: number) => {
    keepAwake(guest);
    const shown = guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: `scrollTo({ left: ${x}, top: ${y}, behavior: "instant" }), ${FRAMES}` }]);
    await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, DRAW_MS))]);
    return scrolled();
  };
  const marks = shotMarks();
  const restyle = (code: string) => guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code }]);
  const start = await scrolled();
  let now = start;
  let moved = false;
  const onMoved = () => { moved = true; };
  const fields: Rect[] = [];
  // The debugger's clip is in the zoomed page's pixels; the clip here, the scroll and the viewport are in CSS pixels.
  const zoom = guest.getZoomFactor();
  // Down to the page's end now, as a page can shrink as it scrolls (Wikipedia's, by its header), and with a pixel's
  // slack, as at a zoom the furthest scroll is fractional and the viewport given rounded down.
  const shows = (region: Rect) => region.x >= now.x - 1 && region.y >= now.y - 1 && Math.min(region.x + region.width, now.wide) <= now.x + viewport.width + 1 && Math.min(region.y + region.height, now.tall) <= now.y + viewport.height + 1;
  // As captureInPieces decides; a tab the caller may only read isn't restyled.
  const restyles = mayScroll && !(width <= viewport.width && height <= viewport.height);
  let pieces = 0;
  const capture = async (region: typeof clip) => {
    const scrolls = !shows(region);
    if (scrolls) {
      if (!mayScroll) throw new Error("That part of the page is out of view, and this tab isn't yours to scroll. Take what shows, or open the page in your own tab.");
      now = await scroll(region.x, region.y);
      if (moved) throw new Error("The page went to another while its picture was taken.");
      if (!shows(region)) throw new Error("The page keeps its scrolling to set places, so this part of it can't be taken. Take what shows instead.");
    }
    // In each piece after the first, after its scroll, as a page makes parts fixed by where it has scrolled (Wikipedia's
    // contents button), and before its password fields are looked for, as a sticky one put in its place moves.
    const restyled = restyles && pieces++ > 0;
    if (restyled) await restyle(marks.unstuck);
    if (restyles || scrolls) {
      const look = await sweep(guest);
      fields.push(...look.rects.map((rect) => ({ ...rect, x: rect.x + look.x, y: rect.y + look.y })));
    }
    // For speed: Chromium packs it on the main thread too, and it is unpacked at once.
    // A page that draws no frame, as behind another tab, never answers: given up on, so the captures after it go on.
    const taken = guest.debugger.sendCommand("Page.captureScreenshot", {
      format: "png", optimizeForSpeed: true, clip: { x: region.x * zoom, y: region.y * zoom, width: region.width * zoom, height: region.height * zoom, scale: region.scale },
    }) as Promise<{ data: string }>;
    const answer = await Promise.race([taken, new Promise<null>((resolve) => setTimeout(() => resolve(null), DRAW_MS))]);
    if (!answer) throw new Error("The page drew nothing to take a picture of, as when its tab is behind another. Bring it to the front, or try again.");
    const image = nativeImage.createFromBuffer(Buffer.from(answer.data, "base64"));
    if (image.isEmpty()) throw new Error("The page drew nothing to take a picture of.");
    return image;
  };
  guest.on("did-navigate", onMoved);
  let sheet: string | undefined;
  try {
    if (restyles) {
      sheet = await guest.insertCSS(marks.sheet, { cssOrigin: "user" });
      await restyle(marks.started);
    }
    return { image: await captureInPieces(clip, viewport, capture), fields };
  } finally {
    // Still listening: a page gone to meanwhile gets neither the old one's marks nor its scroll.
    const live = !guest.isDestroyed() && !guest.isCrashed();
    if (!moved && live) await restyle(marks.back).catch(() => {});
    if (sheet && live) await guest.removeInsertedCSS(sheet).catch(() => {});
    if (now !== start && !moved && live) await scroll(start.x, start.y).catch(() => {});
    guest.off("did-navigate", onMoved);
  }
}

// What a picture in pieces marks, each element by kinds in an attribute named afresh for it, so none of the page's
// own matches, kept in the isolated world's own global, which a document the page went to meanwhile hasn't: there
// `unstuck` refuses. The user's !important outranks the page's own, inline too.
function shotMarks() {
  const name = `data-brigadier-shot-${randomUUID().slice(0, 8)}`;
  const marking = `const mark = (element, what) => { const was = (element.getAttribute("${name}") ?? "").split(" ").filter(Boolean); if (was.includes(what)) return; if (!was.length) window.__brigadierMarked.push(element); element.setAttribute("${name}", [...was, what].join(" ")); };`;
  return {
    sheet: `:root[${name}~="bar"] { scrollbar-width: none !important; } [${name}~="fixed"] { visibility: hidden !important; } [${name}~="sticky"] { position: relative !important; top: auto !important; right: auto !important; bottom: auto !important; left: auto !important; }`,
    // An overlay scrollbar, as macOS's, shows over the page; a classic one is beside it, out of the clip, and hiding
    // it would widen the page past the clip.
    started: `{ window.__brigadierMarked = []; ${marking} if (innerWidth === document.documentElement.clientWidth) mark(document.documentElement, "bar"); }`,
    // A sticky part is held where it is by relative, so what it places inside it stays there. Walk open shadow roots too.
    unstuck: `{ if (!window.__brigadierMarked) throw new Error("The page went to another while its picture was taken."); ${marking} const walk = (root) => { for (const element of root.querySelectorAll("*")) { const { position } = getComputedStyle(element); if (position === "fixed") mark(element, "fixed"); else if (position === "sticky") mark(element, "sticky"); if (element.shadowRoot) walk(element.shadowRoot); } }; walk(document); }`,
    back: `for (const element of (window.__brigadierMarked ?? []).splice(0)) element.removeAttribute("${name}");`,
  };
}

async function captureInPieces(clip: Rect & { scale: number }, viewport: { width: number; height: number }, capture: (region: typeof clip) => Promise<NativeImage>): Promise<NativeImage> {
  const { width, height } = clip;
  if (width <= viewport.width && height <= viewport.height) return capture(clip);

  const bitmap = Buffer.alloc(width * height * 4);
  for (let top = 0; top < height; top += viewport.height) {
    const rows = Math.min(viewport.height, height - top);
    for (let left = 0; left < width; left += viewport.width) {
      const columns = Math.min(viewport.width, width - left);
      const image = await capture({ ...clip, x: clip.x + left, y: clip.y + top, width: columns, height: rows });
      const size = image.getSize();
      const tile = size.width === columns && size.height === rows ? image : image.resize({ width: columns, height: rows });
      const pixels = tile.toBitmap();
      const stride = columns * 4;
      for (let row = 0; row < rows; row++) {
        pixels.copy(bitmap, ((top + row) * width + left) * 4, row * stride, (row + 1) * stride);
      }
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width, height });
}

/** How many pictures to try if the page navigates or resizes. */
const TAKES = 3;

/** A viewport picture, or a clipped one with its origin and the password fields its pieces showed, in document coordinates. */
type Picture = { image: NativeImage; width: number; origin?: { x: number; y: number }; fields?: Rect[]; keepRetina?: boolean };

/**
 * The page's picture for an agent and the address it is of, its password fields painted out, by looks before and after
 * it, so a field that moves while it is taken stays covered. The two looks must match the picture's document and
 * viewport. A page that navigates or resizes is taken again, then refused. A page that can't be looked at gives no picture.
 */
export async function pictureForAgent(guest: WebContents, take: (width: number) => Promise<Picture>): Promise<{ png: Buffer; url: string }> {
  let moved = false;
  const onMoved = () => { moved = true; };
  guest.on("did-navigate", onMoved);
  try {
    for (let attempt = 0; attempt < TAKES; attempt++) {
      moved = false;
      const before = await sweep(guest).catch(() => null);
      if (moved) continue;
      assertGuestAlive(guest);
      if (!before) throw new Error("The page's password fields couldn't be found, so no picture was taken. Try again in a moment.");
      const taken = await take(before.width).then((shot) => ({ shot }), (error: unknown) => ({ error }));
      if (moved) continue;
      assertGuestAlive(guest);
      const url = guest.getURL();
      const after = await sweep(guest).catch(() => null);
      if (moved) continue;
      assertGuestAlive(guest);
      if (!after) throw new Error("The page's password fields couldn't be found, so no picture was taken. Try again in a moment.");
      if (before.width !== after.width || before.height !== after.height || before.scale !== after.scale || before.resize !== after.resize) continue;
      if ("error" in taken) throw taken.error;
      const { shot } = taken;
      const origin = shot.origin;
      // When full-page capture stitched per-tile sweeps (origin + fields), rely on per-tile fields so fixed/scrolled
      // password inputs don't cast phantom black boxes at the initial scroll offset.
      const rects = origin && shot.fields && shot.fields.length > 0
        ? shot.fields.map((rect) => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y }))
        : [before, after].flatMap(({ rects, x, y }) =>
            origin ? rects.map((rect) => ({ ...rect, x: rect.x + x - origin.x, y: rect.y + y - origin.y })) : rects)
            .concat(origin ? (shot.fields ?? []).map((rect) => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y })) : []);
      return { png: await paint(shot.image, rects, shot.width, shot.keepRetina === true), url };
    }
    throw new Error("The page changed while its picture was taken, so none was kept. Try again in a moment.");
  } finally {
    guest.off("did-navigate", onMoved);
  }
}
