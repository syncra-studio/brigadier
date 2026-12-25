// An agent's eyes and hands inside a page's frames, other sites' and frames in frames too. The agent's script
// (browser_agent.js) runs in each frame as it does in the page, in a world of its own, so every guard it has holds there
// by the frame's own address. All through the debugger: a visible window's input from the page's own session never goes
// into another site's frame, so a frame's goes by the session of the page that draws it. A frame's refs are f1e2: f1 is
// one document, never another's name, so a frame that loads another page or goes takes its refs with it.
import { randomUUID } from "node:crypto";

import type { WebContents } from "electron";

import { agentScriptBody, FRAMES, HANDLED, places, runScript } from "./browserAgentSecrets";
import { shownUrl } from "./browserShownUrl";
import { isCaptchaService, stopForAddress } from "./browserSignInRules";

type Op = Record<string, unknown>;
type Answer = Record<string, any> | null;
type Point = { x: number; y: number };
/** A control's middle in its page, and how many elements up from what is there the control is. */
export type Look = Point & { depth: number; frame?: Inside };
/** Of a point in a frame: the frame's name, the point on its own page, and on the page that takes its input. */
type Inside = Point & { ref: string; rootX: number; rootY: number };
/** One document: the tab's own has no parent and no name. `address` is what it's judged by, `session` the debugger's for it. */
type Frame = { ref: string; id: string; url: string; address: string; session?: string; parent?: Frame; context?: Promise<number> };

const AUTO = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }] };
/** How long a frame gets to answer a look: one that hangs mustn't hold up its page. */
const FRAME_WAIT_MS = 1500;
const GONE = "That frame isn't there any more or went to another page, so nothing was done. Read the page again.";

/** The debugger's sessions of other sites' frames, by guest, while it's attached. */
const sessions = new WeakMap<WebContents, { ready: Promise<unknown>; each: Map<string, Promise<unknown>>; end: () => void }>();
/** Each document's name, by guest. A name is never given again. */
const names = new WeakMap<WebContents, { next: number; of: Map<string, string> }>();
/** The frame the last input went into, whose quiet the next look waits for. */
const last = new WeakMap<WebContents, Frame>();

const send = (guest: WebContents, method: string, params: object, session?: string): Promise<any> => guest.debugger.sendCommand(method, params, session);
const soon = <T>(asked: Promise<T>, most = FRAME_WAIT_MS): Promise<T | null> => Promise.race([asked.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), most))]);

export const hasFrames = (guest: WebContents): boolean => guest.mainFrame.frames.length > 0;

/** The refs given so far mean nothing from now on. */
export const forgetFrameRefs = (guest: WebContents): void => names.get(guest)?.of.clear();

/** Lets go of the frames while the debugger stays, as for the phone's view of the tab. */
export async function letGoFrames(guest: WebContents): Promise<void> {
  if (!sessions.has(guest)) return;
  sessions.get(guest)?.end();
  await soon(send(guest, "Target.setAutoAttach", { ...AUTO, autoAttach: false }));
}

async function sessionsOf(guest: WebContents): Promise<(string | undefined)[]> {
  let found = sessions.get(guest);
  if (!found) {
    const each = new Map<string, Promise<unknown>>();
    const start = (session?: string) => Promise.all([soon(send(guest, "Target.setAutoAttach", AUTO, session)), soon(send(guest, "DOM.enable", {}, session))]);
    const heard = (_event: unknown, method: string, { sessionId }: { sessionId: string }) => {
      if (method === "Target.attachedToTarget") each.set(sessionId, start(sessionId));
      else if (method === "Target.detachedFromTarget") each.delete(sessionId);
    };
    const end = () => {
      guest.debugger.off("message", heard);
      guest.debugger.off("detach", end);
      sessions.delete(guest);
      last.delete(guest);
    };
    guest.debugger.on("message", heard);
    guest.debugger.on("detach", end);
    found = { ready: start(), each, end };
    sessions.set(guest, found);
  }
  await found.ready;
  // One that starts may bring the frames in it, which this goes on to.
  for (const ready of found.each.values()) await ready;
  return [undefined, ...found.each.keys()];
}

