import { useEffect, useSyncExternalStore } from "react";

import { setBrowserChats } from "../daemon";

/*
 * Several main windows (app/main/windows.ts), each with its own space and chat: a chat is open in one at a time. This
 * page says which chats it shows (a split's are several) and hears which the others show. Their rows wear a mark, and any way into one (a row, a
 * link, a notice, Back) brings its window forward instead. Imported first, so its hash guard runs before the app's.
 */

const SPACE = "sidebar.space";
const query = new URLSearchParams(location.search);
const isMain = Boolean(window.brigadier) && !query.has("device");
/** A window New Window or Open in New Window made: it opens where it was asked, not on the last route. */
export const newWindow = query.has("space");
// Its space is the one it came from, till the user picks another in it (sessionStorage outlives a reload).
if (newWindow && query.get("space") && sessionStorage.getItem(SPACE) === null) sessionStorage.setItem(SPACE, JSON.stringify(query.get("space")));

/** This window's space as the shell shows it, read when asked: imported here, the space would be read before the seed above. */
const withSpace = (then: (space: string) => void) => void import("../sidebar/active").then(({ activeSpace }) => then(activeSpace()));
/** The chat at `hash`, a schedule's in Scheduled too (tab-kinds.ts's ownerAt, which would load too early here). */
const chatOf = (hash: string) => {
  const chat = /^#(?:thread|scheduled\/chat)\/(.+)$/.exec(hash)?.[1];
  return chat ? decodeURIComponent(chat) : null;
};

let elsewhere = new Set<string>();
/** The chats this window shows: the open one, a schedule's run in Scheduled too, or all of its split's. */
let here: string[] = [];
const heard = new Set<() => void>();

if (isMain) {
  window.brigadier!.onWindows((chats) => {
    elsewhere = new Set(chats);
    for (const listener of heard) listener();
  });
  // A way into a chat another window has: that window comes forward, and this one stays where it was.
  addEventListener("hashchange", (event) => {
    const chat = chatOf(location.hash);
    if (chat === null || here.includes(chat) || !elsewhere.has(chat)) return;
    event.stopImmediatePropagation();
    history.replaceState(history.state, "", event.oldURL);
    window.brigadier!.focusChat(chat);
  });
  // File › New Window (⇧⌘N): on this window's space, its composer ready.
  window.brigadier!.onMenu((command) => command === "new-window" && withSpace((space) => window.brigadier!.openWindow({ space })));
}

/** The chats other windows show, for their rows' mark. */
export const useElsewhere = (): Set<string> =>
  useSyncExternalStore(
    (listener) => (heard.add(listener), () => void heard.delete(listener)),
    () => elsewhere,
  );

/** Whether another window shows `chat`. */
export const shownElsewhere = (chat: string): boolean => elsewhere.has(chat);

/** Brings forward the window that shows `chat`. */
export const focusChat = (chat: string) => window.brigadier?.focusChat(chat);

/** A chat's Open in New Window: a window on this space opens on it; one showing it already comes forward. Shown here, this one goes Home first. */
export function openInNewWindow(chat: string): void {
  if (elsewhere.has(chat)) return focusChat(chat);
  if (here.includes(chat)) {
    window.brigadier?.windowShows([]);
    location.hash = "";
  }
  withSpace((space) => window.brigadier?.openWindow({ space, chat }));
}

/**
 * Tells the app which chats this window shows (`chats`, a space between), for the other windows and the agents' browser calls, and names the
 * window "space · chat" where the system lists it (the Window menu).
 */
export function useWindowShows(chats: string, space: string, title: string): void {
  useEffect(() => {
    if (!isMain) return;
    here = chats ? chats.split(" ") : [];
    window.brigadier!.windowShows(here);
    setBrowserChats(here);
  }, [chats]);
  useEffect(() => void (isMain && (document.title = `${space} · ${title}`)), [space, title]);
}
