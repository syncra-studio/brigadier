import { useSyncExternalStore } from "react";

import { newId } from "../session/store";
import { closeTab, driveTab, openTab, replaceTab, setTabProfile, type Tab, tabOpenAnywhere, tabsOf } from "../shell/tab-store";
import { changeDev, forgetDev } from "./dev";
import { closeFind, findState, forgetFind } from "./find";
import { type BrowserBounds, closePage as closeInLayer, focusPage, guestOf, mutePage, navigatePage, openPage as openInLayer, pageBounds, placePage, suspendablePages, zoom } from "./layer";
import { agentShields } from "./overlay";
import { asksPasskey } from "./passkeys";
import { devToolsOpen, handBack, isPaused } from "./pause";
import { togglePick } from "./pick";
import { askPage } from "./give";
import { pinTab } from "./profiles";
import { isScreenWatched } from "./screen";
import { forgetSignIn } from "./sign-in";
import { setSitePermissions } from "./site-permissions";

/**
 * The Browser tabs' pages as the app knows them, one per tab: what each shows, heard from its
 * <webview> in the layer (layer.ts). The page itself lives there, under the tab.
 */

type BrowserPage = {
  url: string;
  title: string;
  loading: boolean;
  /** Told to go to `url`, which it hasn't come to yet. */
  asked?: boolean;
  ready?: boolean;
  /** True when the <webview> was unloaded in the background to free RAM while keeping tab state. */
  suspended?: boolean;
  favicon?: string | null;
  /** The last navigation the tab refused, offered to the system browser. */
  blocked: string | null;
  /** A web page that didn't load, till the next load starts: a mockup tab's frames show their own failed state. */
  failed?: string | null;
  /** True if Chromium's renderer process crashed (`render-process-gone`). */
  crashed?: boolean;
  /** The page's first console error since its load started. */
  error?: string | null;
  /** What the page's history allows, once the page has said. */
  canGoBack?: boolean;
  canGoForward?: boolean;
  /** The page zoom (1 is 100%) the page last said; it stays from page to page in the tab. */
  zoom?: number;
  /** It plays a sound, muted or not. */
  audible?: boolean;
  /** The user muted the tab: it stays so from page to page. */
  muted?: boolean;
  /** The page's question for the camera, microphone or location, waiting for an answer. */
  asking?: BrowserAsking | null;
  /** What the system refused or has off, after the person allowed it here; for location, why when it isn't a plain no. */
  osRefused?: { origin: string; refused: OsRefused[]; why?: LocationWhy } | null;
};

export type BrowserAsking = { request: number; origin: string; camera: boolean; microphone: boolean; location?: boolean };
export type OsRefused = "camera" | "microphone" | "location";
export type LocationWhy = "off" | "restricted" | "unanswered" | "unavailable";
type PermissionAnswer = "once" | "visiting" | "never" | "dismiss";

const pages = new Map<string, BrowserPage>();
/** The tabs whose page the layer has made, so it is told where to go, not made again. */
const made = new Set<string>();
/** Whose tabs each is in, for what its page opens or closes (Home's move to the session its first message makes). */
const owners = new Map<string, string>();
/** The partition a page opened on instead of its tab's profile (a sub-profile): kept through a sleep, and its popups'. */
const partitions = new Map<string, string>();
/** Whether the tab is on a temporary sub-profile (main's profiles.ts), which leaves nothing in the user's history; Peek's partition is a real profile. */
export const isTemporary = (id: string): boolean => partitions.get(id)?.startsWith("browser-subprofile-") === true;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useBrowserPage = (id: string): BrowserPage | undefined => useSyncExternalStore(subscribe, () => pages.get(id));
/** Every page's change, for the focus the app tells its agents (shell/focus.ts). */
export const subscribePages = subscribe;
export const browserPage = (id: string): BrowserPage | undefined => pages.get(id);