/** What a frame is judged by: its own address, or, for one with none (srcdoc, about:blank), that of the page that wrote it. */
function addressOf(url: string, parent: Frame): string | null {
  if (/^https?:/.test(url)) return url;
  if (/^blob:https?:/.test(url)) return new URL(url).origin;
  return url === "" || /^(about|data|blob):/.test(url) ? parent.address : null;
}

/**
 * Every document of the page that can be looked into, the tab's own first, each after the one around it. With `focus`
 * (the agent acts) a frame's page has the emulated focus as the tab's own has.
 */
async function framesOf(guest: WebContents, focus: boolean): Promise<Frame[]> {
  const known = names.get(guest) ?? { next: 1, of: new Map<string, string>() };
  names.set(guest, known);
  const listed: { session?: string; frame: { id: string; parentId?: string; loaderId: string; url: string } }[] = [];
  await Promise.all((await sessionsOf(guest)).map(async (session) => {
    if (session && focus) await soon(send(guest, "Emulation.setFocusEmulationEnabled", { enabled: true }, session));
    const walk = (tree: any) => {
      listed.push({ session, frame: tree.frame });
      tree.childFrames?.forEach(walk);
    };
    const answer = await soon(send(guest, "Page.getFrameTree", {}, session));
    if (answer) walk(answer.frameTree);
  }));
  const own = listed.find(({ session, frame }) => !session && !frame.parentId);
  if (!own) throw new Error("The page isn't answering. Try again in a moment.");
  const frames: Frame[] = [{ ref: "", id: own.frame.id, url: own.frame.url, address: own.frame.url }];
  // The list grows as it goes: a frame's own frames come after it.
  for (const parent of frames) {
    for (const { session, frame } of listed) {
      if (frame.parentId !== parent.id) continue;
      const address = addressOf(frame.url, parent);
      if (address === null || isCaptchaService(frame.url)) continue;
      const document = `${frame.id} ${frame.loaderId}`;
      const ref = known.of.get(document) ?? `f${known.next++}`;
      known.of.set(document, ref);
      frames.push({ ref, id: frame.id, url: frame.url, address, session, parent });
    }
  }
  return frames;
}

/** The frame's world for the agent's script: the same one each time, gone with its document. */
const contextOf = (guest: WebContents, frame: Frame): Promise<number> =>
  (frame.context ??= send(guest, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "brigadier-agent" }, frame.session).then((answer) => answer.executionContextId as number));

const CALL = `async function (op, element) { return globalThis.__ba ? { v: await globalThis.__ba({ ...op, element }, ${shownUrl.toString()}) } : null; }`;

/** Runs the agent's script in a frame, with an element of its page as `op.element`. */
async function runIn(guest: WebContents, frame: Frame, op: Op, element?: string): Promise<any> {
  const contextId = await contextOf(guest, frame);
  const payload = { ...op, isolated: true, ...(frame.parent ? { frame: frame.ref } : {}), ...(frame.address === frame.url ? {} : { address: frame.address }) };
  const call = async () => {
    const { result, exceptionDetails } = await send(guest, "Runtime.callFunctionOn", {
      executionContextId: contextId, functionDeclaration: CALL, arguments: [{ value: payload }, element ? { objectId: element } : {}], awaitPromise: true, returnByValue: true,
    }, frame.session);
    if (exceptionDetails) throw new Error("The frame refused it.");
    return result.value as { v: unknown } | null;
  };
  const ran = await call();
  if (ran) return ran.v;
  await send(guest, "Runtime.evaluate", { contextId, expression: `globalThis.__ba = (${agentScriptBody}); 0` }, frame.session);
  return (await call())?.v;
}

