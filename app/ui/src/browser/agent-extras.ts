// Extra browser agent capabilities: privileged credential fill-by-reference and idle
// cleanup of agent-opened tabs. Kept separate from agent.ts to stay concise.
import { run } from "../onboarding/api";
import { allTabs, closeTab, type Tab, tabsOf } from "../shell/tab-store";
import { errorOf, failed, type Result } from "./agent-answer";
import { loaded, settled, unseenOf, wait } from "./agent-load";
import { guardFocus, userComposing } from "./focus-guard";
import { agentRun, agentShown } from "./hands";
import { applyDevice, changeDev, clearDevice, customDevice, deviceByName, devOf, type DeviceSize, fitScale, hiddenDeviceBounds } from "./dev";
import { agentPage, type BrowserBounds, focusPage, go, pageBounds } from "./layer";
import { browserPage, closeBrowserPage, loadStarts } from "./pages";
import { askedOf, isPaused } from "./pause";
import { isWindow, tabOf, windowOf, windowsOf } from "./windows";

const cleanupTimers = new Map<string, { driver: string; timer: ReturnType<typeof setTimeout> }>();
/** Bumped when an agent acts again, so a cleanup still reading the setting sets no timer. */
const epochs = new Map<string, number>();
/** A worker's turn ended: its untouched tabs close after this, sooner than the setting's wait. */
const WORKER_GRACE_MINS = 2;

/** Cancels any pending idle auto-cleanup timer for `tabId` (e.g. when the agent acts again). */
export function cancelTabCleanup(tabId: string): void {
  const entry = cleanupTimers.get(tabId);
  if (entry) {
    clearTimeout(entry.timer);
    cleanupTimers.delete(tabId);
  }
}

/** The agent `driver` acts again: none of its tabs closes under it. */
export function cancelAgentTabCleanup(driver: string): void {
  epochs.set(driver, (epochs.get(driver) ?? 0) + 1);
  for (const [tabId, entry] of cleanupTimers) if (entry.driver === driver) cancelTabCleanup(tabId);
}

/** Never one the user is looking at, dragged out, gave, paused or was asked to help on. */
function untouched(owner: string, tab: Tab, driver: string): boolean {
  return tab.kind === "browser" && tab.driver === driver && !tab.given && !isPaused(tab.id) && !askedOf(tab.id) && tabsOf(owner).active !== tab.id;
}

function closeIfUntouched(owner: string, tabId: string, driver: string): void {
  const tab = tabsOf(owner).tabs.find((t) => t.id === tabId);
  if (!tab || !untouched(owner, tab, driver)) return;
  closeTab(owner, tabId);
  closeBrowserPage(tabId);
}

/**
 * Schedules idle auto-cleanup for tabs opened by `driver` according to Settings › Browser ›
 * "Clean up agent-opened tabs"; a worker's (`owner !== driver`) go after a short grace instead.
 */
export function scheduleAgentTabCleanup(owner: string, driver: string, tabIds: readonly string[]): void {
  if (tabIds.length === 0) return;
  const epoch = epochs.get(driver);
  void run(["settings"]).then((reply) => {
    const mins = Number((reply as { settings?: { agent_tab_cleanup_mins?: string } })?.settings?.agent_tab_cleanup_mins ?? "15");
    if (!Number.isFinite(mins) || mins <= 0 || epochs.get(driver) !== epoch) return;
    const delayMs = (owner === driver ? mins : Math.min(mins, WORKER_GRACE_MINS)) * 60_000;
    for (const tabId of tabIds) {
      cancelTabCleanup(tabId);
      const timer = setTimeout(() => {
        cleanupTimers.delete(tabId);
        closeIfUntouched(owner, tabId, driver);
      }, delayMs);
      cleanupTimers.set(tabId, { driver, timer });
    }
  }, () => {});
}