/** Bumped on every change, so a reader of all the pages draws again. */
let version = 0;
/** Every tab's page, by tab. */
export function useBrowserPages(): ReadonlyMap<string, BrowserPage> {
  useSyncExternalStore(subscribe, () => version);
  return pages;
}

function set(id: string, page: BrowserPage | undefined): void {
  if (page) pages.set(id, page);
  else pages.delete(id);
  version++;
  for (const listener of listeners) listener();
}

function update(id: string, patch: Partial<BrowserPage>): void {
  const page = pages.get(id);
  if (page) set(id, { ...page, ...patch });
}

/**
 * Whether a favicon sent from `url` belongs to the tab's `page`: the same document, also after a
 * hash change, or a same-origin `pushState` once the page has loaded. While a new page loads, the
 * previous one's late favicons are refused; another origin's always are.
 */
function faviconFits(page: Pick<BrowserPage, "url" | "loading"> | undefined, url: string): boolean {
  if (!page) return false;
  if (url === page.url) return true;
  try {
    const sent = new URL(url);
    const shown = new URL(page.url);
    if (sent.origin !== shown.origin) return false;
    sent.hash = shown.hash = "";
    return sent.href === shown.href || !page.loading;
  } catch {
    return false;
  }
}

/** A page's site, `scheme://host[:port]`; null for none. */
export function originOf(url: string): string | null {
  try {
    const { protocol, host } = new URL(url);
    return host ? `${protocol}//${host}` : null;
  } catch {
    return null;
  }
}

