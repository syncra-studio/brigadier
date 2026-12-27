// What happens in a tab, for `brigadier browser events`: every guest's pages, network and console from Electron's own
// events, so a tab needs no debugger for it. Metadata only, kept in memory, capped per tab: no request or response
// bodies or credentials (browserAgentRequests.ts has those, masked). Only Accept and Content-Type are checked to leave
// streams out of the settle.
import type { Session, WebContents } from "electron";

import { sweepNow, sweepSoon } from "./browserAgentSecrets";
import { shownUrl } from "./browserShownUrl";

type Kind = "navigation" | "network" | "console" | "error";
/** A request as it ended: what finds its headers and body again (browserAgentRequests.ts). */
export type Sent = { method: string; url: string; started: number; type: string; failed: boolean };
type Line = { at: number; kind: Kind; text: string; sent?: Sent };
type Pending = { guest: number; method: string; url: string; started: number; wait: boolean; type: string };
type Tab = { lines: Line[]; next: number; started: number };
const requestWaiters = new Map<number, Set<() => void>>();

/** What one tab keeps, and the most one answer gives. */
const KEPT = 500;
const ANSWER_MOST = 200;
const TEXT_MOST = 1000;

const tabs = new Map<number, Tab>();
/** Requests on their way, by Chromium's id. A page's own load ends with no webContentsId, so the guest is kept here. */
const pending = new Map<number, Pending>();

function tabOf(guest: number): Tab {
  let tab = tabs.get(guest);
  if (!tab) {
    tab = { lines: [], next: 1, started: 0 };
    tabs.set(guest, tab);
  }
  return tab;
}

