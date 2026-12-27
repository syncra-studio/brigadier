// What a page's new windows become. A <webview> can't adopt a window that already has an opener, so there are
// two kinds: window.open with features (a sign-in popup, say) is a real window that keeps window.opener and
// postMessage, and anything else (target=_blank, window.open with no features) is a tab of the opener, with none.
import { type BrowserWindow, type HandlerDetails, ipcMain, type WebContents, webContents } from "electron";

import { fromAppPage } from "./appPage";
import { watchGuest } from "./browserAgent";
import { watchSiteActivity } from "./browserClearData";
import { asksPasskey, installGuestPasskeys } from "./browserPasskeys";
import { watchSignIn } from "./browserSignIn";
import { installFailedLoad } from "./guestFailedLoad";
import { askWaiting, installGuestLinks, takeOsLink } from "./guestLinks";
import { installGuestMenu } from "./guestMenu";

/** Which tab's guest a popup came from, however many popups deep: a tab it opens goes beside that one. */
const tabGuest = new WeakMap<WebContents, WebContents>();

/** The tab's guest a window came from; none for a tab's own. */
export const openerTab = (contents: WebContents): WebContents | undefined => tabGuest.get(contents);

/** The tabs' guests the user sees now with no agent holding them (the UI's pause.ts): only their popups show. */
const seen = new Set<number>();
/** Whether the user sees the page's tab now, with no agent holding it. */
export const userSees = (contents: WebContents): boolean => seen.has((tabGuest.get(contents) ?? contents).id);
/** Each tab's popups, by its guest's id. */
const popups = new Map<number, Set<BrowserWindow>>();
/** Popups opened unseen (a hidden or driven tab's): they show only while their tab is seen. */
const held = new WeakSet<BrowserWindow>();

/** The app's page tells which of its tabs the user sees, so a hidden or driven tab's popup can't cover the app. */
export function installGuestPopups(): void {
  ipcMain.on("brigadier:tab-seen", (event, guest: unknown, shows: unknown) => {
    const tab = typeof guest === "number" ? webContents.fromId(guest) : undefined;
    if (!fromAppPage(event) || !tab || tab.hostWebContents?.id !== event.sender.id || seen.has(tab.id) === (shows === true)) return;
    if (shows === true) seen.add(tab.id);
    else seen.delete(tab.id);
    for (const window of popups.get(tab.id) ?? []) {
      if (!held.has(window)) continue;
      if (shows === true) {
        if (!asksPasskey(window.webContents)) window.show();
      } else window.hide();
    }
    if (shows === true) askWaiting(tab);
  });
}

export const webOrBlank = (url: string) => /^https?:/.test(url) || url === "about:blank" || url === "";

/** The features ask for a window, and the page didn't give up its opener. */
function keepsOpener({ disposition, features }: HandlerDetails): boolean {
  if (disposition !== "new-window" || !features.trim()) return false;
  return !features.split(/[\s,]+/).some((feature) => /^(noopener|noreferrer)(=|$)/i.test(feature));
}

/** `behind`: the tab in front stays in front. */
export function openAsTab(from: WebContents, url: string, behind = false): void {
  const guest = tabGuest.get(from) ?? from;
  if (guest.isDestroyed() || !webOrBlank(url)) {
    console.warn("A page's new tab dropped:", url);
    return;
  }
  guest.hostWebContents?.send("brigadier:guest-popup", { from: guest.id, url, behind });
}

/** Tells the page's tab when a sound starts or stops. */
function watchSound(contents: WebContents): void {
  contents.on("audio-state-changed", ({ audible }) => contents.hostWebContents?.send("brigadier:guest-action", { from: contents.id, action: audible ? "sound" : "silent" }));
}

/** Everything a page gets, in a tab's guest or in a popup. */
export function installGuest(contents: WebContents): void {
  installGuestMenu(contents, openAsTab);
  watchSiteActivity(contents);
  installFailedLoad(contents);
  watchSound(contents);
  watchSignIn(contents, tabGuest.get(contents) ?? contents);
  installGuestPasskeys(contents, tabGuest.get(contents) ?? contents);
  installGuestLinks(contents);
  contents.setWindowOpenHandler((details) => {
    if (takeOsLink(contents, details.url)) return { action: "deny" };
    if (!keepsOpener(details) || !webOrBlank(details.url)) {
      openAsTab(contents, details.url, details.disposition === "background-tab");
      return { action: "deny" };
    }
    // No parent: on macOS that pins it above the whole app, in every space, shown or not.
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        show: userSees(contents),
        fullscreenable: false,
        // The opener's session comes by itself, so the popup is signed in as its tab is.
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false },
      },
    };
  });
  contents.on("did-create-window", (window) => adopt(window, contents));
}

function adopt(window: BrowserWindow, opener: WebContents): void {
  const page = window.webContents;
  const tab = tabGuest.get(opener) ?? opener;
  tabGuest.set(page, tab);
  installGuest(page);
  watchGuest(page);
  tellWindow(window, tab);
  track(window, tab);
  // A popup has no address bar: its title always says whose page this is, which a sign-in needs.
  const title = (text: string) => {
    let site = "";
    try {
      site = new URL(page.getURL()).host;
    } catch { /* not loaded yet */ }
    window.setTitle(site && text && text !== site ? `${site} — ${text}` : site || text);
  };
  page.on("page-title-updated", (event, text) => {
    event.preventDefault();
    title(text);
  });
  page.on("did-navigate", () => title(page.getTitle()));
}

/** Keeps an unseen tab's popup hidden, even from the page's focus(), and closes it with its tab. */
function track(window: BrowserWindow, tab: WebContents): void {
  const id = tab.id;
  if (!window.isVisible()) held.add(window);
  if (held.has(window) && seen.has(id)) window.show();
  const unseen = () => {
    if (held.has(window) && !seen.has(id) && !window.isDestroyed()) window.hide();
  };
  window.on("show", unseen);
  window.on("focus", unseen);
  const mine = popups.get(id) ?? new Set<BrowserWindow>();
  if (!popups.has(id)) {
    popups.set(id, mine);
    tab.once("destroyed", () => {
      popups.delete(id);
      seen.delete(id);
      for (const popup of mine) if (!popup.isDestroyed()) popup.destroy();
    });
  }
  mine.add(window);
  window.once("closed", () => mine.delete(window));
}

/** Tells the page hosting the tab of its window, so the tab's agent can work in it (the UI's windows.ts). */
function tellWindow(window: BrowserWindow, tab: WebContents): void {
  const page = window.webContents;
  const guest = page.id;
  let generation = 0;
  const tell = (closed = false) => {
    if (tab.isDestroyed()) return;
    const seen = closed || page.isDestroyed() ? { url: "", title: "", loading: false, zoom: 1 } : { url: page.getURL(), title: page.getTitle(), loading: page.isLoading(), zoom: page.getZoomFactor() };
    tab.hostWebContents?.send("brigadier:guest-window", { from: tab.id, guest, generation, closed, ...seen });
  };
  page.on("did-start-loading", () => tell());
  page.on("did-stop-loading", () => tell());
  page.on("page-title-updated", () => tell());
  page.on("did-navigate-in-page", () => tell());
  page.on("did-navigate", () => {
    generation += 1;
    tell();
  });
  page.once("destroyed", () => tell(true));
  tell();
}