/** Opens `url` in the Browser tab `id` of `owner`'s tabs, over `bounds`. Optional `partition` overrides the profile (e.g. an ephemeral sub-profile). */
export async function openPage(owner: string, id: string, url: string, bounds: BrowserBounds, canvas = false, partition?: string): Promise<void> {
  owners.set(id, owner);
  if (partition) partitions.set(id, partition);
  const page = pages.get(id);
  set(id, {
    url,
    title: page?.title ?? "",
    loading: true,
    asked: true,
    blocked: null,
    ready: made.has(id),
    suspended: false,
    ...(page?.favicon === undefined || originOf(url) !== originOf(page.url) ? {} : { favicon: page.favicon }),
    ...(page?.canGoBack === undefined ? {} : { canGoBack: page.canGoBack }),
    ...(page?.canGoForward === undefined ? {} : { canGoForward: page.canGoForward }),
    ...(page?.zoom === undefined ? {} : { zoom: page.zoom }),
    ...(made.has(id) && page?.audible && { audible: true }),
    ...(page?.muted && { muted: true }),
  });
  try {
    if (made.has(id)) {
      navigatePage(id, url, bounds);
      return;
    }
    await openInLayer(id, url, partitions.get(id) ?? (await pinTab(owner, id, { url })), bounds, (event) => {
      if (event.type === "load") {
        const shown = pages.get(id);
        if (!event.loading) syncZoom(id);
        update(id, {
          url: event.url,
          loading: event.loading,
          ...(event.start ? {} : { asked: false }),
          // Only a load starting clears them: a navigation within it or the page keeps the errors it caught.
          ...(event.start ? { failed: null, error: null, crashed: false } : {}),
          // Another site's. A pushState looks like any other load here and nothing sends its icon again;
          // a new page of this site keeps the old icon until its own arrives, as in a browser.
          ...(originOf(event.url) !== originOf(shown?.url ?? "") ? { favicon: null } : {}),
          // Main drops a question from a site the page left.
          ...(shown?.asking && originOf(event.url) !== shown.asking.origin ? { asking: null } : {}),
        });
      } else if (event.type === "history") update(id, { canGoBack: event.canGoBack, canGoForward: event.canGoForward });
      else if (event.type === "title") update(id, { title: event.title });
      else if (event.type === "favicon") {
        if (faviconFits(pages.get(id), event.url)) update(id, { favicon: event.dataUrl });
      } else if (event.type === "escape") {
        if (findState(id).open) closeFind(id);
      } else if (event.type === "popup") {
        // A page's new tab opens beside its own, as the old app's did, signed in as its opener; an agent's opens behind, still its;
        // so does a middle click's or ⌘click's, which loads there, as nothing shows it.
        const at = owners.get(id);
        const from = at ? tabsOf(at).tabs.find((tab) => tab.id === id) : undefined;
        const partition = partitions.get(id);
        if (at) {
          const popup = from?.driver ? `t-${newId()}` : openTab(at, "browser", event.url, undefined, event.behind);
          if (partition) partitions.set(popup, partition);
          if (from?.driver) driveTab(at, popup, event.url, from.driver);
          if (from?.profile) setTabProfile(at, popup, from.profile);
          // Not for an address already open: that tab stands for it.
          const bounds = event.behind && tabsOf(at).tabs.some((tab) => tab.id === popup && !tab.driver) ? pageBounds(id) : null;
          // Then it's a hidden tab like any other, for the idle sweep too, unless the user went to it meanwhile.
          if (bounds) openPage(at, popup, event.url, bounds).then(() => void (tabsOf(at).active !== popup && placePage(popup, null)), () => {});
        }
      } else if (event.type === "closed") {
        const at = owners.get(id);
        if (at) closeTab(at, id);
      } else if (event.type === "permission") {
        const { request, origin, camera, microphone, location } = event;
        update(id, { asking: { request, origin, camera, microphone, ...(location ? { location } : {}) } });
      } else if (event.type === "permissionRefused") update(id, { osRefused: { origin: event.origin, refused: event.refused as OsRefused[], ...(event.why ? { why: event.why as LocationWhy } : {}) } });
      else if (event.type === "blocked") update(id, { blocked: event.url, loading: false });
      else if (event.type === "failed") update(id, { failed: event.url });
      else if (event.type === "crashed") update(id, { loading: false, crashed: true });
      else if (event.type === "action") {
        if (event.action === "inspect") changeDev(id, { devtools: true });
        else if (event.action === "pick") togglePick(id);
        else if (event.action === "ask") {
          if (event.text) void askPage(id, event.text);
        }
        else update(id, { audible: event.action === "sound" });
      }
      else if (event.type === "console" && !pages.get(id)?.error) update(id, { error: event.message });
    }, canvas);
    // Closed while it was coming.
    if (!pages.get(id)) {
      closeInLayer(id);
      return;
    }
    made.add(id);
    if (page?.suspended && page.zoom && page.zoom !== 1) zoom(id, page.zoom);
    if (page?.muted) mutePage(id, true);
    update(id, { ready: true, suspended: false });
    if (focusOnOpen.delete(id)) focusPage(id);
    sweepIdlePages(true);
  } catch (error) {
    update(id, { loading: false, asked: false });
    throw error;
  }
}

/** Mutes the tab's page, or lets it be heard again. */
export function toggleMute(id: string): void {
  const muted = !pages.get(id)?.muted;
  if (made.has(id)) mutePage(id, muted);
  update(id, { muted });
}

/** Another tab at the same page, in front, on the same profile and with its own copy of the page's history. */
export function duplicateTab(owner: string, tab: Tab): void {
  const url = pages.get(tab.id)?.url || tab.target;
  if (!url) return;
  // An address opened as a new tab would only go to the one that has it.
  const copy = openTab(owner, "new");
  if (made.has(tab.id)) void window.brigadierShell.keepHistory(copy, guestOf(tab.id));
  const partition = partitions.get(tab.id);
  if (partition) partitions.set(copy, partition);
  replaceTab(owner, copy, "browser", url);
  if (tab.profile) setTabProfile(owner, copy, tab.profile);
}

/** The tab answers its page's question, which goes; main says what of the answer to remember, if any. */
export function answerPermission(id: string, answer: PermissionAnswer): void {
  const asking = pages.get(id)?.asking;
  if (!asking) return;
  update(id, { asking: null });
  window.brigadierShell.answerPermission(asking.request, answer).then(
    (kept) => kept && setSitePermissions(kept.profile, kept.rows),
    (error: unknown) => console.error("answering the page failed", error),
  );
}

