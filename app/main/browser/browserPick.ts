// A Browser tab's Pick and Screenshot. Pick holds the page's debugger while it is on: the app draws the outline, the
// box, the note and the pins over the page (ui's browser/pick-layer.tsx), and asks here what is under the pointer, what
// a click picked, a picture of a part, and where the page has scrolled. Screenshot takes what shows, or the whole page
// through the debugger, for the chat or the clipboard. Points and boxes from the app are in the page's own pixels on
// screen; the page's CSS pixels are those over its zoom. Every picture has its password fields painted out, as an
// agent's has (browserAgentSecrets.ts).
import { clipboard, ClipboardItem, nativeImage, type WebContents } from "electron";

import { devToolsOpen, oneCapture } from "./browserAgent";
import { agentScriptBody, captureClipped, keepAwake, pictureForAgent, pictureOf, sweptAndScrubbed } from "./browserAgentSecrets";
import { stopWatching } from "./browserScreen";

/** The tallest whole page taken, in CSS pixels: a longer one is cut there. */
const WHOLE_MOST = 16_384;
/** The tallest one for the chat: the least any agent takes a side, as the agents' adapters say. */
const CHAT_MOST = 8000;

type Box = { x: number; y: number; width: number; height: number };
type Send = (method: string, params?: object) => Promise<any>;

/** The tabs picking now, each with what ends it. */
const picking = new Map<number, () => void>();
/** Each picking tab's style sheets as the debugger named them, for where a picked element's rules come from. */
const sheets = new Map<number, Map<string, { sourceURL: string; startLine: number; startColumn: number }>>();
/** Each picking tab's elements Design mode changed and hasn't added yet, each as it was: its style attribute and words. */
const designed = new Map<number, Map<number, { css: string | null; text: string | null }>>();

const send = (guest: WebContents): Send => (method, params) => guest.debugger.sendCommand(method, params);

/** Starts picking: the debugger is the pick's until it ends, by `pickOff`, or by the page going; the app hears it as its next ask fails. */
export async function pickOn(guest: WebContents): Promise<void> {
  if (picking.has(guest.id)) return;
  await stopWatching(guest.id);
  if (guest.isDestroyed()) return;
  if (devToolsOpen(guest)) throw new Error("devtools_open");
  const protocol = guest.debugger;
  if (!protocol.isAttached()) protocol.attach("1.3");
  const known = new Map<string, { sourceURL: string; startLine: number; startColumn: number }>();
  const onMessage = (_event: unknown, method: string, params: any) => {
    if (method === "CSS.styleSheetAdded") known.set(params.header.styleSheetId, params.header);
  };
  const finish = () => {
    if (!picking.has(guest.id)) return;
    picking.delete(guest.id);
    sheets.delete(guest.id);
    designed.delete(guest.id);
    protocol.removeListener("detach", onDetach);
    protocol.removeListener("message", onMessage);
    guest.removeListener("render-process-gone", finish);
    if (!guest.isDestroyed() && protocol.isAttached()) protocol.detach();
  };
  const onDetach = () => finish();
  picking.set(guest.id, finish);
  sheets.set(guest.id, known);
  designed.set(guest.id, new Map());
  protocol.on("detach", onDetach);
  protocol.on("message", onMessage);
  guest.once("render-process-gone", finish);
  guest.once("destroyed", finish);
  try {
    await send(guest)("DOM.enable");
  } catch (error) {
    finish();
    throw error;
  }
  // Only for where a pick's styles come from: a page whose sheets can't be read still picks.
  await send(guest)("CSS.enable").catch(() => {});
}

/** Ends picking, first putting back what Design mode changed and the user didn't add, while the debugger still can. */
export async function pickOff(guest: WebContents): Promise<void> {
  const nodes = [...(designed.get(guest.id)?.keys() ?? [])];
  if (!guest.isDestroyed() && !guest.isCrashed()) {
    await Promise.all(nodes.map((node) => design(guest, node, 1, {}, undefined, "restore").catch(() => {})));
  }
  picking.get(guest.id)?.();
}

function own(guest: WebContents): Send {
  if (!picking.has(guest.id) || !guest.debugger.isAttached()) throw new Error("Picking ended on this page.");
  return send(guest);
}

/** How far the page has scrolled, in CSS pixels. */
async function scrolled(call: Send): Promise<{ x: number; y: number }> {
  const metrics = await call("Page.getLayoutMetrics");
  return { x: metrics.cssVisualViewport.pageX, y: metrics.cssVisualViewport.pageY };
}

export async function scrollOf(guest: WebContents) {
  return scrolled(own(guest));
}

/** Reads an attribute from CDP's flat `[name, value, name, value, ...]` array without matching odd-index values. */
function cdpAttr(attrs: readonly string[], name: string): string | null {
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    if (attrs[i] === name) return attrs[i + 1] ?? "";
  }
  return null;
}

