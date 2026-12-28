import { showToast } from "../components/toast";
import { addChip } from "../panel/chips";
import { attachInto } from "../session/files";
import { putBack } from "../session/side";
import { CHAT, HOME, selectTab, tabAnywhere } from "../shell/tab-store";
import { changeDev, devOf, elementText, type PickedElement } from "./dev";
import { agentLetGo, agentShown } from "./hands";
import { type BrowserBounds, guestOf } from "./layer";
import { browserPage } from "./pages";
import { driverOf, isDriven, userUsed } from "./pause";
import { peek } from "./peek";
import { type PagePick, withChips } from "../../../shared/chips";

/**
 * A Browser tab's Pick and Screenshot (main's browser/browserPick.ts). Pick: the user points at the page and each
 * element they click, or box they drag, with their note, goes into the chat at once as a chip with its crop attached,
 * while Pick stays on for the next. Screenshot: what shows or the whole page, into the chat or copied.
 */

/** An element of a page, as main knows it (browserPick.ts). */
type PickedNode = { node: number; process: number };
/** The element under the pointer: its node, its short name, its box on screen in the page's area, and the page's scroll. */
export type Spot = PickedNode & { name: string; box: BrowserBounds; scroll: Scroll };
export type Scroll = { x: number; y: number };

const call = <T>(op: string, id: string, args: Record<string, unknown> = {}) => window.brigadierShell.devtools(op, { guest: guestOf(id), ...args }) as Promise<T>;

export function failed(cause: unknown, context: "pick" | "shot" = "pick"): void {
  const message = cause instanceof Error ? cause.message : String(cause);
  // L128: Pick and whole-page screenshots need the debugger, which DevTools holds.
  const devMsg = context === "shot" ? "Close DevTools to take a full-page screenshot." : "Close DevTools to pick on this page.";
  showToast(message.includes("devtools_open") ? devMsg : message, { tone: "error" });
}

/** Each tab's last hold of its page's debugger, taken or let go: the next waits for it. */
const holding = new Map<string, Promise<void>>();

/**
 * Main's picker takes the page's debugger while tab `id` picks in front of the user; answers what lets go of it, so a
 * tab behind another never keeps it. Pick itself ends only if the page can't be had: DevTools has it, or the agent the
 * user handed the tab back to.
 */
export function holdPick(id: string): () => void {
  let over = false;
  const taken = (holding.get(id) ?? Promise.resolve()).then(async () => {
    if (over) return;
    if (isDriven(id)) return pickOff(id);
    if (driverOf(id)) await agentLetGo(id);
    if (over) return;
    await call("pickOn", id);
    if (!over) changeDev(id, { pickReady: true });
  }).catch((error) => {
    if (over) return;
    pickOff(id);
    failed(error);
  });
  holding.set(id, taken);
  return () => {
    over = true;
    if (devOf(id).pickReady) changeDev(id, { pickReady: false });
    holding.set(id, taken.then(() => call<void>("pickOff", id)).catch(() => {}));
  };
}

/** One Esc of Pick's in a tab: what is open in it goes first, then Pick. Peek takes every key itself, so it calls this. */
export const pickEsc = new Map<string, (id: string) => void>();

export function pickOff(id: string): void {
  if (devOf(id).picking) changeDev(id, { picking: false, pickReady: false });
}

/** Turned on, the page is the user's: an agent's tab pauses. */
export const togglePick = (id: string) => (devOf(id).picking ? pickOff(id) : (userUsed(id), changeDev(id, { picking: true })));

export const spotAt = (id: string, x: number, y: number) => call<Spot | null>("spot", id, { x, y });
/** Where a picked element is on screen now, and the part of the screen it can show in; null once it is gone. */
export type Place = { box: BrowserBounds; within: BrowserBounds } | null;
/** Where the page has scrolled, and each of `nodes` now. */
export const placesOf = (id: string, nodes: PickedNode[]) => call<{ scroll: Scroll; places: Place[] }>("places", id, { nodes });
export const wheelOn = (id: string, at: { x: number; y: number; deltaX: number; deltaY: number }) => void call("wheel", id, at).catch(() => {});
const describe = (id: string, node: number) => call<PickedElement>("describe", id, { node });

/** The chat a tab's things go to: its session's, or the open draft's for a page in front on Home. Peek's go where it opened from. */
export function chatOf(id: string): string | null {
  const shown = peek.get();
  const owner = tabAnywhere(id)?.owner ?? (shown?.id === id ? shown.owner : undefined);
  return owner?.startsWith(HOME) ? HOME : (owner ?? null);
}

const viewChat = (session: string) => ({ label: "View", run: () => selectTab(session, CHAT) });

function hostOf(id: string): string {
  try {
    return new URL(browserPage(id)?.url ?? "").host || "page";
  } catch {
    return "page";
  }
}

/** A page longer than main's browserPick.ts takes, for the chat or the clipboard. */
const cutText = (copy: boolean) => `The page is too long to take whole: this is its top ${copy ? "16,384" : "8,000"} pixels.`;