/** Session `driver` was deleted: its untouched tabs close now, in whichever session's group they are. */
export function closeGoneAgentTabs(driver: string): void {
  cancelAgentTabCleanup(driver);
  epochs.delete(driver);
  for (const { owner, tab } of allTabs()) if (tab.driver === driver) closeIfUntouched(owner, tab.id, driver);
}

/** Runs a privileged `fillSecret` op in Electron's main process and returns the settled, scrubbed page. */
export async function runFillSecret(
  tab: string,
  op: Record<string, unknown>,
  readPage: (id: string) => Promise<Result>,
): Promise<Result> {
  if (op.submit === true && userComposing()) {
    return failed("The user is typing with an input method in Brigadier, so nothing was sent. Try again in a moment.");
  }
  const { guest, element } = agentPage(tab);
  const started = Date.now();
  const release = guardFocus(element, () => focusPage(null));
  let answer: unknown;
  try {
    answer = await window.brigadierShell.agent({
      call: "fillSecret",
      guest,
      target: typeof op.target === "string" ? op.target : null,
      field: op.field === "username" || op.field === "both" ? op.field : "password",
      username: typeof op.username === "string" ? op.username : "",
      value: typeof op.value === "string" ? op.value : "",
      expectedSite: typeof op.expectedSite === "string" ? op.expectedSite : "",
      submit: op.submit === true,
    });
  } finally {
    release();
  }
  const error = errorOf(answer);
  if (error) return failed(error);
  const sentAt = Number((answer as { sentAt?: unknown } | null)?.sentAt ?? started);
  const left = await settled(tab, sentAt, op.submit === true);
  const after = await readPage(left);
  if ((answer as { partial?: unknown } | null)?.partial !== "username") return after;
  const note = "Only the username was filled: this page asks for the password on its next step. Go on to it, then fill again.";
  return { ...after, note: [after.note, note].filter(Boolean).join(" ") };
}

export function sameAddress(a: string | undefined, b: string): boolean {
  try {
    return new URL(a ?? "").href === new URL(b).href;
  } catch {
    return false;
  }
}

export function backgroundBounds() {
  const area = (document.querySelector('[data-slot="page-surface"]') ?? document.querySelector('[data-slot="tabbed-main"]'))?.getBoundingClientRect();
  if (area && area.width > 200 && area.height > 200) return { x: area.left, y: area.top, width: area.width, height: area.height };
  return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
}

export const READ_MOST = 15_000;
const WAIT_MOST_MS = 20_000;

/** Agent `driver`'s browser tabs, the windows their pages opened and its offscreen pages: never a sibling worker's. */
export const idsNow = (owner: string, driver: string) =>
  new Set([...tabsOf(owner).tabs.filter((each) => each.kind === "browser" && each.driver === driver).flatMap((each) => [each.id, ...windowsOf(each.id).map(({ id }) => id)]), ...unseenOf(driver)]);

/** The page after an action, naming the tabs and windows it opened: the agent goes on in them by their ids. */
export async function withPopups(result: Result, owner: string, driver: string, before: Set<string>): Promise<Result> {
  const opened = [...idsNow(owner, driver)].filter((id) => !before.has(id));
  if (result.result !== "page" || !opened.length) return result;
  const read = result.page as { text: string };
  const browserTabs = tabsOf(owner).tabs.filter((each) => each.kind === "browser");
  const lines = await Promise.all(opened.map(async (id) => {
    const { url } = await agentShown(id, windowOf(id)?.url ?? browserTabs.find((each) => each.id === id)?.target ?? browserPage(id)?.url ?? "");
    return `(This opened a new ${isWindow(id) ? "window" : "tab"}: ${id} at ${url}. Use it with --tab.)`;
  }));
  return { ...result, page: { ...read, text: `${read.text}\n\n${lines.join("\n")}` } };
}

