// CDP's own screencast, with one frame handed to the phone until it draws and acknowledges it.
import type { WebContents } from "electron";
import { AGENT_WORLD, keepAwake, pictureOf } from "./browserAgentSecrets";

type Frame = { op: "frame"; seq: number; w: number; h: number; jpeg: string };
type Watch = { awake?: ReturnType<typeof setInterval>; dialogs: Set<() => void>; control: boolean; input: Promise<unknown>; ready: Promise<void>; dialog?: object; ended: boolean; token: unknown; seq: number; delivered: number; sessions: number[]; frame?: Frame; queued?: Record<string, any>; next?: (frame: object) => void; timer?: ReturnType<typeof setTimeout>; end: () => Promise<void>; refresh?: (first: Frame) => Promise<void> };
const watches = new Map<number, Watch>();
const watched = new WeakSet<WebContents>();
const requested = new Map<number, unknown>();
export const watching = (id: number) => watches.has(id);
export const stopWatching = async (id: number) => { await watches.get(id)?.end(); };

function next(watch: Watch): Promise<object> {
  if (watch.ended) return Promise.resolve({ ended: true });
  if (watch.control && watch.dialog) return Promise.resolve({ idle: true, seq: watch.delivered, dialog: watch.dialog });
  if (watch.next) throw new Error("A frame is already on its way.");
  if (watch.frame) { watch.delivered = watch.frame.seq; return Promise.resolve(watch.frame); }
  return new Promise((resolve) => {
    watch.next = resolve;
    watch.timer = setTimeout(() => {
      watch.next = undefined;
      resolve({ idle: true, seq: watch.delivered });
    }, 20_000);
  });
}