const evaluateIn = async (guest: WebContents, frame: Frame, expression: string): Promise<any> =>
  (await send(guest, "Runtime.evaluate", { contextId: await contextOf(guest, frame), expression, awaitPromise: true, returnByValue: true }, frame.session)).result?.value;

/** Runs the agent's script on the page around a frame, with the frame's element there. */
async function runAround(guest: WebContents, { id, parent }: Frame, op: Op): Promise<any> {
  if (!parent) throw new Error(GONE);
  const { backendNodeId } = await send(guest, "DOM.getFrameOwner", { frameId: id }, parent.session);
  const { object } = await send(guest, "DOM.resolveNode", { backendNodeId, executionContextId: await contextOf(guest, parent) }, parent.session);
  try {
    return await runIn(guest, parent, op, object.objectId);
  } finally {
    send(guest, "Runtime.releaseObject", { objectId: object.objectId }, parent.session).catch(() => {});
  }
}

/** Where the frame's own click handlers are, which only its page's own world tells (browserAgentSecrets.ts). */
async function handledIn(guest: WebContents, frame: Frame): Promise<number[]> {
  const { result } = await send(guest, "Runtime.evaluate", { contextId: await contextOf(guest, frame), expression: "document" }, frame.session);
  const { node } = await send(guest, "DOM.describeNode", { objectId: result.objectId, depth: 0 }, frame.session);
  const { object } = await send(guest, "DOM.resolveNode", { backendNodeId: node.backendNodeId }, frame.session);
  const answer = await send(guest, "Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: `function () { return ${HANDLED}; }`, returnByValue: true }, frame.session);
  for (const { objectId } of [result, object]) send(guest, "Runtime.releaseObject", { objectId }, frame.session).catch(() => {});
  return places(answer.result?.value);
}
const handledSoon = async (guest: WebContents, frame: Frame) => (await soon(handledIn(guest, frame))) ?? [];

/**
 * A point of a frame's page on the tab's, checked in each page around it: the frame shows there, drawn straight, and
 * with `clicks` nothing covers it at that point. Else why not, as the script says it.
 */
async function outward(guest: WebContents, frame: Frame, op: Op, at: Point, clicks: boolean): Promise<(Point & { frame: Inside }) | { error: string; waits?: string }> {
  let { x, y } = at;
  let root: Point | undefined;
  for (let inner = frame; inner.parent; inner = inner.parent) {
    if (!root && inner.session !== inner.parent.session) root = { x, y };
    const box = await runAround(guest, inner, { kind: "frameBox", target: op.target, waits: op.waits, width: await evaluateIn(guest, inner, "innerWidth"), ...(clicks ? { at: { x, y } } : {}) });
    if (box.error) return { error: box.error, ...(box.waits ? { waits: box.waits } : {}) };
    x = box.x + x * box.scale;
    y = box.y + y * box.scale;
  }
  return { x, y, frame: { ref: frame.ref, x: at.x, y: at.y, rootX: root?.x ?? x, rootY: root?.y ?? y } };
}

/** The document the keyboard is in, as far in as can be looked into. */
async function focusedIn(guest: WebContents, frames: Frame[]): Promise<Frame> {
  for (let at = frames[0]!; ; ) {
    const inner = frames.filter((each) => each.parent === at);
    const has = await Promise.all(inner.map((each) => soon(runAround(guest, each, { kind: "frameFocused" }))));
    const next = inner[has.indexOf(true)];
    if (!next) return at;
    at = next;
  }
}

/** A filled card, password or code in another frame than the one acted in, which a button there may well submit. */
async function filledBut(guest: WebContents, frames: Frame[], acted: Frame): Promise<string | undefined> {
  const kinds = await Promise.all(frames.filter((each) => each !== acted).map((each) => soon<string | null>(runIn(guest, each, { kind: "filled" }))));
  return ["card", "credentials", "oneTimeCode"].find((kind) => kinds.includes(kind));
}

/**
 * The page with what each frame holds under the frame's own line, set in, which no text of a frame's can undo; with a
 * `target`, that part of the page or frame it is in.
 */
async function readAll(guest: WebContents, frames: Frame[], { target, ...op }: Op, onPage: (op: Op) => Promise<unknown>): Promise<unknown> {
  const first = target ? frameNamed(frames, target) : frames[0]!;
  if (!first) return { error: `There is no ${target} on the page now: read it again for its controls' refs.` };
  const mark = randomUUID();
  const readOf = async (frame: Frame): Promise<Answer> => {
    const asked = { ...op, mark, ...(frame === first ? { target } : {}) };
    const answer = await (frame.parent ? soon(handledSoon(guest, frame).then((handled) => runIn(guest, frame, { ...asked, handled })), 2 * FRAME_WAIT_MS) : onPage(asked)) as Answer;
    if (typeof answer?.text !== "string") return answer;
    const inside = await Promise.all(frames.filter((each) => each.parent === frame).map(async (each) => {
      const [at, page] = await Promise.all([soon(runAround(guest, each, { kind: "frameAt" })), readOf(each)]);
      return { at, url: each.url, page: typeof page?.text === "string" ? page : undefined };
    }));
    const lines: string[] = [];
    let { at: middle = 0, scrolled } = answer;
    for (const [index, line] of answer.text.split("\n").entries()) {
      const shows = index === answer.at;
      if (shows) middle = lines.length;
      const [said, place] = line.split(` ${mark}:`);
      const held = place === undefined ? undefined : inside.find(({ at }) => at === Number(place));
      if (place === undefined || !held?.page) {
        lines.push(place === undefined ? line : `${said} (what it holds can't be read)`);
        continue;
      }
      lines.push(/^https?:/.test(held.url) ? `${said} -> ${shownUrl(held.url).slice(0, 100)}` : said);
      if (!held.page.text) continue;
      // The frame at the middle of the screen shows its own middle there.
      if (shows) [middle, scrolled] = [lines.length + held.page.at, scrolled || held.page.scrolled];
      for (const each of held.page.text.split("\n")) lines.push(`  ${each}`);
    }
    return { ...answer, text: lines.join("\n"), at: middle, scrolled };
  };
  const answer = await readOf(first);
  // A frame's part is still the tab's page.
  const page = first.parent ? { ...(answer ?? { error: GONE }), url: guest.getURL(), title: guest.getTitle() } as Answer : answer;
  const most = Number(op.max) || 20_000;
  if (typeof page?.text !== "string" || page.text.length <= most) return page;
  return { ...page, text: `${page.text.slice(0, most)}\n(The page goes on: ${page.text.length - most} more characters not shown.)` };
}

const PDF_VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const PDF_WAIT_MS = 5000;
/** The viewer hands over what is selected, to its own page alone, so all of it is selected first; with how far down it the screen's middle is, 0 to 1. */
const PDF_TEXT = `new Promise((done) => {
  addEventListener("message", function heard({ data }) {
    if (data?.type !== "getSelectedTextReply") return;
    removeEventListener("message", heard);
    const { position, size, contentSize } = document.querySelector("pdf-viewer").viewport;
    done({ text: data.selectedText, scrolled: position.y > 0, middle: (position.y + size.height / 2) / (contentSize.height || Infinity) });
  });
  for (const type of ["selectAll", "getSelectedText"]) postMessage({ type }, location.origin);
})`;

/** A tab's PDF as its page's text, from the viewer in the page's frame; null for any other page. */
async function readPdf(guest: WebContents, op: Op, onPage: (op: Op) => Promise<unknown>): Promise<unknown> {
  const viewer = guest.mainFrame.frames.find(({ url }) => url.startsWith(PDF_VIEWER));
  if (!viewer) return null;
  const said = await soon(viewer.executeJavaScript(PDF_TEXT) as Promise<Answer>, PDF_WAIT_MS);
  const lines = String(said?.text ?? "").split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const text = lines.join("\n").slice(0, Number(op.max) || 20_000);
  // The text has no places of its own, so the line on screen is as far down it as the screen is down the pages.
  const at = Math.floor((said?.middle ?? 0) * lines.length);
  return { ...(await onPage(op) as object), at, scrolled: said?.scrolled ?? false, text: text || "(A PDF with no text to read here, or one still loading: a screenshot shows it.)" };
}

/** Where a scroll with no ref goes: into the innermost frame under the page's middle, a screen of it. */
async function scrollPoint(guest: WebContents, frames: Frame[], answer: Answer): Promise<Answer> {
  if (!answer?.point) return answer;
  let at = frames[0]!;
  let point: Point = answer.point;
  let root = point;
  for (;;) {
    let next: { frame: Frame; point: Point } | undefined;
    for (const frame of frames.filter((each) => each.parent === at)) {
      const box = await soon<Answer>(evaluateIn(guest, frame, "innerWidth").then((width) => runAround(guest, frame, { kind: "frameBox", width, over: point })));
      if (box && !box.error) next = { frame, point: { x: (point.x - box.x) / box.scale, y: (point.y - box.y) / box.scale } };
    }
    if (!next) break;
    if (next.frame.session !== at.session) root = next.point;
    ({ frame: at, point } = next);
  }
  if (!at.parent) return answer;
  const height = Number(await evaluateIn(guest, at, "document.scrollingElement?.scrollHeight > innerHeight + 1 ? innerHeight : 0"));
  const most = height ? Math.round(height * 0.8) : Infinity;
  return {
    ...answer,
    scroll: Math.sign(answer.scroll) * Math.min(Math.abs(answer.scroll), most),
    point: { ...answer.point, frame: { ref: at.ref, ...point, rootX: root.x, rootY: root.y } },
  };
}

const FRAMED = new Set<unknown>(["read", "click", "type", "press", "hover", "scroll", "place", "insert", "upload"]);
const SEES_HANDLERS = new Set<unknown>(["click", "place", "hover"]);
export const runsInFrames = (op: Op): boolean => FRAMED.has(op.kind);

/**
 * The agent's script on a page with frames, the debugger on: a read of all of them, or an act on the control its ref
 * names. `onPage` runs it on the tab's own page, as where there are no frames. A point comes back as the tab's page has it.
 */
export async function runInFrames(guest: WebContents, op: Op, focus: boolean, onPage: (op: Op) => Promise<unknown>): Promise<unknown> {
  const all = await framesOf(guest, focus);
  // As a tab at a sign-in's address, a frame at one is the user's at Ask.
  const theirs = new Set<Frame | undefined>();
  if (!op.allowPassword && op.kind !== "hover" && op.kind !== "scroll") for (const each of all) if (each.parent && (theirs.has(each.parent) || stopForAddress(each.address))) theirs.add(each);
  const frames = all.filter((each) => !theirs.has(each));
  if (op.kind === "read") return (!op.target && (await readPdf(guest, op, onPage))) || readAll(guest, frames, op, onPage);
  if (op.kind === "scroll" && !op.target) return scrollPoint(guest, frames, await onPage(op) as Answer);
  const frame = op.target ? frameNamed(frames, op.target) : await focusedIn(guest, frames);
  if (!frame) return { error: `There is no ${op.target} on the page now: read it again for its controls' refs.` };
  const asked = ["click", "type", "press", "place"].includes(String(op.kind)) ? { ...op, elsewhere: await filledBut(guest, frames, frame) } : op;
  if (!frame.parent) {
    if (op.kind === "insert") last.delete(guest);
    return onPage(asked);
  }
  try {
    if (op.kind === "insert") {
      last.set(guest, frame);
      return await runIn(guest, frame, asked);
    }
    const hidden = await outward(guest, frame, op, { x: 0, y: 0 }, false);
    if ("error" in hidden) return hidden;
    const answer = await runIn(guest, frame, SEES_HANDLERS.has(op.kind) ? { ...asked, handled: await handledSoon(guest, frame) } : asked) as Answer;
    const at = answer?.point ?? answer?.seen;
    if (!answer || !at) return answer && { ...answer, frame: frame.ref };
    const out = await outward(guest, frame, op, at, Boolean(answer.point) && op.kind !== "type");
    if ("error" in out) return { modals: answer.modals, page: answer.page, ...out };
    return { ...answer, frame: frame.ref, [answer.point ? "point" : "seen"]: { ...at, ...out } };
  } catch (error) {
    if (guest.isDestroyed() || !guest.debugger.isAttached()) throw error;
    return { error: GONE };
  }
}

/**
 * Puts the files in the file field `op.target` is of, as the page's own chooser would. The script finds the field, and
 * tells the debugger's side which it is by an event only the two know the name of.
 */
export async function filesInto(guest: WebContents, op: Op, files: string[]): Promise<void> {
  const frame = frameNamed(await framesOf(guest, true), op.target);
  if (!frame) throw new Error(GONE);
  const event = randomUUID();
  await evaluateIn(guest, frame, `addEventListener("${event}", (event) => { globalThis.__baField = event.composedPath()[0]; }, { capture: true, once: true }); 0`);
  const asked = { ...op, kind: "fileField", event };
  const found = await (frame.parent ? runIn(guest, frame, asked) : runScript(guest, asked)) as Answer;
  if (found?.error) throw new Error(found.error);
  const { result } = await send(guest, "Runtime.evaluate", { contextId: await contextOf(guest, frame), expression: "globalThis.__baField" }, frame.session);
  if (!found || !result?.objectId) throw new Error(GONE);
  if (frame.parent) last.set(guest, frame);
  else last.delete(guest);
  await send(guest, "DOM.setFileInputFiles", { files, objectId: result.objectId }, frame.session);
}

/** The document a ref is of: the tab's own for a plain one, none for a frame's that is gone. */
function frameNamed(frames: Frame[], ref: unknown): Frame | undefined {
  const name = /^(f\d+)e\d+$/.exec(String(ref))?.[1] ?? "";
  return frames.find((each) => each.ref === name);
}

/** What input needs of the document it goes into: its place and session for the debugger, and the script and looks there. */
export type Into = Point & { session?: string; run: (op: Op) => Promise<unknown>; closedRoot: () => Promise<boolean>; secret: () => Promise<boolean> };

/** The tab's own page as input's, and each frame's: `point` is the tab's, in the input's own pixels. */
export async function intoPage(guest: WebContents, { x, y }: Point, look: Look): Promise<Into> {
  const inside = look.frame;
  const point = { x, y };
  const frame = inside && frameNamed(await framesOf(guest, true), `${inside.ref}e0`);
  if (inside && !frame?.parent) throw new Error(GONE);
  if (!frame || !inside) return { ...point, ...looksIn(guest, undefined, look) };
  let root = frame;
  while (root.parent && root.parent.session === root.session) root = root.parent;
  // Another site's frame takes its input in its own CSS pixels at any zoom; one the tab's own page draws, in the tab's.
  return { ...(root.parent ? { x: Number(inside.rootX), y: Number(inside.rootY), session: root.session } : point), ...looksIn(guest, frame, look) };
}

/**
 * Moves the pointer there with `move`; in a frame until the frame itself says it came to that point, else nothing may
 * be pressed: right after a scroll the browser can still send it to the frame that was there before.
 * shortcut: a frame of the tab's own site in another site's one refuses while Device sizes shows the page scaled down.
 */
export async function pointAt(into: Into, { frame }: Look, move: () => Promise<unknown>): Promise<void> {
  if (!frame) return void (await move());
  for (let tries = 0; tries < 10; tries++) {
    await into.run({ kind: "aim" });
    await move();
    if (await into.run({ kind: "aimed", at: { x: frame.x, y: frame.y } })) return;
  }
  throw new Error("The pointer didn't come to that place in its frame, so nothing was done. Read the page again, or ask the user.");
}

/** Where the next key goes, if that is still the document `name` its look was in. */
export async function intoFocused(guest: WebContents, name = ""): Promise<Into> {
  const frame = hasFrames(guest) ? await focusedIn(guest, await framesOf(guest, true)) : undefined;
  if ((frame?.ref ?? "") !== name) throw new Error("The focus moved to another frame, so no key was sent. Read the page again.");
  return { x: 0, y: 0, session: frame?.session, ...looksIn(guest, frame?.parent && frame) };
}

/** The keys an agent's press names, as key codes; letters and digits are their own. */
const KEY_NUMBERS: Record<string, number> = {
  Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, Space: 32,
  ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};

/** A key into another site's frame, which the tab's own widget events never reach. `types` when it types its character. */
export async function keyInFrame(guest: WebContents, session: string, key: string, modifiers: string[], types: boolean): Promise<void> {
  const shown = key === "Space" ? " " : modifiers.includes("shift") && key.length === 1 ? key.toUpperCase() : key;
  const letter = /^[a-z]$/i.test(key), digit = /^\d$/.test(key), f = /^F(\d+)$/.exec(key)?.[1];
  const event = {
    key: shown,
    code: letter ? `Key${key.toUpperCase()}` : digit ? `Digit${key}` : key.length > 1 ? key : "",
    windowsVirtualKeyCode: KEY_NUMBERS[key] ?? (letter || digit ? key.toUpperCase().charCodeAt(0) : f ? 111 + Number(f) : 0),
    modifiers: ["alt", "control", "meta", "shift"].reduce((all, each, bit) => all | (modifiers.includes(each) ? 1 << bit : 0), 0),
  };
  await send(guest, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...event }, session);
  if (types) await send(guest, "Input.dispatchKeyEvent", { type: "char", ...event, text: key === "Enter" ? "\r" : shown }, session);
  await send(guest, "Input.dispatchKeyEvent", { type: "keyUp", ...event }, session);
}