/** A request's line has its number, which `request` takes. */
function add(guest: number, kind: Kind, text: string, sent?: Sent): void {
  const tab = tabOf(guest);
  const at = tab.next++;
  tab.lines.push({ at, kind, text: `${new Date().toTimeString().slice(0, 8)} ${sent ? `#${at} ` : ""}${text.slice(0, TEXT_MOST)}`, sent });
  if (tab.lines.length > KEPT) tab.lines.shift();
}

/** What a settle follows: documents, scripts and fetches, including ones that finish before the first check. */
const AWAITED = new Set(["mainFrame", "subFrame", "stylesheet", "script", "xhr"]);
const eventStream = (values: string | string[] | undefined) => /\btext\/event-stream\b/i.test(String(values ?? ""));

function started(guest: number): void {
  tabOf(guest).started = Date.now();
  requestWaiters.get(guest)?.forEach((check) => check());
}

const STALE_PENDING_MS = 120_000;
function prunePending(now: number): void {
  if (pending.size < 32) return;
  for (const [id, sent] of pending) if (now - sent.started > STALE_PENDING_MS) pending.delete(id);
}

/** The session's requests, by the guest each came from. Observers only: they can't hold up or change a request. */
export function watchNetwork(session: Session): void {
  const { webRequest } = session;
  webRequest.onSendHeaders(({ id, webContentsId, method, url, resourceType, requestHeaders }) => {
    if (!webContentsId) return;
    const now = Date.now();
    prunePending(now);
    const prior = pending.get(id);
    const wait = AWAITED.has(resourceType) && !eventStream(requestHeaders.Accept ?? requestHeaders.accept);
    pending.set(id, { guest: webContentsId, method, url, started: prior?.started ?? now, wait, type: resourceType });
    if (!prior && wait) started(webContentsId);
  });
  webRequest.onResponseStarted(({ id, responseHeaders }) => {
    const sent = pending.get(id);
    if (sent?.wait && eventStream(responseHeaders?.["content-type"] ?? responseHeaders?.["Content-Type"])) {
      sent.wait = false;
      requestWaiters.get(sent.guest)?.forEach((check) => check());
    }
  });
  webRequest.onCompleted(({ id, webContentsId, method, url, statusCode, resourceType, fromCache }) => {
    const sent = pending.get(id);
    pending.delete(id);
    const guest = webContentsId ?? sent?.guest;
    if (!guest) return;
    requestWaiters.get(guest)?.forEach((check) => check());
    const took = sent ? `, ${Date.now() - sent.started} ms` : "";
    add(guest, "network", `${statusCode} ${method} ${shownUrl(url)} (${resourceType}${fromCache ? ", cached" : ""}${took})`, { method, url, started: sent?.started ?? Date.now(), type: resourceType, failed: statusCode >= 400 });
  });
  webRequest.onErrorOccurred(({ id, webContentsId, method, url, error, resourceType }) => {
    const sent = pending.get(id);
    pending.delete(id);
    const guest = webContentsId ?? sent?.guest;
    if (guest) {
      requestWaiters.get(guest)?.forEach((check) => check());
      add(guest, "network", `failed ${method} ${shownUrl(url)} (${resourceType}): ${error}`, { method, url, started: sent?.started ?? Date.now(), type: resourceType, failed: true });
    }
  });
}

function waitForActivity(guest: number, ready: () => boolean, until: number): Promise<void> {
  return new Promise((resolve) => {
    const waiters = requestWaiters.get(guest) ?? new Set<() => void>();
    const done = () => {
      clearTimeout(timer);
      waiters.delete(check);
      if (!waiters.size) requestWaiters.delete(guest);
      resolve();
    };
    const check = () => { if (ready()) done(); };
    const timer = setTimeout(done, until - Date.now());
    waiters.add(check);
    requestWaiters.set(guest, waiters);
  });
}

/** Gives delayed work time to start, then follows any requests in flight before the caller checks the DOM. */
export async function waitForRequests(guest: number, since: number, until: number, startUntil = 0): Promise<boolean> {
  const heard = () => (tabs.get(guest)?.started ?? 0) >= since;
  const idle = () => {
    for (const sent of pending.values()) {
      if (sent.guest === guest && sent.started >= since && sent.wait) return false;
    }
    return true;
  };
  const delayed = !heard() && Date.now() < startUntil;
  if (delayed) await waitForActivity(guest, heard, startUntil);
  if (Date.now() >= until || idle()) return startUntil > 0 && heard();
  await waitForActivity(guest, idle, until);
  return true;
}

/**
 * The page's next uncaught errors, waited for: they reach no `console-message` here. Heard in the page's own world, as
 * another world's listeners don't get its error events, with nothing left on its window. What it says is data like its
 * console. shortcut: one thrown before its document's dom-ready, or between two looks, isn't heard; hear them from the
 * debugger if it matters.
 */
const UNCAUGHT = `new Promise((told) => {
  const said = [];
  const heard = (event) => {
    if (!(event instanceof ErrorEvent)) return;
    if (!said.length) setTimeout(() => { removeEventListener("error", heard, true); told(said); }, 100);
    said.push({ message: String(event.message), source: String(event.filename), line: Number(event.lineno) });
  };
  addEventListener("error", heard, true);
})`;

/** A tab's pages and console. Secret sweeping runs only while an agent holds the tab (or on demand in sweptAndScrubbed). */
export function watchActivity(guest: WebContents, isActive: (id: number) => boolean): void {
  const id = guest.id;
  // A password field's value is looked for when an agent is active and the page may have logged it or is leaving.
  guest.on("did-start-navigation", (details) => {
    if (details.isMainFrame) started(id);
    if (details.isMainFrame && !details.isSameDocument && isActive(id)) sweepNow(guest);
  });
  guest.on("did-navigate", (_event, url, status) => add(id, "navigation", `page ${shownUrl(url)} (${status})`));
  guest.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (isMainFrame) add(id, "navigation", `address ${shownUrl(url)}`);
  });
  guest.on("did-finish-load", () => add(id, "navigation", `loaded ${shownUrl(guest.getURL())}`));
  guest.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (code !== -3) add(id, "error", `load failed${isMainFrame ? "" : " in a frame"}: ${description} (${code}) ${shownUrl(url)}`);
  });
  // A popup that keeps its opener (a sign-in, say) is a real window of the user's, not a tab: an agent can still target it via --tab.
  guest.on("did-create-window", (window, { url }) => {
    add(id, "navigation", `opened a separate window at ${shownUrl(url)}.`);
    window.once("closed", () => { if (!guest.isDestroyed()) add(id, "navigation", "that separate window closed"); });
  });
  // agent.ts tells a navigate whose page stayed by this line.
  guest.on("will-prevent-unload", () => add(id, "navigation", "the page asked to stay (unsaved changes), so it didn't leave"));
  guest.on("render-process-gone", (_event, { reason }) => {
    add(id, "error", `the page's process ended: ${reason}`);
    for (const [reqId, sent] of pending) if (sent.guest === id) pending.delete(reqId);
    requestWaiters.get(id)?.forEach((check) => check());
  });
  guest.on("dom-ready", async () => {
    // Ends with its document, when nothing answers any more.
    for (;;) {
      const said: unknown = await guest.executeJavaScript(UNCAUGHT).catch(() => null);
      if (!Array.isArray(said)) return;
      if (isActive(id)) sweepSoon(guest);
      // The page's own answer: whatever it holds is only ever made text.
      for (const each of said) add(id, "error", `uncaught: ${String(each?.message)} (${shownUrl(String(each?.source))}:${Number(each?.line)})`);
    }
  });
  guest.on("console-message", ({ level, message, sourceId, lineNumber }) => {
    if (isActive(id)) sweepSoon(guest);
    // A promise nobody caught is said here alone, as an error of the page's like any other.
    const kind = level === "error" && message.startsWith("Uncaught (in promise)") ? "error" : "console";
    add(id, kind, `console ${level}: ${message} (${shownUrl(sourceId)}:${lineNumber})`);
  });
}

