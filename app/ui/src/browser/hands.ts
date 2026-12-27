// An agent's hands on a page (agent.ts's calls): the script looks, the cursor glides to what it found, and real input
// goes in under the focus guard. The main process holds the debugger (main's browser/browserAgent.ts).
import { SENSITIVE, askOf, urlOf } from "./agent-answer";
import { devOf } from "./dev";
import { guardFocus, userComposing } from "./focus-guard";
import { agentPage, loadPage, pageBounds, setPageAwake } from "./layer";
import { dropOverlay, glideTo, pressAt, raiseShield } from "./overlay";
import { takeBackTab } from "./give";
import { devToolsOpen, driverOf, isPaused, tellSeen, userUsed } from "./pause";
import { isWindow, tabOf, windowOf, windowsOf } from "./windows";

type Answer = Record<string, unknown>;
const agent = (call: Record<string, unknown>) => window.brigadierShell.agent(call);

const script = (guest: number, op: Answer) => agent({ call: "script", guest, op }) as Promise<Answer | null>;

/** The user has the tab now: they took it over, or took it back (Stop), so nothing more goes into the page. */
const overtaken = (id: string) => isPaused(tabOf(id)) || !driverOf(tabOf(id));

const COMPOSING = "The user is typing with an input method in Brigadier, so nothing was sent, to keep their unfinished text. Try again in a moment.";

/** How long an action waits for its control before input, at most, and how often it looks. */
const WAIT_MS = 5000;
const LOOK_MS = 100;
/** How often a wait looks for what ends it at once. */
const STOP_MS = 50;
/** How long a call waits for the debugger to come on, at most. */
const ATTACH_MS = 1000;

/**
 * What one action waits for, over all its looks: until when, in which document, and what its boxes and dialogs were as
 * the wait began; `for` and `refused` are the last look's.
 */
type Wait = { until: number; generation: number; page?: unknown; for?: string; refused?: string; said?: number; modals?: string[] };
type Waiting = Answer & { error: string; waits: string };
const isWaiting = (answer: unknown): answer is Waiting => Boolean((answer as { waits?: unknown } | null)?.waits);

/** The wait of an action that starts now. */
export const waitFrom = (id: string): Wait => ({ until: Date.now() + WAIT_MS, generation: agentPage(id).generation });

/** Page pixels to the debugger's input pixels, the same at any zoom: the scale Device sizes shows a tab's page at. */
const inputScaleOf = (id: string) => (isWindow(id) ? 1 : devOf(id).deviceScale || 1);
/** Page pixels to the tab's on screen, where the cursor is drawn. */
const scaleOf = (id: string) => agentPage(id).zoom * inputScaleOf(id);

const sleep = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

/** What ends a wait at once: the user's take-over, or a page that isn't there any more. */
function stopOf(id: string, { generation }: Wait): Answer | null {
  if (overtaken(id)) return { paused: devToolsOpen(tabOf(id)) ? "devtools" : "user" };
  if (isWindow(id) && !windowOf(id)) return { error: `The window ${id} closed before its control was ready, so nothing was done.` };
  return agentPage(id).generation === generation ? null : { error: "The page went to another before its control was ready, so nothing was done. Read it again." };
}

/** What ends a wait: a stop, or its limit, with the last refusal. */
const endOf = (id: string, wait: Wait): Answer | null =>
  stopOf(id, wait) ?? (wait.refused && Date.now() >= wait.until ? { error: wait.refused } : null);

/** What `going` answers, unless the wait ends first: only for what does nothing to the control. */
async function orEnd<T>(id: string, wait: Wait, going: Promise<T>): Promise<{ answer: T } | { end: Answer }> {
  const answered = going.then((answer) => ({ answer }), (error: unknown) => {
    const end = stopOf(id, wait);
    if (end) return { end };
    throw error;
  });
  answered.catch(() => {});
  for (;;) {
    const first = await Promise.race([answered, sleep(STOP_MS)]);
    if (first) return first;
    const end = endOf(id, wait);
    if (end) return { end };
  }
}

/** A look at an action's control, which does nothing to it. */
async function look(id: string, op: Answer, wait: Wait): Promise<Answer | null> {
  const looked = await orEnd(id, wait, script(agentPage(id).guest, { ...op, trusted: true, waits: Boolean(op.target), page: wait.page }));
  if ("end" in looked) return looked.end;
  wait.page ??= looked.answer?.page;
  return looked.answer;
}

/** How many boxes the page asked in: the page's own box functions answer by themselves while the agent holds it. */
const boxes = (id: string, wait: Wait) => orEnd(id, wait, agent({ call: "dialogsCount", guest: agentPage(id).guest }) as Promise<number>);

