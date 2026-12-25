// A tab's own Back and Forward history, kept while its page is unloaded (the UI's pages.ts frees an idle one) and put
// into the page made for that tab next, if it opens where the kept one was.
import { type NavigationEntry, type WebContents, webContents } from "electron";

import { handleFromApp } from "./appPage";

const kept = new Map<string, { entries: NavigationEntry[]; index: number }>();

export function installGuestHistory(): void {
  handleFromApp("brigadier:keep-history", (_event, tab: string, guest: number | null) => {
    const history = guest === null ? undefined : webContents.fromId(guest)?.navigationHistory;
    if (history) kept.set(tab, { entries: history.getAllEntries(), index: history.getActiveIndex() });
    else kept.delete(tab);
  });
}

/** As a guest is made in `host`: with a history kept for its tab, that loads instead of the address. */
export function restoreHistory(host: WebContents, params: Record<string, string>): void {
  const tab = /(?:^|,)history=([^,]+)/.exec(params.webpreferences ?? "")?.[1];
  const history = tab === undefined ? undefined : kept.get(tab);
  if (!history) return;
  kept.delete(tab!);
  if (history.entries[history.index]?.url !== params.src) return;
  params.src = "";
  // Electron makes the guest before it takes another: this one's is the next.
  host.once("did-attach-webview", (_event, guest) => {
    guest.navigationHistory.restore(history).catch((error: unknown) => console.warn("Could not bring back a tab's history:", error));
  });
}