export async function screenCall(guest: WebContents, op: Record<string, unknown>, held: () => boolean): Promise<object> {
  const old = watches.get(guest.id);
  if (op.op === "screen_hold") {
    if (!old || old.token !== op.token) throw new Error("This live view ended.");
    old.control = op.on === true;
    if (old.control && old.dialog && old.next) {
      clearTimeout(old.timer);
      old.next({ idle: true, seq: old.delivered, dialog: old.dialog });
      old.next = undefined;
    }
    return { ok: true };
  }
  if (op.op === "screen_stop") {
    if (requested.get(guest.id) === op.token) requested.delete(guest.id);
    if (old && old.token === op.token) await old.end();
    return { ok: true };
  }
  if (op.op === "screen_ack") {
    if (!old || old.token !== op.token || op.seq !== old.delivered) throw new Error("This live view ended.");
    await old.ready;
    const drawn = old.frame;
    if (drawn?.seq === op.seq) {
      old.frame = undefined;
      const sessions = old.sessions.splice(0);
      if (old.queued) {
        const params = old.queued;
        old.queued = undefined;
        old.sessions.push(...params.sessions);
        old.frame = { op: "frame", seq: ++old.seq, w: params.metadata.deviceWidth, h: params.metadata.deviceHeight, jpeg: params.data };
      }
      for (const sessionId of sessions) await guest.debugger.sendCommand("Page.screencastFrameAck", { sessionId });
    }
    const frame = next(old);
    if (drawn?.seq === 1 && old.next) void old.refresh?.(drawn).catch(() => {});
    return frame;
  }
  if (op.op !== "screen_watch" || typeof op.token !== "string") throw new Error("Unknown live view call");
  requested.set(guest.id, op.token);
  if (old) await old.end();
  if (requested.get(guest.id) !== op.token || guest.isDestroyed()) throw new Error("This live view ended.");
  if (!guest.debugger.isAttached()) guest.debugger.attach("1.3");
  const watch: Watch = { dialogs: new Set(), control: false, input: Promise.resolve(), ready: Promise.resolve(), ended: false, token: op.token, seq: 0, delivered: 0, sessions: [], end: async () => {} };
  const maxWidth = op.maxWidth === 1280 ? 1280 : 780;
  const quality = maxWidth === 780 ? 48 : 60;
  const start = () => watch.ready = watch.ready.then(async () => {
    if (watch.ended) return;
    await guest.debugger.sendCommand("Page.stopScreencast");
    watch.sessions = [];
    watch.queued = undefined;
    // A new document has a new compositor; its old frame acknowledgments cannot unblock it.
    await guest.debugger.sendCommand("Emulation.setDefaultBackgroundColorOverride", { color: { r: 255, g: 255, b: 255, a: 1 } });
    // Keep the final paint when the phone's acknowledgments fill Chromium's frame queue.
    await guest.debugger.sendCommand("Page.startScreencast", { format: "jpeg", quality, maxWidth, maxFramesInFlight: 1, sendLastFrame: true });
  });
  const navigated = () => { void start().catch(() => { void watch.end(); }); };
  const message = (_event: Electron.Event, method: string, params: Record<string, any>) => {
    if (method === "Page.javascriptDialogOpening") {
      if (held()) return;
      for (const done of watch.dialogs) done();
      watch.dialog = { type: params.type, message: String(params.message ?? "").slice(0, 500), prompt: String(params.defaultPrompt ?? "").slice(0, 500) };
      if (watch.control && watch.next) {
        clearTimeout(watch.timer);
        watch.next({ idle: true, seq: watch.delivered, dialog: watch.dialog });
        watch.next = undefined;
      }
      return;
    }
    if (method === "Page.javascriptDialogClosed") { watch.dialog = undefined; return; }
    if (method !== "Page.screencastFrame") return;
    // Chromium may produce a second frame before its first ack; keep its final state off the wire.
    if (watch.frame) { watch.queued = { ...params, sessions: [...(watch.queued?.sessions ?? []), params.sessionId] }; return; }
    watch.sessions.push(params.sessionId);
    const { deviceWidth: w, deviceHeight: h } = params.metadata;
    watch.frame = { op: "frame", seq: ++watch.seq, w, h, jpeg: params.data };
    clearTimeout(watch.timer);
    if (watch.next) watch.delivered = watch.frame.seq;
    watch.next?.(watch.frame);
    watch.next = undefined;
  };
  let ending: Promise<void> | undefined;
  watch.end = () => ending ??= (async () => {
    watch.ended = true;
    clearInterval(watch.awake);
    if (!guest.isDestroyed()) guest.setBackgroundThrottling(true);
    if (requested.get(guest.id) === watch.token) requested.delete(guest.id);
    clearTimeout(watch.timer);
    watch.next?.({ ended: true });
    guest.debugger.removeListener("message", message);
    guest.debugger.removeListener("detach", watch.end);
    guest.removeListener("destroyed", watch.end);
    guest.removeListener("did-navigate", navigated);
    await watch.ready.catch(() => {});
    if (!guest.isDestroyed() && guest.debugger.isAttached()) {
      await guest.debugger.sendCommand("Page.stopScreencast").catch(() => {});
      await guest.debugger.sendCommand("Emulation.setDefaultBackgroundColorOverride").catch(() => {});
      if (!held() && !guest.isDestroyed() && guest.debugger.isAttached()) guest.debugger.detach();
    }
    if (watches.get(guest.id) === watch) watches.delete(guest.id);
  })();
  watches.set(guest.id, watch);
  // A hidden, covered or minimised window draws nothing: kept drawing while the phone watches, as for an agent.
  keepAwake(guest);
  // keepAwake spares the window only; a minimised window still hides the tab's own page.
  guest.setBackgroundThrottling(false);
  watch.awake = setInterval(() => { if (!guest.isDestroyed()) keepAwake(guest); }, 2000);
  guest.debugger.on("message", message);
  guest.debugger.once("detach", watch.end);
  guest.once("destroyed", watch.end);
  guest.on("did-navigate", navigated);
  const frame = next(watch);
  try {
    await guest.debugger.sendCommand("Page.enable");
    await start();
    const capture = async (drawn?: Frame) => {
      const shot = await pictureOf(guest);
      // Match the screencast's DIP bounds, including scrollbars. The bitmap is in physical pixels.
      const [width, height] = await guest.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: "[innerWidth, innerHeight]" }]);
      if (!watch.next || watch.ended || watch.seq !== (drawn?.seq ?? 0)) return;
      const zoom = guest.getZoomFactor();
      const image = shot.getSize().width > maxWidth ? shot.resize({ width: maxWidth }) : shot;
      const jpeg = image.toJPEG(quality).toString("base64");
      if (drawn?.jpeg === jpeg && drawn.w === width * zoom && drawn.h === height * zoom) return;
      watch.frame = { op: "frame", seq: ++watch.seq, w: width * zoom, h: height * zoom, jpeg };
      watch.delivered = watch.seq;
      clearTimeout(watch.timer);
      watch.next(watch.frame);
      watch.next = undefined;
    };
    // A waking tab can send its old surface and then stay still. Check once after its first ack.
    if (watched.has(guest)) watch.refresh = capture;
    watched.add(guest);
    const first = await Promise.race([frame, new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))]);
    if (first) return first;
    return await Promise.race([frame, capture().then(() => frame)]);
  } catch (error) {
    await watch.end();
    throw error;
  }
}