/** The box or dialog the page opened since the wait began, as what ends it. */
async function openedOf(id: string, { modals: now, before }: Answer, wait: Wait): Promise<Answer | null> {
  const error = wait.for ? `${wait.refused} Stopped waiting for ${wait.for}: the page opened a dialog.` : "The page opened a dialog, so nothing was done.";
  wait.modals ??= (before ?? now) as string[] | undefined;
  if ((now as string[] | undefined)?.some((each) => !wait.modals?.includes(each))) return { error };
  if (wait.said === undefined) return null;
  const count = await boxes(id, wait);
  if ("end" in count) return count.end;
  return count.answer > wait.said ? { error, dialogs: await agent({ call: "dialogs", guest: agentPage(id).guest }) } : null;
}

/** The first look of `op`, once its control is still. It may act (a select, a 0x0 toggle), so it's always heard out. */
async function tried(id: string, op: Answer, wait: Wait): Promise<Answer | null> {
  if (op.target) {
    const answer = await look(id, { ...op, still: true }, wait);
    const end = (answer && (await openedOf(id, answer, wait))) ?? endOf(id, wait);
    if (end || !answer?.still) return end ?? answer;
  }
  return script(agentPage(id).guest, { ...op, trusted: true, waits: Boolean(op.target), page: wait.page });
}

/**
 * The first look at an action's control, once the control is ready for it: a refusal that may change is waited on, from
 * `refused` where there is one, and given at the limit. Only looks are repeated: one that did something is the answer.
 */
async function ready(id: string, op: Answer, wait: Wait, refused?: Waiting): Promise<Answer | null> {
  const first = refused ?? (await tried(id, op, wait));
  if (!isWaiting(first)) return first;
  const note = (answer: Waiting) => {
    wait.for = answer.waits;
    wait.refused = answer.error;
  };
  note(first);
  // Looked at right before: a hold taken after the user's take-over would stay on their tab.
  const ended = endOf(id, wait);
  if (ended) return ended;
  const { guest } = agentPage(id);
  // The page's own boxes are answered from now on, where they'd hold it up.
  const held = await orEnd(id, wait, agent({ call: "attach", guest }).catch(() => {}));
  if ("end" in held) return held.end;
  if (wait.said === undefined) {
    const count = await boxes(id, wait);
    if ("end" in count) return count.end;
    wait.said = count.answer;
  }
  for (;;) {
    await sleep(LOOK_MS);
    const end = endOf(id, wait);
    if (end) return end;
    const answer = await tried(id, op, wait);
    if (!isWaiting(answer)) return answer;
    note(answer);
  }
}

/** How often the pointer follows a control that moves from under it. */
const FOLLOWS = 5;

/** `frame`: where it is in the page's frame that holds it (main's browser/browserAgentFrames.ts). */
type Point = { x: number; y: number; depth: number; frame?: { ref: string } };
const pointOf = (answer: unknown) => (answer as { point?: Point } | null)?.point;

/** The cursor goes to what a key, a scroll or a script reached, beside the action: nothing waits for it. */
function show<T>(id: string, op: Answer, answer: T, at = (answer as { seen?: { x: number; y: number } } | null)?.seen): T {
  const zoom = scaleOf(id);
  if (at && !overtaken(id)) void glideTo(id, String(op.label ?? "Brigadier"), { x: at.x * zoom, y: at.y * zoom });
  return answer;
}

/** Reads a page, or acts on one of its controls, which it waits for as `wait` has it. */
export async function agentRun(id: string, op: Answer, wait = waitFrom(id)): Promise<unknown> {
  const answer = await act(id, op, wait);
  const refusal = (answer as { error?: unknown } | null)?.error;
  if (!wait.for || refusal !== wait.refused || Date.now() < wait.until) return answer;
  return { ...(answer as Answer), error: `${refusal} Waited ${WAIT_MS / 1000} s for ${wait.for}.` };
}