/** A screenshot of what shows, or of the whole page, into the chat as an image, or copied. */
export async function screenshot(id: string, whole: boolean, copy: boolean): Promise<void> {
  const session = copy ? null : chatOf(id);
  if (!copy && !session) {
    showToast("There is no chat open to add it to.", { tone: "error" });
    return;
  }
  // Only whole-page screenshots need the debugger (which conflicts with an active agent); visible shots don't take over.
  if (whole) {
    const driven = isDriven(id);
    userUsed(id);
    if (driven) await agentLetGo(id);
  }
  if (copy) {
    const { cut } = await call<{ cut: boolean }>("shot", id, { whole, copy: true });
    showToast(cut ? cutText(true) : whole ? "Copied the whole page" : "Copied the visible area");
    return;
  }
  const { png, cut } = await call<{ png: Uint8Array; cut: boolean }>("shot", id, { whole });
  const name = `${cut ? "Top of page" : whole ? "Whole page" : "Screenshot"} of ${hostOf(id)}.png`;
  if (!attachInto(session!, [new File([new Uint8Array(png)], name, { type: "image/png" })])) {
    showToast("Open the chat once to add pictures to it.", { tone: "error" });
    return;
  }
  showToast(cut ? cutText(false) : whole ? "Whole page added to chat" : "Screenshot added to chat", { actions: [viewChat(session!)] });
}

/** How far around a pick its crop reaches, in the page's pixels on screen. */
const AROUND = 16;

/** The part of the page a pick's crop shows: its box and a little around it, inside what shows. */
function cropBox(box: BrowserBounds, room: { width: number; height: number }): BrowserBounds {
  const x = Math.max(0, box.x - AROUND);
  const y = Math.max(0, box.y - AROUND);
  return { x, y, width: Math.max(1, Math.min(room.width, box.x + box.width + AROUND) - x), height: Math.max(1, Math.min(room.height, box.y + box.height + AROUND) - y) };
}

/** The crop with the pick outlined in the pins' colour, so the agent sees which part it is. */
async function outlined(png: Uint8Array, crop: BrowserBounds, box: BrowserBounds): Promise<Blob> {
  const picture = await createImageBitmap(new Blob([new Uint8Array(png)], { type: "image/png" }));
  try {
    const scale = picture.width / crop.width;
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const draw = canvas.getContext("2d");
    if (!draw) return new Blob([new Uint8Array(png)], { type: "image/png" });
    draw.drawImage(picture, 0, 0);
    draw.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--color-mockup-pin");
    draw.lineWidth = 2 * scale;
    draw.strokeRect((box.x - crop.x) * scale, (box.y - crop.y) * scale, box.width * scale, box.height * scale);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    picture.close();
  }
}

/** What a pick read of the page as it was clicked: the element, if one, and its crop. */
export type Taken = { picked: PickedElement | null; crop: Blob };

/** Reads a pick at once, before the page can change while its note is written. */
export async function takePick(id: string, node: number | null, box: BrowserBounds, room: { width: number; height: number }): Promise<Taken> {
  const crop = cropBox(box, room);
  const [picked, png] = await Promise.all([node === null ? null : describe(id, node), call<Uint8Array>("crop", id, { bounds: crop })]);
  return { picked, crop: await outlined(png, crop, box) };
}

/**
 * What each waiting pick is on, by its chip's id, while its page stands: its node, and for a drawn box, the node under
 * its middle with the box's place from that one's, in CSS pixels.
 */
export const pickedOn = new Map<string, PickedNode & { from?: { x: number; y: number } }>();

/** The pick goes into the chat: its crop attached, and its chip with the words the agent reads. */
export async function keepPick(id: string, taken: Taken, at: { box: BrowserBounds; scroll: Scroll; zoom: number; room: BrowserBounds; spot: Spot | null }, note: string): Promise<void> {
  const session = chatOf(id);
  if (!session) {
    showToast("There is no chat open to add it to.", { tone: "error" });
    return;
  }
  const url = browserPage(id)?.url ?? "";
  // The words the agent reads name the page as it sees it: no sign-in's secrets from the address.
  const shown = (await agentShown(id, url)).url;
  const picked = taken.picked && { ...taken.picked, url: shown };
  const label = picked ? (picked.selector.split(" > ").at(-1) ?? picked.tag) : "Area";
  const size = `${Math.round(at.box.width / at.zoom)}×${Math.round(at.box.height / at.zoom)}`;
  const box = { x: at.box.x / at.zoom + at.scroll.x, y: at.box.y / at.zoom + at.scroll.y, width: at.box.width / at.zoom, height: at.box.height / at.zoom };
  const viewport = `${Math.round(at.room.width / at.zoom)}×${Math.round(at.room.height / at.zoom)}`;
  const text = picked ? elementText(picked) : `An area I drew on ${shown}: ${size} at ${Math.round(box.x)},${Math.round(box.y)} from the page's top left, in CSS pixels, in a ${viewport} viewport.`;
  const file = `Pick of ${label.replace(/[^\w.#-]+/g, " ").trim() || "page"}.png`;
  const ids = attachInto(session, [new File([taken.crop], file, { type: "image/png" })]);
  const pick: PagePick = { tab: id, url, attachment: ids?.[0] ?? "", file, label, text, note, box };
  // Home's draft carries no chips: the words a chip sends go above what's typed, the crop beside them, if it went.
  if (session === HOME || !ids?.[0]) {
    const words = withChips("", [{ kind: "pick", id: "", pick }]);
    putBack(session, `${ids?.[0] ? words : words.replace(/\n- its crop: .*/, "")}\n`, true);
    showToast(`Added pick of ${label} to chat`);
    return;
  }
  const chip = crypto.randomUUID();
  const { spot } = at;
  if (spot) pickedOn.set(chip, { node: spot.node, process: spot.process, ...(!picked && { from: { x: (at.box.x - spot.box.x) / at.zoom, y: (at.box.y - spot.box.y) / at.zoom } }) });
  addChip(session, { kind: "pick", id: chip, pick });
}