export function closeOsRefused(id: string): void {
  update(id, { osRefused: null });
}

/** Zooms the tab's page to `to` (1 is 100%), keeping what the page says it came to. */
export function zoomPage(id: string, to: number): void {
  update(id, { zoom: zoom(id, to) });
}

/** Reads the zoom the page is at: it belongs to the site, so a load or another tab can change it. */
export function syncZoom(id: string): void {
  if (made.has(id)) update(id, { zoom: zoom(id, null) });
}

/** A load starts now (the page says so too, a moment later). */
export const loadStarts = (id: string) => update(id, { loading: true });

export function dismissBlocked(id: string): void {
  update(id, { blocked: null });
}

/** Whether tab `id` has its page in the layer to act on. */
export const pageReady = (id: string): boolean => made.has(id);

const focusOnOpen = new Set<string>();
/** The page goes and its tab makes it again where it shows, on the tab's profile now; `focus`: the keyboard goes back to it. */
export function reopenPage(id: string, focus: boolean): void {
  if (focus) focusOnOpen.add(id);
  closeBrowserPage(id);
}

/** The tab closed: the page goes. */
export function closeBrowserPage(id: string): void {
  forgetFind(id);
  forgetDev(id);
  forgetSignIn(id);
  owners.delete(id);
  partitions.delete(id);
  if (!pages.get(id)) return;
  made.delete(id);
  set(id, undefined);
  closeInLayer(id);
}

/** A deleted chat's pages go with its tabs, also those not on screen; a paused one's agent is let go. */
export function closeGonePages(tabs: readonly Tab[]): void {
  for (const { id, kind, driver } of tabs) {
    if (kind !== "browser" || tabOpenAnywhere(id)) continue;
    handBack(id, false, driver ?? "");
    closeBrowserPage(id);
  }
}

const MAX_LIVE_TABS = 6;
const HARD_LIVE_CAP = 10;
const KEEP_WARM_TABS = 2;
const MIN_HIDDEN_MS = 15_000;
const IDLE_SUSPEND_MS = 3 * 60_000;

function canSuspend(id: string): boolean {
  const page = pages.get(id);
  if (!page || !made.has(id) || page.asking || asksPasskey(id)) return false;
  // Allow idle agent-owned tabs to suspend once the agent is NOT actively holding them (agentShields).
  if (isPaused(id) || devToolsOpen(id) || agentShields(id) || isScreenWatched(id)) return false;
  return true;
}

/** Unloads an idle background <webview> to reclaim renderer RAM while preserving URL, title, favicon, history, and zoom. */
function suspendPage(id: string): void {
  if (!canSuspend(id)) return;
  forgetFind(id);
  made.delete(id);
  closeInLayer(id, true);
  update(id, { ready: false, loading: false, suspended: true, canGoBack: false, canGoForward: false });
}

function sweepIdlePages(onOpen: boolean): void {
  const now = Date.now();
  const candidates = suspendablePages().filter((p) => canSuspend(p.id));
  if (!candidates.length) return;
  let live = made.size;
  // Evict oldest eligible background tabs when live count exceeds the cap.
  if (onOpen || live > MAX_LIVE_TABS) {
    for (const { id, hiddenAt } of candidates) {
      if (live <= MAX_LIVE_TABS) break;
      if (live <= HARD_LIVE_CAP && now - hiddenAt < MIN_HIDDEN_MS) continue;
      suspendPage(id);
      live--;
    }
    if (onOpen) return;
  }
  // Periodically suspend long-idle background tabs while keeping the most recent tabs warm.
  const keepFrom = Math.max(0, candidates.length - KEEP_WARM_TABS);
  for (let i = 0; i < keepFrom; i++) {
    const { id, hiddenAt } = candidates[i]!;
    if (now - hiddenAt >= IDLE_SUSPEND_MS) suspendPage(id);
  }
}

setInterval(() => sweepIdlePages(false), 60_000);