/** Node `backendNodeId`'s border box on screen, in the page's pixels (`scale`: its zoom times its device's fit). */
async function boxOf(call: Send, backendNodeId: number, scale: number): Promise<Box> {
  const { model } = await call("DOM.getBoxModel", { backendNodeId });
  const quad: number[] = model.border;
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  return { x: Math.min(...xs) * scale, y: Math.min(...ys) * scale, width: (Math.max(...xs) - Math.min(...xs)) * scale, height: (Math.max(...ys) - Math.min(...ys)) * scale };
}

/** The element under point `x`, `y`: its node, a short name and its box on screen, and the page's scroll. */
export async function spotAt(guest: WebContents, x: number, y: number, deviceScale = 1) {
  const call = own(guest);
  const scale = guest.getZoomFactor() * (deviceScale || 1);
  // The debugger finds by the document's point, the screen's moved by the scroll; the box it gives is on the screen.
  const scroll = await scrolled(call);
  const found = await call("DOM.getNodeForLocation", { x: Math.round(x / scale + scroll.x), y: Math.round(y / scale + scroll.y), ignorePointerEventsNone: true }).catch(() => null);
  if (!found?.backendNodeId) return null;
  const looked = await Promise.all([boxOf(call, found.backendNodeId, scale), call("DOM.describeNode", { backendNodeId: found.backendNodeId })]).catch(() => null);
  if (!looked) return null;
  const [box, { node }] = looked;
  const attrs: string[] = node.attributes ?? [];
  const rawId = cdpAttr(attrs, "id");
  const rawClass = cdpAttr(attrs, "class");
  const id = rawId ? `#${rawId}` : "";
  const classes = rawClass ? rawClass.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((each: string) => `.${each}`).join("") : "";
  return { node: found.backendNodeId as number, name: `${String(node.localName || node.nodeName).toLowerCase()}${id || classes}`, box, scroll };
}