function looksIn(guest: WebContents, frame: Frame | undefined, look?: Look): Pick<Into, "run" | "closedRoot" | "secret"> {
  return {
    run: async (op) => {
      if (op.kind === "watchEffect") {
        if (frame) last.set(guest, frame);
        else last.delete(guest);
      }
      return frame ? runIn(guest, frame, op) : runScript(guest, op);
    },
    closedRoot: async () => (look ? intoClosedRoot(guest, look.frame ?? look, look.depth, frame) : false),
    secret: async () => (frame ? evaluateIn(guest, frame, FOCUSED_SECRET) : send(guest, "Runtime.evaluate", { expression: FOCUSED_SECRET, returnByValue: true }).then(({ result }) => result?.value)).then((value) => value !== false),
  };
}

/** Until the frame the last input went into is quiet, or the page it went to is there, `most` at the latest. */
export async function quietInFrame(guest: WebContents, op: { ms: number; most: number; startUntil: number }): Promise<void> {
  const frame = last.get(guest);
  if (!frame) return;
  const until = Date.now() + op.most;
  await soon(runIn(guest, frame, { kind: "quiet", ...op }).catch(async () => {
    while (Date.now() < until && !guest.isDestroyed() && guest.isLoading()) await new Promise((resolve) => setTimeout(resolve, 50));
  }), op.most + 50);
}

