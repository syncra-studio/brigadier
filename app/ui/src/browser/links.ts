import { onboarding } from "../onboarding/api";
import { getSettings } from "../settings/api";
import { settingsOpen } from "../settings/shell";
import { closeSheets } from "../shell/close-sheets";
import { currentOwner, HOME, isHome, openTab } from "../shell/tab-store";

/**
 * Where a web link opens: in a Browser tab of the chat it's in, in Peek when it's in none, or in the user's default
 * browser, as Settings › Browser's two rows say (the old linkRouting and links). ⌘-click (Ctrl-click elsewhere) opens it
 * in the other place [D507], Shift-click in Peek from anywhere. Every link of the app comes here: answers, cards, notes
 * and a terminal's links.
 */

const MAC = window.brigadier?.platform === "darwin";

import { localUrl } from "../../../shared/browser";
import { isPrUrl } from "../../../shared/prs";
import { openPeek } from "./peek";

/** The click asked for the other place: ⌘ on a Mac, Ctrl elsewhere. */
export const swapped = (event: { metaKey: boolean; ctrlKey: boolean }): boolean => (MAC ? event.metaKey : event.ctrlKey);

/** What's in front to hold a Browser tab: the open session, or Home, whose tabs are its own [D656].
 *  Onboarding has neither, so its links and sign-in pages open in the default browser. */
function sessionInFront(): string | null {
  if (onboarding()) return null;
  // Settings' sheet would cover the tab.
  if (settingsOpen()) return null;
  const { hash } = window.location;
  if (hash.startsWith("#thread/")) return decodeURIComponent(hash.slice("#thread/".length));
  return HOME;
}

/** Puts a tab on Home with `open`, and Home in front to show it, from wherever the user is. */
export function onHome(open: () => void): void {
  open();
  window.location.hash = "";
}

/** The click being handled has Shift down: its link opens in Peek, whoever draws it. */
const shifted = (): boolean => window.event instanceof MouseEvent && window.event.shiftKey;

/**
 * Opens web link `url` where Settings › Browser says, or in the other place with `swap`. Pull request links always default
 * to Brigadier (a tab of the chat in front, or Peek outside a chat) under either preference, with `swap` overriding to the
 * default browser and Shift opening in Peek from anywhere. `among`: it's one of a list of links, in their order, which
 * Peek steps through; such a link is never a chat's. `inApp`: force the Brigadier default even for a custom PR host.
 */
export function openLink(url: string, { swap = false, session, among, inApp = false }: { swap?: boolean; session?: string; among?: readonly string[]; inApp?: boolean } = {}): void {
  if (!/^https?:\/\//i.test(url)) return;
  const settings = getSettings();
  const chosen = inApp || isPrUrl(url) ? "brigadier" : localUrl(url) ? (settings?.local_links_in ?? "brigadier") : (settings?.web_links_in ?? "brigadier");
  const target = swap ? (chosen === "brigadier" ? "system" : "brigadier") : chosen;
  const owner = session ?? sessionInFront();
  const peeks = shifted() || (target === "brigadier" && (among !== undefined || owner === HOME || settingsOpen()));
  if (peeks && !onboarding() && openPeek(url, among ? HOME : (owner ?? HOME), among)) return;
  if (target !== "brigadier" || !owner) return void window.brigadier?.openLink(url);
  if (!session && owner === HOME) onHome(() => openTab(owner, "browser", url));
  else openTab(owner, "browser", url);
}

let taking = false;
/** Opens the links other apps send while Brigadier is the default browser, once a tab can show: each a tab of the chat in
 *  front, else Home's, over nothing. Never Peek, where the next link would take the page's place. */
export function takeLinks(): void {
  if (taking) return;
  taking = true;
  window.brigadier?.onMenu((command, urls = []) => {
    if (command !== "open-links") return;
    // Onboarding has no tab to show: the browser before Brigadier opens it.
    if (onboarding()) return urls.forEach((url) => window.brigadier?.openLink(url));
    // A page has no browser of its own to show it beside: Home's.
    const owner = isHome(currentOwner()) ? HOME : currentOwner();
    const show = () => urls.forEach((url) => openTab(owner, "browser", url));
    if (owner === HOME) onHome(show);
    else show();
    closeSheets();
  });
  window.brigadier?.takesLinks();
}

/** What is over the app or beside it, not in the chat in front: the sidebar and dialogs. A page's own sheet and a chat's popovers aren't. */
const OUTSIDE = '[data-sidebar="sidebar"], [role=dialog]:not([data-slot="popover-content"], [data-page]), [role=alertdialog]';

/** A click on a web link anywhere in the app goes through `openLink`, unless what drew the link handled it. */
export function installLinks(): void {
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    // A link being edited (a note's) is the editor's: a click puts the caret there.
    if (event.defaultPrevented || event.button !== 0 || !link || link.isContentEditable || !/^https?:\/\//i.test(link.href)) return;
    event.preventDefault();
    const swap = swapped(event);
    if (link.closest(OUTSIDE)) return openLink(link.href, { swap, among: [link.href] });
    openLink(link.href, { swap });
  });
}