/** The picked node through the agent's own script, which leaves out what fields hold, and section 3's scrubbing after it. */
export async function describe(guest: WebContents, backendNodeId: number, call: Send = send(guest)): Promise<unknown> {
  const { object } = await call("DOM.resolveNode", { backendNodeId });
  const functionDeclaration = `function () { const target = this.nodeType === 1 ? this : this.nodeType === 9 ? this.documentElement : this.parentElement; return target ? (${agentScriptBody})({ kind: "describe", element: target }) : { error: "Nothing pickable here." }; }`;
  const { result, exceptionDetails } = await call("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  if (result.value.error) throw new Error(result.value.error);
  return sweptAndScrubbed(guest, () => result.value);
}

/** The element a node is, or holds it: what a pick's page-side reads and edits run on. */
const ELEMENT = "const el = this.nodeType === 1 ? this : this.nodeType === 9 ? this.documentElement : this.parentElement; if (!el) return null;";

/** A pick's place in its page: its role, a short path, the viewport, the page's theme, text around it, and its story. */
const CONTEXT = `function () { ${ELEMENT}
  const cut = (text, most) => { const t = String(text || "").replace(/\\s+/g, " ").trim(); return t.length > most ? t.slice(0, most - 1) + "…" : t; };
  const implicit = { a: el.hasAttribute("href") ? "link" : "", button: "button", nav: "navigation", main: "main", header: "banner", footer: "contentinfo", aside: "complementary", img: "img", ul: "list", ol: "list", li: "listitem", textarea: "textbox", select: "combobox", form: "form", table: "table", dialog: "dialog", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading" };
  const kind = (el.getAttribute("type") || "text").toLowerCase();
  const input = el.localName === "input" ? ({ checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", reset: "button", search: "searchbox" })[kind] || "textbox" : "";
  const role = el.getAttribute("role") || input || implicit[el.localName] || null;
  const parts = [];
  for (let at = el; at && at.nodeType === 1 && at.localName !== "html"; at = at.parentElement) {
    const cls = typeof at.className === "string" ? at.className.trim().split(/\\s+/).filter(Boolean)[0] : "";
    parts.unshift(at.localName + (at.id ? "#" + at.id : cls ? "." + cls : ""));
  }
  const path = (parts.length > 8 ? ["…", ...parts.slice(-8)] : parts).join(" > ");
  const bg = [document.body, document.documentElement].map((e) => e && getComputedStyle(e).backgroundColor).find((c) => c && c.startsWith("rgb") && !/, 0\\)$/.test(c));
  const rgb = bg ? bg.match(/[\\d.]+/g).map(Number) : null;
  const scheme = getComputedStyle(document.documentElement).colorScheme || "";
  const dark = rgb ? 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 128 : /^dark/.test(scheme) || (!/light/.test(scheme) && matchMedia("(prefers-color-scheme: dark)").matches);
  const field = ["input", "textarea", "select"].includes(el.localName) || el.isContentEditable;
  const picked = getSelection();
  const selected = picked && !picked.isCollapsed && el.contains(picked.anchorNode) ? cut(picked.toString(), 200) : "";
  const own = cut(el.innerText || el.textContent, 400);
  let nearby = "";
  for (let at = el.parentElement; at && !nearby && at.localName !== "body"; at = at.parentElement) { const t = cut(at.innerText, 200); if (t && t !== own) nearby = t; }
  const story = location.pathname.endsWith("/iframe.html") ? new URLSearchParams(location.search).get("id") : null;
  return { role, path, viewport: { width: innerWidth, height: innerHeight }, theme: dark ? "dark" : "light", selected: field ? "" : selected, nearby: field ? "" : nearby, story };
}`;

/** The most author rules a pick names, the cascade's winners first. */
const RULES_MOST = 6;

/** The page's own CSS rules that match a node, each with its sheet and where in it, from the debugger. */
async function rulesOf(guest: WebContents, call: Send, backendNodeId: number) {
  await call("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await call("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [backendNodeId] });
  const { matchedCSSRules = [] } = await call("CSS.getMatchedStylesForNode", { nodeId: nodeIds[0] });
  const known = sheets.get(guest.id);
  const rules: { selector: string; source: string | null }[] = [];
  for (const { rule: { origin, selectorList, styleSheetId, style: declared }, matchingSelectors } of [...matchedCSSRules].reverse()) {
    if (origin !== "regular" || rules.length >= RULES_MOST) continue;
    const selector = (matchingSelectors as number[]).map((at) => selectorList.selectors[at]?.text).filter(Boolean).join(", ") || selectorList.text;
    const sheet = styleSheetId ? known?.get(styleSheetId) : undefined;
    const range = declared?.range;
    const line = range ? (sheet?.startLine ?? 0) + range.startLine + 1 : null;
    const column = range ? (range.startLine === 0 ? (sheet?.startColumn ?? 0) : 0) + range.startColumn + 1 : null;
    const file = sheet?.sourceURL ? sheet.sourceURL.replace(/[?#].*$/, "") : "the page's own inline sheet";
    rules.push({ selector, source: line === null ? null : `${file}:${line}:${column}` });
  }
  return rules;
}

/** A picked node as describe reads it, with where it sits in its page and the page's own rules that style it. */
export async function describePicked(guest: WebContents, node: number) {
  const call = own(guest);
  const [described, context, rules] = await Promise.all([
    describe(guest, node, call) as Promise<Record<string, unknown>>,
    call("DOM.resolveNode", { backendNodeId: node }).then(({ object }) => call("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: CONTEXT, returnByValue: true })).then((ran) => ran.result?.value ?? {}, () => ({})),
    rulesOf(guest, call, node).catch(() => []),
  ]);
  return sweptAndScrubbed(guest, () => ({ ...described, ...context, rules }));
}

/** The style properties Design mode edits, as the page names them. */
const DESIGNED = ["font-size", "font-weight", "color", "padding", "margin", "gap", "border-radius", "background-color", "width", "height"];

/**
 * Design mode's live edit of node `node`: back to how it was, then all of the edit so far, `styles` set inline on it and
 * `text` as its words if it holds only words; then what it is now: its computed styles, its words, and its box. `end`:
 * "restore" puts it back for good, "keep" leaves the edit on the page, added to the chat.
 */
export async function design(guest: WebContents, node: number, deviceScale = 1, styles: Record<string, string> = {}, text?: string, end?: "restore" | "keep") {
  if (end === "keep") return void designed.get(guest.id)?.delete(node);
  if (end === "restore" && !picking.has(guest.id)) return;
  const call = own(guest);
  const edits = designed.get(guest.id);
  const was = edits?.get(node) ?? null;
  const { object } = await call("DOM.resolveNode", { backendNodeId: node });
  const functionDeclaration = `function (styles, text, names, was) { ${ELEMENT}
    const leaf = el.children.length === 0 && !["input", "textarea", "select"].includes(el.localName) && !el.isContentEditable;
    const before = { css: el.getAttribute("style"), text: leaf ? el.textContent : null };
    if (was) {
      was.css === null ? el.removeAttribute("style") : el.setAttribute("style", was.css);
      if (leaf && was.text !== null) el.textContent = was.text;
    }
    // Style declarations support shorthands (padding, margin, gap, border-radius) and drop half-typed invalid values.
    const base = (was ? was.css : before.css)?.trim();
    const extra = Object.entries(styles).filter(([k, v]) => names.includes(k) && v && !/[;{}]/.test(v)).map(([k, v]) => k + ": " + v).join("; ");
    if (extra) el.setAttribute("style", base ? base.replace(/;?\\s*$/, "; ") + extra : extra);
    if (leaf && typeof text === "string") el.textContent = text;
    const computed = getComputedStyle(el);
    return { before, computed: Object.fromEntries(names.map((n) => [n, computed.getPropertyValue(n)])), text: leaf ? el.textContent : null };
  }`;
  const args = [{ value: styles }, { value: text ?? null }, { value: DESIGNED }, { value: was }];
  const { result, exceptionDetails } = await call("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration, arguments: args, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  if (!result.value) throw new Error("Nothing pickable here.");
  const { before, ...now } = result.value;
  if (end === "restore") edits?.delete(node);
  else if (!edits?.has(node) && (Object.keys(styles).length > 0 || typeof text === "string")) edits?.set(node, before);
  const box = await boxOf(call, node, guest.getZoomFactor() * (deviceScale || 1));
  return sweptAndScrubbed(guest, () => ({ ...now, box }));
}

/** A picture of part `box` of what shows, as PNG, password fields painted out. */
export async function crop(guest: WebContents, box: Box, deviceScale = 1): Promise<Uint8Array> {
  const { png } = await pictureForAgent(guest, async (width) => ({ image: await pictureOf(guest), width }));
  const painted = nativeImage.createFromBuffer(png);
  const { width: maxW, height: maxH } = painted.getSize();
  // The picture is in CSS pixels, the box in the page's pixels on screen.
  const scale = guest.getZoomFactor() * (deviceScale || 1);
  const x = Math.min(Math.max(0, Math.round(box.x / scale)), Math.max(0, maxW - 1));
  const y = Math.min(Math.max(0, Math.round(box.y / scale)), Math.max(0, maxH - 1));
  const width = Math.min(Math.max(1, Math.round(box.width / scale)), Math.max(1, maxW - x));
  const height = Math.min(Math.max(1, Math.round(box.height / scale)), Math.max(1, maxH - y));
  return painted.crop({ x, y, width, height }).toPNG();
}

/** The whole page, down to `most`, through the debugger: the pick's or the agent's when one holds it, else its own. */
function wholePage(guest: WebContents, most: number, keepRetina: boolean): Promise<{ png: Buffer; cut: boolean }> {
  keepAwake(guest);
  return oneCapture(guest, async () => {
    if (devToolsOpen(guest)) throw new Error("devtools_open");
    await stopWatching(guest.id);
    const protocol = guest.debugger;
    const mine = !protocol.isAttached();
    if (mine) protocol.attach("1.3");
    try {
      const call = send(guest);
      let cut = false;
      const { png } = await pictureForAgent(guest, async () => {
        const { cssContentSize, cssVisualViewport } = await call("Page.getLayoutMetrics");
        const tall = Math.ceil(cssContentSize.height);
        cut = tall > most;
        const dpr = await guest.executeJavaScript("window.devicePixelRatio || 1").catch(() => 1) as number;
        const clip = { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.min(most, tall), scale: keepRetina ? 1 : 1 / Math.max(1, dpr) };
        const viewport = { width: Math.floor(cssVisualViewport.clientWidth), height: Math.floor(cssVisualViewport.clientHeight) };
        return { ...(await captureClipped(guest, clip, viewport)), width: clip.width, origin: { x: 0, y: 0 }, keepRetina };
      });
      return { png, cut };
    } finally {
      if (mine && !guest.isDestroyed() && protocol.isAttached()) protocol.detach();
    }
  });
}

/**
 * A screenshot of what shows or of the whole page, password fields painted out: its PNG for the chat, or, with `copy`,
 * put on the clipboard (preserving crisp Retina resolution); `cut` when the page was longer than the chat's CHAT_MOST,
 * or the clipboard's WHOLE_MOST.
 */
export async function shot(guest: WebContents, whole: boolean, copy: boolean): Promise<{ png?: Uint8Array; cut: boolean }> {
  const { png, cut } = whole
    ? await wholePage(guest, copy ? WHOLE_MOST : CHAT_MOST, copy)
    : { png: (await pictureForAgent(guest, async (width) => ({ image: await pictureOf(guest), width, keepRetina: copy }))).png, cut: false };
  if (!copy) return { png, cut };
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
  return { cut };
}

/** The user's wheel over the pick layer, passed on to the page under it, as the agent's shield does. */
export function wheel(guest: WebContents, at: { x: number; y: number; deltaX: number; deltaY: number }): void {
  guest.sendInputEvent({ type: "mouseWheel", x: Math.round(at.x), y: Math.round(at.y), deltaX: -at.deltaX, deltaY: -at.deltaY });
}