async function act(id: string, op: Answer, wait: Wait, refused?: Waiting): Promise<unknown> {
  const { guest, element, zoom } = agentPage(id);
  const scale = scaleOf(id), input = inputScaleOf(id);
  if (op.kind === "press") return press(id, op, wait);
  if (op.kind === "drag") return drag(id, op, wait);
  if (op.kind === "upload") return upload(id, op, wait);
  if (op.kind === "hover" || op.kind === "scroll") {
    const answer = op.kind === "hover" ? await ready(id, op, wait) : await script(guest, op);
    const point = pointOf(answer);
    if (!point) return show(id, op, answer);
    const at = { x: point.x * input, y: point.y * input };
    if (op.kind === "hover") await glideTo(id, String(op.label ?? "Brigadier"), { x: point.x * scale, y: point.y * scale });
    const stop = stopOf(id, wait);
    if (stop) return stop;
    const scrolled = Number((answer as { scroll?: unknown }).scroll ?? 0) * zoom;
    // A scroll is the page's own wheel under its middle, as a person's: it reaches the list there, not only the window.
    if (op.kind === "hover") return await agent({ call: "hover", guest, ...at, look: point });
    show(id, op, null, point);
    const done = await agent({ call: "scroll", guest, ...at, look: point, [(answer as { sideways?: unknown }).sideways ? "deltaX" : "deltaY"]: scrolled });
    return { ...(done as Answer | null), look: { x: point.x, y: point.y } };
  }
  if (op.kind !== "click" && op.kind !== "type") return show(id, op, await script(guest, op));
  const answer = await ready(id, op, wait, refused);
  const point = pointOf(answer);
  if (!point) return answer;

  await glideTo(id, String(op.label ?? "Brigadier"), { x: point.x * scale, y: point.y * scale });
  const stop = stopOf(id, wait);
  if (stop) return stop;

  if (op.kind === "click") {
    const clicked = await clickAt(id, op, point, wait);
    // Not pressed, and it may be ready yet.
    return isWaiting(clicked) ? await act(id, op, wait, clicked) : clicked;
  }
  // The field must still be the one with the focus, and what it was.
  const place = await script(guest, { ...op, kind: "place", typing: true, page: wait.page });
  if (place && ("error" in place || "ask" in place)) return place;

  if (overtaken(id)) return { paused: "user" };
  if (userComposing()) return { error: COMPOSING };
  const release = guardFocus(element);
  try {
    const typed = await script(guest, { kind: "insert", target: op.target, text: op.text, page: wait.page, allowPassword: op.allowPassword });
    return typed && "error" in typed || op.submit !== true ? typed : await agent({ call: "enter", guest, frame: point.frame?.ref });
  } finally {
    release();
  }
}

/**
 * Clicks a control whose middle was at `from`. The real pointer goes there first, so what the page does about it is done
 * before the last look at where and what the control is, and nothing moves between that look and the press.
 */
async function clickAt(id: string, op: Answer, from: Point, wait: Wait): Promise<unknown> {
  const { guest, element } = agentPage(id);
  const scale = scaleOf(id), input = inputScaleOf(id);
  let at = from;
  for (let follows = 0; ; follows++) {
    await agent({ call: "hover", guest, x: at.x * input, y: at.y * input, look: at });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const place = await look(id, { ...op, kind: "place" }, wait);
    const there = pointOf(place);
    if (!there) return place;
    const moved = Math.abs(there.x - at.x) > 0.5 || Math.abs(there.y - at.y) > 0.5;
    at = there;
    if (!moved) break;
    if (follows === FOLLOWS) return { error: `${op.target} keeps moving, so it wasn't clicked. Try again in a moment.`, waits: "it to stop moving" };
    await glideTo(id, String(op.label ?? "Brigadier"), { x: at.x * scale, y: at.y * scale });
    if (overtaken(id)) return { paused: "user" };
  }
  const stop = stopOf(id, wait);
  if (stop) return stop;
  if (userComposing()) return { error: COMPOSING };
  const release = guardFocus(element);
  try {
    pressAt(id);
    return await agent({ call: "click", guest, x: at.x * input, y: at.y * input, look: at, press: { count: op.count, button: op.button, modifiers: op.modifiers }, confirm: op.confirm === true, answer: op.answer });
  } finally {
    release();
  }
}

/**
 * What keeps a drag from its two ends: why one can't be used, else what they ask, as one question that names both, so
 * one yes covers the drag: the gravest is its kind.
 */
function heldBy([from, to]: (Answer | null)[]): Answer | null {
  const asks = [askOf(from), askOf(to)], [first, second] = asks.filter((each) => each !== null);
  if (!pointOf(from) && !asks[0]) return from;
  if (!pointOf(to) && !asks[1]) return to;
  if (!first) return null;
  // A yes is for one address.
  if (urlOf(from) !== urlOf(to)) return { error: "The two places are in different frames, so nothing was dragged. Agents can only drag inside one frame: ask the user." };
  const reasons = [...first.reasons, ...(second?.reasons ?? [])];
  const sensitive = SENSITIVE.find((each) => each === first.sensitive || each === second?.sensitive);
  const [start, end] = [from, to].map((each, at) => String(asks[at]?.what ?? each?.what).replace(/ ""(?=,|$)/, ""));
  return { ...(asks[0] ? from : to), ask: { sensitive, reasons, what: `${start} to ${end}` } };
}

