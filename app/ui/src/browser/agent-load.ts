// How long the agent's browser calls wait for a page to load and settle, and what a tab or window has loaded.
import { browserPage } from "./pages";
import { isWindow, tabOf, windowOf } from "./windows";

/** How long a page load may take before the agent hears the page as it is then. */
const LOAD_WAIT_MS = 20_000;
/** How long after a click or typing a page gets to start loading, if it will. */
export const SETTLE_MS = 400;

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What's loaded in a tab, or in a window its page opened. */
export const shownPage = (id: string): { url: string; title: string; loading: boolean; ready?: boolean } | undefined => {
  const opened = windowOf(id);
  return opened ? { ...opened, ready: true } : browserPage(id);
};

/** Waits for the tab's page to finish loading, `LOAD_WAIT_MS` at most. */
export async function loaded(tab: string): Promise<void> {
  const deadline = Date.now() + LOAD_WAIT_MS;
  while (Date.now() < deadline) {
    const shown = shownPage(tab);
    if (!shown) throw new Error("The tab closed.");
    if (shown.ready && !shown.loading) return;
    await wait(100);
  }
}

/** After an action: a moment for a load to start, then the load, if one did. A window that closed leaves its tab. */
export async function settled(tab: string): Promise<string> {
  await wait(SETTLE_MS);
  const left = isWindow(tab) && !windowOf(tab) ? tabOf(tab) : tab;
  await loaded(left);
  return left;
}