const isInside = ({ parent }: Frame, outer: Frame): boolean => Boolean(parent) && (parent === outer || isInside(parent!, outer));

/** What a picture of a frame's control takes: the part of it that shows, on the tab's page, brought into view first if it may be. */
export async function areaInFrame(guest: WebContents, focus: boolean, ref: string, mayScroll: boolean): Promise<Record<string, any>> {
  const frames = await framesOf(guest, focus), frame = frameNamed(frames, ref);
  if (!frame?.parent) return { error: `There is no ${ref} on the page now: read it again for its controls' refs.` };
  if (mayScroll) await runIn(guest, frame, { kind: "scroll", target: ref });
  let before = "";
  // The pages around it scroll after the frame says it did, and it draws later still: looked at until it stays.
  for (let looks = 0; ; looks++) {
    const area = await runIn(guest, frame, { kind: "area", target: ref });
    if (area.error) return area;
    let shows = { left: area.x - area.scrolled.x, top: area.y - area.scrolled.y, right: area.x - area.scrolled.x + area.width, bottom: area.y - area.scrolled.y + area.height };
    let viewport = area.viewport;
    const cut = () => {
      shows = { left: Math.max(shows.left, 0), top: Math.max(shows.top, 0), right: Math.min(shows.right, viewport.width), bottom: Math.min(shows.bottom, viewport.height) };
    };
    cut();
    for (let inner = frame; inner.parent; inner = inner.parent) {
      const box = await runAround(guest, inner, { kind: "frameBox", target: ref, width: viewport.width });
      if (box.error) return box;
      shows = { left: box.x + shows.left * box.scale, top: box.y + shows.top * box.scale, right: box.x + shows.right * box.scale, bottom: box.y + shows.bottom * box.scale };
      viewport = box.viewport;
      cut();
    }
    const now = JSON.stringify(shows);
    if (now !== before && looks < 10) {
      before = now;
      // A frame in the picture draws on its own, and slowly at first when it comes into view.
      await Promise.all(frames.filter((each) => each === frame || area.framed && isInside(each, frame)).map((each) => soon(evaluateIn(guest, each, FRAMES))));
      continue;
    }
    const page = await runScript(guest, { kind: "area" }) as Record<string, any>;
    return { ...page, x: shows.left + page.scrolled.x, y: shows.top + page.scrolled.y, width: shows.right - shows.left, height: shows.bottom - shows.top };
  }
}