export function forgetActivity(guest: number): void {
  tabs.delete(guest);
  for (const [id, sent] of pending) if (sent.guest === guest) pending.delete(id);
  requestWaiters.get(guest)?.forEach((check) => check());
}

/** The files a page is made of: left out unless asked for, or one failed. */
const STATIC = new Set(["stylesheet", "script", "image", "font", "media"]);

type Activity = { lines: string[]; next: number; dropped: number; hidden: number };

/**
 * What happened after line `since`, oldest first, requests of `types` only ("all" for every one); `dropped` counts what
 * no longer fits and `hidden` the static files left out, and both are said to the agent.
 */
export function activityOf(guest: number, since: number, kinds: readonly string[], types: readonly string[] = []): Activity {
  const tab = tabOf(guest);
  const wanted = (kind: string) => kinds.length === 0 || kinds.includes(kind);
  const ofType = (type: string, failed: boolean) => (types.length ? types.includes("all") || types.includes(type) : failed || !STATIC.has(type));
  const all = tab.lines.filter((line) => line.at > since && wanted(line.kind));
  const found = all.filter(({ sent }) => !sent || ofType(sent.type, sent.failed));
  const firstKept = tab.lines[0]?.at ?? tab.next;
  const gone = Math.max(0, firstKept - since - 1);
  const shown = found.slice(-ANSWER_MOST);
  const lines = shown.map((line) => line.text);
  if (wanted("network")) {
    const now = Date.now();
    prunePending(now);
    for (const sent of pending.values()) if (sent.guest === guest && ofType(sent.type, false)) lines.push(`${sent.method} ${shownUrl(sent.url)} (${sent.type}, no answer yet)`);
  }
  return { lines, next: tab.next - 1, dropped: gone + found.length - shown.length, hidden: types.length ? 0 : all.length - found.length };
}

/** The request line `at` tells of, while it is kept. */
export const requestAt = (guest: number, at: number): { text: string; sent: Sent } | undefined => {
  const line = tabs.get(guest)?.lines.find((each) => each.at === at);
  return line?.sent && { text: line.text, sent: line.sent };
};