/** The page after a `wait` for `op.text` to show, or `op.gone` to go; said so when it didn't. */
export async function waited(
  tab: string,
  op: Record<string, unknown>,
  readPage: (id: string) => Promise<Result>,
): Promise<Result> {
  const ms = Math.min(Number(op.ms) || WAIT_MOST_MS, WAIT_MOST_MS);
  const wanted = String(op.text ?? op.gone ?? "");
  if (!wanted) {
    if (op.ms) {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        if (isPaused(tabOf(tab))) return { result: "paused", tab };
        await wait(Math.min(250, until - Date.now()));
      }
    } else await loaded(tab);
    if (isPaused(tabOf(tab))) return { result: "paused", tab };
    return readPage(tab);
  }
  const deadline = Date.now() + ms;
  const needle = wanted.toLowerCase();
  for (;;) {
    if (isPaused(tabOf(tab))) return { result: "paused", tab };
    const answer = await agentRun(tab, { kind: "read", max: READ_MOST });
    const there = String((answer as { text?: unknown } | null)?.text ?? "").toLowerCase().includes(needle);
    if (there === Boolean(op.text)) return readPage(tab);
    if (Date.now() >= deadline) {
      const note = `Waited ${Math.round(ms / 1000)} s: ${JSON.stringify(wanted)} ${op.text ? "didn't show" : "is still there"}.`;
      return { ...(await readPage(tab)), note };
    }
    await wait(250);
  }
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  if (typeof error === "object" && error && "message" in error) return String(error.message);
  return String(error);
}

/** A tab behind the user's lies at `bounds`: the next time it shows, its place on screen takes over. */
function lay(tab: string, bounds: BrowserBounds): void {
  const { element } = agentPage(tab);
  if (element) Object.assign(element.dataset, { left: String(bounds.x), top: String(bounds.y), width: String(bounds.width), height: String(bounds.height) });
}

/** A page whose user agent changed loads again: the one way it learns it. */
async function reloaded(tab: string, changed: boolean): Promise<void> {
  if (!changed) return;
  loadStarts(tab);
  go(tab, "reload");
  await loaded(tab);
}

/** Lays a page behind the user's out as `device`, whole in the window's corner, so its pictures are all of it. */
async function layHidden(tab: string, device: DeviceSize): Promise<number> {
  const { scale, bounds } = hiddenDeviceBounds(device);
  lay(tab, bounds);
  await reloaded(tab, await applyDevice(tab, device, scale));
  return scale;
}

/** A page that slept wakes as its device: behind the user's, laid out here; on screen, its frame does it. */
export async function wakeDevice(tab: string): Promise<void> {
  const { device } = devOf(tab);
  if (device && pageBounds(tab) === null) changeDev(tab, { deviceScale: await layHidden(tab, device) });
}

/**
 * `resize`: the tab's page as a device, or as the tab again, as Device sizes lays it. Emulation goes first, so only this
 * call reloads for a changed user agent; then Device sizes follows, and on screen fits it to the tab.
 */
export async function runResize(tab: string, op: Record<string, unknown>): Promise<Result> {
  const device = op.reset ? null : typeof op.device === "string" ? deviceByName(op.device) : customDevice(Number(op.width), Number(op.height));
  if (device === undefined) return failed(`There is no device ${String(op.device)}.`);
  const shown = pageBounds(tab);
  let scale = 1;
  if (!device) {
    if (!shown) lay(tab, backgroundBounds());
    await reloaded(tab, await clearDevice(tab));
  } else if (!shown) scale = await layHidden(tab, device);
  else {
    scale = devOf(tab).device ? devOf(tab).deviceScale : fitScale(device, shown);
    await reloaded(tab, await applyDevice(tab, device, scale));
  }
  changeDev(tab, { device, deviceScale: scale });
  // The tab's frame lays it out, and the page's media queries and resize listeners run, before it is read.
  await Promise.race([new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))), wait(500)]);
  await wait(150);
  return { result: "resized", tab, device: device && { name: device.name, width: device.width, height: device.height } };
}
