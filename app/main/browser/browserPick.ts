// A Browser tab's Pick and Screenshot. Pick holds the page's debugger while it is on: the app draws the outline, the
// box, the note and the pins over the page (ui's browser/pick-layer.tsx), and asks here what is under the pointer, what
// a click picked, a picture of a part, and where the page has scrolled. Screenshot takes what shows, or the whole page
// through the debugger, for the chat or the clipboard. Points and boxes from the app are in the page's own pixels on
// screen; the page's CSS pixels are those over its zoom. Every picture has its password fields painted out, as an
// agent's has (browserAgentSecrets.ts).
import { clipboard, ClipboardItem, nativeImage, type WebContents } from "electron";

import { oneCapture } from "./browserAgent";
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

const send = (guest: WebContents): Send => (method, params) => guest.debugger.sendCommand(method, params);

/** Starts picking: the debugger is the pick's until it ends, by `pickOff`, or by the page going; the app hears it as its next ask fails. */
export async function pickOn(guest: WebContents): Promise<void> {
  if (picking.has(guest.id)) return;
  await stopWatching(guest.id);
  const protocol = guest.debugger;
  if (!protocol.isAttached()) protocol.attach("1.3");
  const finish = () => {
    if (!picking.has(guest.id)) return;
    picking.delete(guest.id);
    protocol.removeListener("detach", onDetach);
    if (!guest.isDestroyed() && protocol.isAttached()) protocol.detach();
  };
  const onDetach = () => finish();
  picking.set(guest.id, finish);
  protocol.on("detach", onDetach);
  await send(guest)("DOM.enable");
}

export const pickOff = (guest: WebContents) => picking.get(guest.id)?.();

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

/** The element under point `x`, `y`: its node, a short name and its box on screen, and the page's scroll. */
export async function spotAt(guest: WebContents, x: number, y: number) {
  const call = own(guest);
  const zoom = guest.getZoomFactor();
  // The debugger finds by the document's point, the screen's moved by the scroll; the box it gives is on the screen.
  const scroll = await scrolled(call);
  const found = await call("DOM.getNodeForLocation", { x: Math.round(x / zoom + scroll.x), y: Math.round(y / zoom + scroll.y), ignorePointerEventsNone: true }).catch(() => null);
  if (!found?.backendNodeId) return null;
  const [{ model }, { node }] = await Promise.all([call("DOM.getBoxModel", { backendNodeId: found.backendNodeId }), call("DOM.describeNode", { backendNodeId: found.backendNodeId })]);
  const quad: number[] = model.border;
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const box = { x: Math.min(...xs) * zoom, y: Math.min(...ys) * zoom, width: (Math.max(...xs) - Math.min(...xs)) * zoom, height: (Math.max(...ys) - Math.min(...ys)) * zoom };
  const attrs: string[] = node.attributes ?? [];
  const attr = (name: string) => attrs[attrs.indexOf(name) + 1];
  const id = attrs.includes("id") ? `#${attr("id")}` : "";
  const classes = attrs.includes("class") ? attr("class").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((each: string) => `.${each}`).join("") : "";
  return { node: found.backendNodeId as number, name: `${String(node.localName || node.nodeName).toLowerCase()}${id || classes}`, box, scroll };
}

/** The picked node through the agent's own script, which leaves out what fields hold, and section 3's scrubbing after it. */
export async function describe(guest: WebContents, backendNodeId: number, call: Send = send(guest)): Promise<unknown> {
  const { object } = await call("DOM.resolveNode", { backendNodeId });
  const functionDeclaration = `function () { return (${agentScriptBody})({ kind: "describe", element: this.nodeType === 1 ? this : this.parentElement }); }`;
  const { result, exceptionDetails } = await call("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  if (result.value.error) throw new Error(result.value.error);
  return sweptAndScrubbed(guest, () => result.value);
}

export const describePicked = (guest: WebContents, node: number) => describe(guest, node, own(guest));

/** A picture of part `box` of what shows, as PNG, password fields painted out. */
export async function crop(guest: WebContents, box: Box): Promise<Uint8Array> {
  const { png } = await pictureForAgent(guest, async (width) => ({ image: await pictureOf(guest), width }));
  const painted = nativeImage.createFromBuffer(png);
  // The picture is in CSS pixels, the box in the page's pixels on screen.
  const zoom = guest.getZoomFactor();
  const at = (value: number) => Math.max(0, Math.round(value / zoom));
  return painted.crop({ x: at(box.x), y: at(box.y), width: Math.max(1, at(box.width)), height: Math.max(1, at(box.height)) }).toPNG();
}

/** The whole page, down to `most`, through the debugger: the pick's or the agent's when one holds it, else its own. */
function wholePage(guest: WebContents, most: number): Promise<{ png: Buffer; cut: boolean }> {
  keepAwake(guest);
  return oneCapture(guest, async () => {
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
        const clip = { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.min(most, tall), scale: 1 };
        const viewport = { width: Math.floor(cssVisualViewport.clientWidth), height: Math.floor(cssVisualViewport.clientHeight) };
        return { ...(await captureClipped(guest, clip, viewport)), width: clip.width, origin: { x: 0, y: 0 } };
      });
      return { png, cut };
    } finally {
      if (mine && !guest.isDestroyed() && protocol.isAttached()) protocol.detach();
    }
  });
}

/**
 * A screenshot of what shows or of the whole page, password fields painted out: its PNG for the chat, or, with `copy`,
 * put on the clipboard; `cut` when the page was longer than the chat's CHAT_MOST, or the clipboard's WHOLE_MOST.
 */
export async function shot(guest: WebContents, whole: boolean, copy: boolean): Promise<{ png?: Uint8Array; cut: boolean }> {
  const { png, cut } = whole ? await wholePage(guest, copy ? WHOLE_MOST : CHAT_MOST) : { png: (await pictureForAgent(guest, async (width) => ({ image: await pictureOf(guest), width }))).png, cut: false };
  if (!copy) return { png, cut };
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
  return { cut };
}

/** The user's wheel over the pick layer, passed on to the page under it, as the agent's shield does. */
export function wheel(guest: WebContents, at: { x: number; y: number; deltaX: number; deltaY: number }): void {
  guest.sendInputEvent({ type: "mouseWheel", x: Math.round(at.x), y: Math.round(at.y), deltaX: -at.deltaX, deltaY: -at.deltaY });
}