/**
 * Drags from one control or place to another, which must show at once. As for a click, the pointer is at the start
 * before the last look at both.
 */
async function drag(id: string, op: Answer, wait: Wait): Promise<unknown> {
  const { guest, element } = agentPage(id);
  const scale = scaleOf(id), input = inputScaleOf(id);
  const glide = ({ x, y }: Point) => glideTo(id, String(op.label ?? "Brigadier"), { x: x * scale, y: y * scale });
  const start = { ...op, drag: true, kind: "click" };
  const first = await ready(id, start, wait);
  if (!pointOf(first)) {
    if (!first?.ask) return first;
    // Asked before it was brought into view: both ends must be, for one question about a drag that can be done.
    await script(guest, { kind: "scroll", target: op.target });
  }
  const ends = async () => [await look(id, { ...start, kind: "place" }, wait), await look(id, { ...start, kind: "place", target: op.to }, wait)];
  let both = await ends();
  const reached = (end: Answer | null) => Boolean(pointOf(end) || end?.ask);
  if (reached(both[0]) && both[1] && "error" in both[1]) {
    await script(guest, { kind: "scroll", target: op.to });
    both = await ends();
    if (!reached(both[0]) && reached(both[1])) return { error: `${op.target} and ${op.to} don't show at the same time, so nothing was dragged. Drag it to something nearer, then on from there.` };
  }
  const held = heldBy(both), [at, there] = both.map(pointOf);
  if (held || !at || !there) return held;
  await glide(at);
  const taken = stopOf(id, wait);
  if (taken) return taken;
  await agent({ call: "hover", guest, x: at.x * input, y: at.y * input, look: at });
  await sleep(50);
  const last = await ends(), changed = heldBy(last);
  if (changed) return changed;
  for (const [index, was] of [at, there].entries()) {
    const now = pointOf(last[index]);
    if (!now) return last[index];
    if (Math.abs(now.x - was.x) > 0.5 || Math.abs(now.y - was.y) > 0.5) return { error: `${index ? op.to : op.target} keeps moving, so nothing was dragged. Try again in a moment.` };
  }
  const stop = stopOf(id, wait);
  if (stop) return stop;
  if (userComposing()) return { error: COMPOSING };
  const release = guardFocus(element);
  const place = (point: Point) => ({ ...point, at: { x: point.x * input, y: point.y * input } });
  try {
    pressAt(id);
    void glide(there);
    return await agent({ call: "drag", guest, from: place(at), to: place(there), confirm: op.confirm === true, answer: op.answer });
  } finally {
    release();
  }
}

/** Gives the page the user's files, once the script has found the field for them and nothing is left to ask. */
async function upload(id: string, op: Answer, wait: Wait): Promise<unknown> {
  const { guest } = agentPage(id);
  const files = op.files as string[];
  const looked = await script(guest, { ...op, files: undefined, count: files.length });
  if (!looked || !("done" in looked)) return looked;
  show(id, op, looked);
  return stopOf(id, wait) ?? agent({ call: "upload", guest, target: op.target, label: looked.label, files });
}

/** A key, once the page's script has looked at where it goes: a password field only at Auto and Full, and a sensitive Enter asks first. */
async function press(id: string, op: Answer, wait: Wait): Promise<unknown> {
  const { guest, element } = agentPage(id);
  const looked = await ready(id, op, wait);
  if (!looked || "error" in looked || "ask" in looked || "paused" in looked) return looked;
  const stop = stopOf(id, wait);
  if (stop) return stop;
  if (userComposing()) return { error: "The user is typing with an input method in Brigadier, so no key was sent, to keep their unfinished text. Try again in a moment." };
  show(id, op, looked);
  const release = guardFocus(element);
  try {
    return await agent({ call: "key", guest, key: op.key, modifiers: op.modifiers, allowPassword: op.allowPassword === true, frame: looked.frame });
  } finally {
    release();
  }
}

/**
 * An agent has the tab now (the shield goes up), or doesn't (it comes down, and the debugger goes). A let-go that
 * turns `stale` (its agent's next turn began) stops there, so it can't undo that turn's hold or refs.
 */
