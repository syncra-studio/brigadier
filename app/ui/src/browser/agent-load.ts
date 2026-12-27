// How long the agent's browser calls wait for a page to load and settle, and what a tab or window has loaded.
import { agentQuiet, agentRequests } from "./hands";
import { agentPage } from "./layer";
import { browserPage } from "./pages";
import { isPaused } from "./pause";
import { isWindow, tabOf, windowOf } from "./windows";

/** How long a page load may take before the agent hears the page as it is then. */
const LOAD_WAIT_MS = 20_000;
/** Time for input to reach the page and its navigation or requests to reach main. */
export const START_MS = 45;
/** Time for common input debounces when no request or navigation has started yet. */
const DELAYED_START_MS = 325;
const REQUEST_MS = 5000;
const QUIET_MS = 1000;

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What's loaded in a tab, or in a window its page opened. */
export const shownPage = (id: string): { url: string; title: string; loading: boolean; ready?: boolean } | undefined => {
  const opened = windowOf(id);
  return opened ? { ...opened, ready: true } : browserPage(id);
};

/** Waits for the tab's page to finish loading, `LOAD_WAIT_MS` at most; the user taking the tab over ends it at once. */
export async function loaded(tab: string, deadline = Date.now() + LOAD_WAIT_MS): Promise<void> {
  const users = isPaused(tabOf(tab));
  while (Date.now() < deadline && (users || !isPaused(tabOf(tab)))) {
    const shown = shownPage(tab);
    if (!shown) throw new Error("The tab closed.");
    if (shown.ready && !shown.loading) return;
    await wait(100);
  }
}

/** After an action, its page once quiet, or as it is when the user takes the tab over: what was asked is done, so it's answered. */
export async function settled(tab: string, since: number, allowDelayed = false): Promise<string> {
  const left = () => isWindow(tab) && !windowOf(tab) ? tabOf(tab) : tab;
  let done = false;
  const following = follow(tab, left, since, allowDelayed).finally(() => { done = true; });
  const taken = async () => {
    while (!done && !isPaused(tabOf(tab))) await wait(100);
    return done ? following : left();
  };
  return Promise.race([following, taken()]);
}

/** Follows an action's loads and requests until its document is quiet. */
async function follow(tab: string, left: () => string, since: number, allowDelayed: boolean): Promise<string> {
  const startUntil = allowDelayed && left() === tab ? Date.now() + DELAYED_START_MS : 0;
  // Start watching the DOM while the action's requests and navigation have time to reach main.
  const first = agentPage(left());
  let quiet = agentQuiet(first.guest, QUIET_MS, startUntil);
  await wait(START_MS);
  const until = Date.now() + REQUEST_MS;
  const deadline = Date.now() + LOAD_WAIT_MS;
  const requests = agentRequests(left(), since, until, startUntil);
  let reuseQuiet = !await (startUntil ? Promise.race([requests, quiet.then(() => false)]) : requests);
  while (Date.now() < deadline) {
    const id = left();
    await loaded(id, deadline);
    if (left() !== id) continue;
    const { guest, generation } = agentPage(id);
    if (!reuseQuiet || guest !== first.guest || generation !== first.generation) {
      quiet = agentQuiet(guest, Math.min(QUIET_MS, deadline - Date.now()));
    }
    reuseQuiet = false;
    if (!await quiet) await wait(START_MS);
    // A fetch can start during the quiet window. Its response can in turn move the page.
    const waited = await agentRequests(left(), since, until);
    if (!waited && left() === id && shownPage(id)?.loading === false && agentPage(id).generation === generation) return id;
  }
  return left();
}