/** The phone is the user: ordered trusted input, with none of the agent’s dialog answers. */
export function screenInput(guest: WebContents, token: unknown, input: (send: (method: string, params: object) => Promise<unknown>) => Promise<void>, interrupt = false): Promise<object> {
  const watch = watches.get(guest.id);
  if (!watch || watch.token !== token || watch.ended || !watch.control) throw new Error("This live view ended.");
  let opened = () => {};
  const dialog = new Promise<object>((resolve) => { opened = () => resolve({ done: true }); });
  const run = (interrupt ? Promise.resolve() : watch.input).then(async () => {
    if (watches.get(guest.id) !== watch || watch.token !== token || watch.ended || !watch.control || !guest.debugger.isAttached()) throw new Error("This live view ended.");
    const send = (method: string, params: object) => guest.debugger.sendCommand(method, params);
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    watch.dialogs.add(opened);
    try { await input(send); return { done: true }; }
    finally { watch.dialogs.delete(opened); await send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {}); }
  });
  if (!interrupt) watch.input = run.catch(() => {});
  return Promise.race([run, dialog]);
}

type Send = (method: string, params: object) => Promise<unknown>;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 100_000;

/** One phone input, checked again here: pointer, keys, text, scroll, dialog answers and the tab's own navigation. */
export async function phoneInput(guest: WebContents, op: Record<string, any>, send: Send, mark: (type: "mouseDown" | "keyDown") => void, keys: (key: string, modifiers: string[]) => Electron.KeyboardInputEvent[]): Promise<void> {
  // CDP ScreencastFrameMetadata deviceWidth/deviceHeight and Input.dispatchMouseEvent both use DIP coordinates.
  const pointer = (type: string, button: "none" | "left" | "right", buttons: number) =>
    send("Input.dispatchMouseEvent", { type, x: op.x, y: op.y, button, buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const at = finite(op.x) && finite(op.y);
  if ((op.kind === "click" || op.kind === "rightclick") && at) {
    const [button, buttons] = op.kind === "click" ? ["left", 1] as const : ["right", 2] as const;
    mark("mouseDown");
    await pointer("mouseMoved", "none", 0);
    await pointer("mousePressed", button, buttons);
    await pointer("mouseReleased", button, 0);
  } else if (op.kind === "move" && at) {
    await pointer("mouseMoved", "none", 0);
  } else if (op.kind === "type" && typeof op.text === "string" && op.text.length <= 65_536) {
    await guest.insertText(op.text);
  } else if (op.kind === "key" && typeof op.key === "string") {
    const events = keys(op.key, []);
    mark("keyDown");
    for (const each of events) guest.sendInputEvent(each);
  } else if (op.kind === "scroll" && at && finite(op.dx) && finite(op.dy)) {
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: op.x, y: op.y, deltaX: op.dx, deltaY: op.dy });
  } else if (op.kind === "dialog" && typeof op.accept === "boolean" && typeof op.prompt === "string" && op.prompt.length <= 65_536) {
    await send("Page.handleJavaScriptDialog", { accept: op.accept, promptText: op.prompt });
    setImmediate(() => guest.isDestroyed() || guest.emit("-cancel-dialogs"));
  } else if (op.kind === "back") {
    if (guest.navigationHistory.canGoBack()) guest.navigationHistory.goBack();
  } else if (op.kind === "forward") {
    if (guest.navigationHistory.canGoForward()) guest.navigationHistory.goForward();
  } else if (op.kind === "reload") {
    guest.reload();
  } else if (op.kind === "navigate" && typeof op.url === "string" && op.url.length <= 8_192 && /^https?:$/.test(new URL(op.url).protocol)) {
    // Not awaited: the page answers by its next frames, and a slow page holds no other input.
    void guest.loadURL(op.url).catch(() => {});
  } else throw new Error("Unknown phone input");
}