export async function agentDrive(id: string, on: boolean, resumed = false, stale = () => false): Promise<void> {
  if (!on) {
    dropOverlay(id, true);
    tellSeen(id);
    setPageAwake(id, false, "agent");
    const page = maybePage(id);
    if (!page || stale()) return;
    await agent({ call: "release", guest: page.guest });
    if (stale()) return;
    // What the user does meanwhile changes the page: refs from before mean nothing on the agent's return.
    await Promise.all([page.guest, ...windowsOf(id).map(({ guest }) => guest)].map((guest) => script(guest, { kind: "void" }).catch(() => null)));
    return;
  }
  const page = maybePage(id);
  const element = page?.element;
  if (!element || !driverOf(id)) return;
  setPageAwake(id, true, "agent");
  raiseShield(id, element, pageBounds(id), () => {
    // Take over: the tab is the user's until they hand it back, and so is the keyboard.
    dropOverlay(id);
    tellSeen(id);
    userUsed(id);
    element.focus();
  }, ({ x, y, deltaX, deltaY }) => void agent({ call: "wheel", guest: page.guest, x, y, deltaX, deltaY }), () => {
    // Stop: as the tab menu's Take back, the tab is the user's for good.
    const owner = driverOf(id);
    if (owner) takeBackTab(owner.session, id);
  });
  tellSeen(id);
  if (!resumed) {
    // The debugger hears what the page asks for from here on (`brigadier browser request`), its next load too. A page that
    // hangs never answers it, and must not keep its agent from leaving; one the user took over meanwhile stays theirs.
    if (!isPaused(id)) await Promise.race([agent({ call: "attach", guest: page.guest }).catch(() => {}), sleep(ATTACH_MS)]);
    return;
  }
  // Continue: the hold comes back as it was, and refs from before the user's turn mean nothing now.
  await agent({ call: "attach", guest: page.guest });
  await script(page.guest, { kind: "void" });
  await Promise.all(windowsOf(id).map(({ guest }) => script(guest, { kind: "void" }).catch(() => null)));
}

/** Waits for the tab's agent to let go of its debugger, its let-go's ref clearing left to run on: for a picture or Pick. */
export function agentLetGo(id: string): Promise<unknown> {
  const page = maybePage(id);
  return page ? agent({ call: "release", guest: page.guest }) : Promise.resolve();
}

/** A page's address and title as its agent sees them (main's browserShownUrl.ts): no sign-in's secrets in them. */
export function agentShown(id: string, url: string, title = ""): Promise<{ url: string; title: string }> {
  return agent({ call: "shown", guest: maybePage(id)?.guest, url, title, query: isWindow(id) || isPaused(tabOf(id)) }) as Promise<{ url: string; title: string }>;
}

function maybePage(id: string) {
  try {
    return agentPage(id);
  } catch {
    return null;
  }
}

export function agentLoad(id: string, url: string): void {
  if (!/^https?:/i.test(url)) throw new Error(`${url} isn't a web address.`);
  loadPage(id, url);
}

export function agentEvents(id: string, since: number, kinds: readonly string[], types?: readonly string[]): Promise<unknown> {
  return agent({ call: "events", guest: agentPage(id).guest, since, kinds, types });
}

/** A request's headers and body, masked in main. */
export const agentRequest = (id: string, request: number): Promise<unknown> => agent({ call: "request", guest: agentPage(id).guest, id: request });

/** The page as a PDF, as base64. */
export const agentPdf = (id: string): Promise<unknown> => agent({ call: "pdf", guest: agentPage(id).guest });

export function agentRequests(id: string, since: number, until: number, startUntil = 0): Promise<boolean> {
  const page = maybePage(id);
  return page ? agent({ call: "requests", guest: page.guest, since, until, startUntil }).then(Boolean, () => false) : Promise.resolve(false);
}

export function agentQuiet(guest: number, most: number, startUntil = 0): Promise<boolean> {
  return agent({ call: "quiet", guest, most, startUntil }).then(Boolean, () => false);
}

/** A picture of the page, as base64. Temporarily wakes hidden tabs so Chromium paints a fresh frame. */
export async function agentCapture(id: string, options: { full?: boolean; ref?: string; mayScroll?: boolean } = {}): Promise<{ png: string; url: string }> {
  const tabId = tabOf(id);
  const capture = Symbol();
  setPageAwake(tabId, true, capture);
  try {
    const shot = await agent({ call: "capture", guest: agentPage(id).guest, ...options }) as { png: Uint8Array; url: string };
    let text = "";
    for (let at = 0; at < shot.png.length; at += 0x8000) text += String.fromCharCode(...shot.png.subarray(at, at + 0x8000));
    return { png: btoa(text), url: shot.url };
  } finally {
    setPageAwake(tabId, false, capture);
  }
}
