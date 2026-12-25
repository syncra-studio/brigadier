// Links in a page that belong to another app (mailto:, zoommtg:, slack:) go to it, as in a normal browser, but only
// once the user says so, every time. A page gets one question per press, so it can't ask again and again; the press
// comes from the browser's own input stream, which a page can't write to. A tab the user doesn't see, or an agent
// holds, asks only once the user sees it, if it's still on that page. What gets past here Electron asks the session's
// permission handler, which says no. And a page can't go to the app's own schemes or a local one, whichever frame
// asks. `will-frame-navigate` doesn't see a load the app starts itself; those take web addresses only (the layer's
// openPage).
import { app, BrowserWindow, dialog, shell, type WebContents } from "electron";

import { userSees } from "./guestPopups";
import { refusedAddress } from "./pagePolicy";

const PRESSES = new Set(["mouseUp", "rawKeyDown", "keyDown", "gestureTap"]);
/** A page's own, or known ways to make the system run something: Chromium launches none of them either. */
const NEVER_LAUNCHED = /^(https?|about|blob|data|filesystem|wss?|vbscript|shell|res|mk|hcp|ie\.http|ms-help|ms-msdt|search|search-ms|nntp|afp|smb|disks?|vnd\.ms\.radio):/i;

/** Pages that asked and have had no press since. */
const asked = new WeakSet<WebContents>();
/** Each unseen tab's latest link, and the page it's of. A tab still opening isn't seen yet either. */
const waiting = new WeakMap<WebContents, { url: string; name: string; page: string }>();

async function askToOpen(contents: WebContents, url: string, name: string): Promise<void> {
  const window = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
  if (window && !userSees(contents)) {
    waiting.set(contents, { url, name, page: contents.getURL() });
    return;
  }
  if (!window || asked.has(contents)) {
    console.warn("A page's link to another app, not asked about:", new URL(url).protocol);
    return;
  }
  asked.add(contents);
  const site = URL.canParse(contents.getURL()) ? new URL(contents.getURL()).host : "";
  const { response } = await dialog.showMessageBox(window, {
    type: "question",
    message: `Open ${name}?`,
    detail: `${site || "This page"} wants to open a link in ${name}.`,
    buttons: [`Open ${name}`, "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) await shell.openExternal(url);
}

/** The user sees the tab now: its waiting link asks. */
export function askWaiting(contents: WebContents): void {
  const link = waiting.get(contents);
  waiting.delete(contents);
  if (link?.page === contents.getURL()) ask(contents, link.url, link.name);
}

const ask = (contents: WebContents, url: string, name: string) =>
  void askToOpen(contents, url, name).catch((error: unknown) => console.warn("Could not open a page's link:", error));

/** Takes an address another app opens, asking the user first; false for any other, or when no app has it. */
export function takeOsLink(contents: WebContents, url: string): boolean {
  if (!URL.canParse(url) || NEVER_LAUNCHED.test(url) || refusedAddress(url)) return false;
  const name = app.getApplicationNameForProtocol(url).replace(/\.app$/, "");
  if (!name) return false;
  ask(contents, url, name);
  return true;
}

function refuse(url: string): boolean {
  if (!refusedAddress(url)) return false;
  console.warn("A page's navigation refused:", url);
  return true;
}

export function installGuestLinks(contents: WebContents): void {
  contents.on("input-event", (_event, input) => {
    if (PRESSES.has(input.type)) asked.delete(contents);
  });
  contents.on("will-frame-navigate", (details) => {
    if (takeOsLink(contents, details.url) || refuse(details.url)) details.preventDefault();
  });
  contents.on("will-redirect", (details) => {
    if (takeOsLink(contents, details.url) || refuse(details.url)) details.preventDefault();
  });
}