/** Whether the page's focused element, through open shadow roots, is a password field or one that looks like it. */
const FOCUSED_SECRET = `(() => {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  if (!at || !at.getAttribute) return false;
  return at.type === "password" || /\\b(current|new)-password\\b/i.test(at.getAttribute("autocomplete") || "") || (getComputedStyle(at).webkitTextSecurity || "none") !== "none";
})()`;

/** The elements under a point of the page, the one a click there reaches first, up to `depth` of them, through open shadow roots. */
const UNDER = ({ x, y }: Point, depth: number) => `((x, y, depth) => {
  let at = document.elementFromPoint(x, y);
  while (at?.shadowRoot) {
    const inner = at.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === at) break;
    at = inner;
  }
  const found = [];
  for (; at && found.length < depth; at = at.parentElement || at.getRootNode().host) found.push(at);
  return found;
})(${Number(x)}, ${Number(y)}, ${Number(depth)})`;

/** Whether a click at a point of the page goes into a closed shadow root, which no script sees into: only the debugger tells. */
async function intoClosedRoot(guest: WebContents, at: Point, depth: number, frame?: Frame): Promise<boolean> {
  const ask = (method: string, params: object) => send(guest, method, params, frame?.session);
  const frameId = frame?.id ?? (await ask("Page.getFrameTree", {})).frameTree.frame.id;
  // A world of its own, as the agent's script has: the page can't stand in for what it calls.
  const { executionContextId } = await ask("Page.createIsolatedWorld", { frameId, worldName: "brigadier-look" });
  const { result: list } = await ask("Runtime.evaluate", { expression: UNDER(at, depth), contextId: executionContextId });
  if (!list.objectId) return false;
  const { result: members } = await ask("Runtime.getProperties", { objectId: list.objectId, ownProperties: true });
  for (const { value } of members) {
    if (!value?.objectId) continue;
    const { node } = await ask("DOM.describeNode", { objectId: value.objectId, depth: 0 });
    if (node.shadowRoots?.some((root: { shadowRootType?: string }) => root.shadowRootType === "closed")) return true;
  }
  return false;
}
