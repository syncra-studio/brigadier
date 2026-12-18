import { onboarding } from "../onboarding/api";
import { liveReviewChat, openPrPage, pastedRef, prInFront } from "../pull-requests/route";
import { setHomeDraft } from "../home/start";
import { getSettings } from "../settings/api";
import { settingsOpen } from "../settings/shell";
import { HOME, openTab } from "../shell/tab-store";
import { leavePlace } from "../sidebar/in-place";

/**
 * Where a web link opens: in a Browser tab of the session in front, or in the user's default browser, as Settings ›
 * Browser's two rows say (the old linkRouting and links). ⌘-click (Ctrl-click elsewhere) opens it in the other place
 * [D507]. Every link of the app comes here: answers, cards, notes and a terminal's links.
 */

const MAC = window.brigadier?.platform === "darwin";

import { isLocalHost } from "./address";

/** Hosts a local development server answers on: loopback addresses, `*.localhost`, and `*.test`. */
function localUrl(url: string): boolean {
  try {
    return isLocalHost(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** The click asked for the other place: ⌘ on a Mac, Ctrl elsewhere. */
export const swapped = (event: { metaKey: boolean; ctrlKey: boolean }): boolean => (MAC ? event.metaKey : event.ctrlKey);

/** What's in front to hold a Browser tab: the open session, or Home, whose tabs (Pull requests…) are its own [D656].
 *  Onboarding has neither, so its links and sign-in pages open in the default browser. */
function sessionInFront(): string | null {
  if (onboarding()) return null;
  // Settings' sheet would cover the tab.
  if (settingsOpen()) return null;
  // A PR open on the Pull Requests page shows its review chat's tabs once there is one [D162]; the page's own tabs are PRs,
  // so with no chat a link goes to Home's tabs, which `openLink` then shows.
  const pr = prInFront();
  if (pr !== null) return (pr && liveReviewChat(pr)) || HOME;
  const { hash } = window.location;
  if (hash.startsWith("#thread/")) return decodeURIComponent(hash.slice("#thread/".length));
  return HOME;
}

/**
 * Opens web link `url` where Settings › Browser says, or in the other place with `swap`. A tab needs that row's
 * Brigadier's browser and a session or Home in front to hold it (`session`: the one it belongs to); anything else goes to the
 * default browser.
 */
export function openLink(url: string, { swap = false, session }: { swap?: boolean; session?: string } = {}): void {
  if (!/^https?:\/\//i.test(url)) return;
  const settings = getSettings();
  const chosen = localUrl(url) ? (settings?.local_links_in ?? "brigadier") : (settings?.web_links_in ?? "brigadier");
  const target = swap ? (chosen === "brigadier" ? "system" : "brigadier") : chosen;
  const owner = session ?? sessionInFront();
  if (target === "brigadier" && owner) {
    const toHome = !session && owner === HOME;
    // A PR's review draft holds Home's tabs while it shows: Home's own take the tab, else it goes as the draft does.
    if (toHome && prInFront() !== null) setHomeDraft({ review: undefined });
    openTab(owner, "browser", url);
    // Home's tab opened from another page (Pull Requests…): Home comes to the front to show it.
    if (toHome) (leavePlace(), (window.location.hash = ""));
  } else window.brigadier?.openLink(url);
}

/** A click on a web link anywhere in the app goes through `openLink`, unless what drew the link handled it. */
export function installLinks(): void {
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    // A link being edited (a note's) is the editor's: a click puts the caret there.
    if (event.defaultPrevented || event.button !== 0 || !link || link.isContentEditable || !/^https?:\/\//i.test(link.href)) return;
    event.preventDefault();
    // A PR's link opens its tab in the session in front; ⌘-click its page [D162].
    const pr = !swapped(event) && pastedRef(link.href);
    // On the Pull Requests page it's one of the page's own tabs.
    if (pr && prInFront() !== null) return void openPrPage(pr);
    const owner = sessionInFront();
    if (pr && owner) return void openTab(owner, "pr", pr);
    openLink(link.href, { swap: swapped(event) });
  });
}
