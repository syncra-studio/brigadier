import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { ChevronDown, ChevronUp, Expand, Spinner, Warning, X } from "../icons";
import { errorText } from "../onboarding/api";
import { closeSheets } from "../palette/places";
import { HOME, driveTab, selectTab, setTabProfile, tabOpenAnywhere, userTab } from "../shell/tab-store";
import { keysOf, matches } from "../shortcuts";
import { shownAddress, webAddress } from "./address";
import { followLayout } from "./follow";
import { showPage } from "./hole";
import { browserKey, stepZoom } from "./keys";
import { type BrowserBounds, focusPage, go, guestOf, placePage, setPageAwake } from "./layer";
import { onHome } from "./links";
import { browserPage, closeBrowserPage, dismissBlocked, openPage, originOf, syncZoom, useBrowserPage, zoomPage } from "./pages";
import { PasskeyPrompt } from "./passkey-prompt";
import { pageShows } from "./pause";
import { type Peek, peek, peekHost } from "./peek";
import { movePeek } from "./peek-motion";
import { OsRefusedNotice, PermissionPrompt } from "./permission";
import { PeekProfileButton } from "./profile-button";
import { allProfiles, loadProfiles, pickSiteProfile, resolveProfile, useSite } from "./profiles";
import { PrAccessBanner, prAccessOf, usePrAccess } from "./pr-access";
import { SavePrompt } from "./save-prompt";
import { SiteInfo } from "./site-info";
import { Banner, NavigationCapsule } from "./toolbar-parts";

/*
 * Peek's card: a page in the tabs' own <webview> layer, on the user's browser profile, shown through a hole as a tab's is
 * (hole.ts). It lies over every dialog, so the theme cuts the same hole in those and in its own backdrop (data-peek-*).
 */

const MAC = window.brigadier?.platform === "darwin";
/** The longest address Rust keeps for a tab (tabs.rs's URL_MAX). */
const URL_MAX = 8192;
const ROOT = "brigadier-peek";
/** How long closing waits for a fresh picture of the page (ms). */
const SHOT_MS = 60;

type Shell = Window["brigadierShell"] & { peekOpen(on: boolean): void; peekGuest(guest: number, on: boolean): void };

/** The page Peek shows now, or the link it opens while that has none. */
function addressOf(now: Peek): string {
  const url = browserPage(now.id)?.url ?? "";
  return /^https?:/i.test(url) && url.length <= URL_MAX ? url : now.url;
}

/** The address Peek's page is meant for: a pull request's own where the page shows a sign-in instead. */
function targetOf(now: Peek): string {
  const access = prAccessOf(now.id);
  return access?.reason === "sign-in" ? access.prUrl : addressOf(now);
}

/** The profile Peek's page is on: the one picked, else its link's own once Rust says it. */
const profileOf = (now: Peek): string | undefined => now.profile ?? (now.found?.url === now.url ? now.found.profile : undefined);

/** Peek's page opens again in place on `profile`, which its site keeps from now on. */
function switchPeekProfile(profile: string): void {
  const now = peek.get();
  if (!now || now.closing) return;
  const url = targetOf(now);
  void pickSiteProfile(url, profile);
  if (profile === profileOf(now)) return;
  closeBrowserPage(now.id);
  peek.set({ ...now, url, profile });
}

/** Peek goes back to where it opened from, then is gone. */
function close(): void {
  const now = peek.get();
  if (now && !now.closing) peek.set({ ...now, closing: true });
}

/** Peek is gone at once, letting go of its page. */
const drop = () => flushSync(() => peek.set(null));

function step(by: 1 | -1): void {
  const now = peek.get();
  const url = now?.among[now.at + by];
  if (!now || url === undefined) return;
  // Each link opens on its own profile, never the last one's pick.
  peek.set({ ...now, url, at: now.at + by, profile: undefined, project: now.projectOf ? now.projectOf(url) : now.project });
  focusPage(now.id);
}

/** Peek's page goes on as a browser tab, live: Home's, or the chat's it was opened in. */
function toTab(): void {
  const now = peek.get();
  if (!now) return;
  const { id, owner } = now;
  const profile = profileOf(now);
  // One that hasn't opened goes, so its tab opens it afresh: it may be the link before's, on another profile.
  if (!profile || !browserPage(id)?.ready) closeBrowserPage(id);
  const open = () => {
    // The one way a tab takes a page that is open already: as a driven one, then the user's.
    driveTab(owner, id, targetOf(now), "peek");
    userTab(owner, id);
    if (profile) setTabProfile(owner, id, profile);
    selectTab(owner, id);
  };
  if (owner === HOME) onHome(open);
  else open();
  closeSheets();
  // Peek lets go of the page before its tab places it.
  drop();
}

function act(id: string, action: string): void {
  try {
    go(id, action);
    focusPage(id);
  } catch {
    // The page is still coming, or just went.
  }
}

const LAYERS = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-slot=popover-content]";
/** A menu or popover over Peek has the keys: an open one, or a page's question while the keyboard is in it. */
function covered(root: HTMLElement, target: Node | null): boolean {
  return [...document.querySelectorAll(LAYERS)].some(
    (layer) => !root.contains(layer) && root.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING && (layer.contains(target) || !layer.matches("[data-above-page]")),
  );
}

/** Tab goes round Peek's own buttons, never to the app under it. */
function tabRound(root: HTMLElement, back: boolean): void {
  const stops = [...root.querySelectorAll<HTMLElement>("button:not(:disabled)")].filter((each) => !each.closest("[inert]"));
  const at = stops.indexOf(document.activeElement as HTMLElement);
  stops.at(at < 0 ? (back ? -1 : 0) : (at + (back ? -1 : 1)) % stops.length)?.focus();
}

// Every key while Peek is open, ahead of the app's own listeners (this one is added first, as the app loads): the app
// under it hears none. Keys of no use here keep their own meaning (⌘C, the menu's, Enter on a button).
window.addEventListener("keydown", (event) => {
  const now = peek.get();
  const root = document.getElementById(ROOT);
  if (!now || !root) return;
  // On its way out, only a second Esc is kept from the app.
  if (now.closing ? !matches(event, "peek-close") : covered(root, event.target as Node | null)) return;
  event.stopImmediatePropagation();
  const { id } = now;
  const key = browserKey(event, MAC);
  const zoom = browserPage(id)?.ready ? (browserPage(id)?.zoom ?? 1) : null;
  if (matches(event, "peek-close")) close();
  else if (matches(event, "peek-tab")) toTab();
  else if (matches(event, "peek-copy")) root.querySelector<HTMLElement>("[data-peek-copy]")?.click();
  else if (matches(event, "peek-next")) step(1);
  else if (matches(event, "peek-previous")) step(-1);
  else if (matches(event, "switch-profile")) {
    const profile = allProfiles()[Number(event.code.slice(-1)) - 1];
    if (profile) switchPeekProfile(profile.id);
  } else if (matches(event, "back")) act(id, "back");
  else if (matches(event, "forward")) act(id, "forward");
  else if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) tabRound(root, event.shiftKey);
  else if (key === "back" || key === "forward" || key === "reload" || key === "force-reload") act(id, key);
  else if (key === "zoom-in" && zoom) zoomPage(id, stepZoom(zoom, 1));
  else if (key === "zoom-out" && zoom) zoomPage(id, stepZoom(zoom, -1));
  else if (key === "zoom-reset" && zoom) zoomPage(id, 1);
  else return;
  event.preventDefault();
}, true);

// ⌘W, ⌘[ and ⌘] come as the menu's commands from its page. Closed a moment later, so the app's own listeners to the
// same command still find Peek open and leave what's under it alone.
window.brigadier?.onMenu((command) => {
  const now = peek.get();
  if (!now) return;
  if (command === "close-tab") setTimeout(close);
  else if (command === "back" || command === "forward") act(now.id, command);
});

function isPeeks(guest: number): boolean {
  const now = peek.get();
  try {
    return now !== null && guestOf(now.id) === guest;
  } catch {
    return false;
  }
}
window.brigadierShell?.onGuestEscape(({ from }) => {
  const root = document.getElementById(ROOT);
  // Esc on a video in full screen ends that.
  if (isPeeks(from) && root && !document.fullscreenElement && !covered(root, null)) close();
});
// A page's new tab opens beside its own, so Peek's becomes one first. Heard before pages.ts opens that tab: this listener
// is added as the app loads, the layer's only after (main.tsx's installTabLayer).
window.brigadierShell?.onGuestPopup(({ from }) => void (isPeeks(from) && toTab()));

export function PeekHost() {
  const now = peek.use();
  useEffect(() => {
    peekHost.on = Boolean(window.brigadier);
    return () => void (peekHost.on = false);
  }, []);
  return now && createPortal(<PeekCard key={now.id} now={now} />, document.body);
}

function PeekCard({ now }: { now: Peek }) {
  const { id, owner, among, at, origin } = now;
  const closing = now.closing === true;
  const page = useBrowserPage(id);
  const ready = page?.ready === true;
  const root = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  /** Why the page couldn't be made; null while it can. */
  const [broken, setBroken] = useState<string | null>(null);
  const profile = profileOf(now);
  /** What the page was last opened on; `opening` while it comes. */
  const opened = useRef<{ url: string; profile: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [tries, setTries] = useState(0);
  // Read again as the page shows a sign-in, which `targetOf` looks past.
  usePrAccess(id);
  const site = useSite(owner, targetOf(now));
  /** Its way in is over. */
  const [settled, setSettled] = useState(false);
  /** Its way out has begun: the page is hidden, its picture in its place. */
  const [leaving, setLeaving] = useState(false);
  /** The page itself shows only while the card is still. */
  const live = ready && settled && !leaving;
  const shot = useRef<string | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);

  const shoot = async () => {
    const { x, y, width, height } = area.current!.getBoundingClientRect();
    let guest: number;
    try {
      guest = guestOf(id);
    } catch {
      return;
    }
    const jpeg = await window.brigadierShell?.captureRect?.({ x, y, width, height, guest, jpeg: true }).catch(() => null);
    if (jpeg) shot.current = jpeg;
  };

  // No page opens before its profile is known: a partition can't change on a live one.
  useEffect(() => {
    if (now.profile) return;
    let current = true;
    setBroken(null);
    loadProfiles()
      .then(() => resolveProfile(owner, { url: now.url, space: now.space, project: now.project }))
      .then(
        (found) => {
          const shown = peek.get();
          if (current && shown?.id === id) peek.set({ ...shown, found: { url: now.url, profile: found.profile } });
        },
        (error: unknown) => current && setBroken(errorText(error)),
      );
    return () => void (current = false);
  }, [now.url, now.profile, tries]);

  const box = useRef<BrowserBounds | null>(null);
  const open = () => {
    if (!profile) return setTries((n) => n + 1);
    if (opened.current && opened.current.profile !== profile) closeBrowserPage(id);
    opened.current = { url: now.url, profile };
    shot.current = null;
    setBroken(null);
    setOpening(true);
    openPage(owner, id, now.url, box.current!, false, profile)
      .catch((error: unknown) => browserPage(id) && setBroken(errorText(error)))
      .finally(() => {
        // Closed by a switch while it came: it opens again, on the same profile too.
        if (!browserPage(id)) opened.current = null;
        setOpening(false);
      });
  };
  // Stepped or switched while the page is still being made: it goes there once it is. Measured while the card is still.
  useLayoutEffect(() => {
    if (!box.current || settled) {
      const { left: x, top: y, width, height } = area.current!.getBoundingClientRect();
      box.current = { x, y, width, height };
    }
    if (profile && !opening && (opened.current?.url !== now.url || opened.current.profile !== profile)) open();
  }, [now.url, profile, opening]);
  // After the effects below have let the page go: its tab keeps it, if it became one.
  useEffect(() => () => void (tabOpenAnywhere(id) || closeBrowserPage(id)), [id]);

  useLayoutEffect(() => {
    (window.brigadierShell as Shell).peekOpen(true);
    document.documentElement.toggleAttribute("data-peek", true);
    return () => {
      (window.brigadierShell as Shell).peekOpen(false);
      document.documentElement.toggleAttribute("data-peek", false);
    };
  }, []);

  // The dialogs it lies over stay as they are, out of reach, and cut where its page shows; the keyboard stays in it.
  useLayoutEffect(() => {
    if (leaving) return;
    const had = document.activeElement;
    const under = [...document.querySelectorAll<HTMLElement>("body > [data-base-ui-portal]")].filter((each) => each !== root.current && !each.inert);
    card.current!.focus();
    for (const each of under) {
      each.inert = true;
      each.toggleAttribute("data-above-page", true);
      each.toggleAttribute("data-under-peek", true);
    }
    const hold = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest("#root")) queueMicrotask(() => card.current?.focus());
    };
    document.addEventListener("focusin", hold, true);
    return () => {
      document.removeEventListener("focusin", hold, true);
      for (const each of under) {
        each.inert = false;
        each.toggleAttribute("data-above-page", false);
        each.toggleAttribute("data-under-peek", false);
      }
      if (had instanceof HTMLElement && had.isConnected) had.focus();
    };
  }, [leaving]);

  // Ready while the card still opens, the page goes on painting, so it's there as it shows.
  useLayoutEffect(() => {
    if (!ready || settled) return;
    setPageAwake(id, true);
    return () => setPageAwake(id, false);
  }, [id, ready, settled]);

  // The page over its area, as a tab's (tab.tsx), and its edges for the theme to cut.
  useLayoutEffect(() => {
    const element = area.current;
    const view = document.querySelector<HTMLElement>(`webview[data-tab="${CSS.escape(id)}"]`);
    if (!live || !element || !view) return;
    const guest = guestOf(id);
    const edges = document.documentElement.dataset;
    let placed = "";
    const place = (bounds: BrowserBounds | null) => {
      const key = JSON.stringify(bounds);
      if (key === placed) return;
      placed = key;
      document.documentElement.toggleAttribute("data-peek-cut", bounds !== null);
      edges.peekLeft = String(bounds?.x ?? 0);
      edges.peekTop = String(bounds?.y ?? 0);
      edges.peekRight = String(bounds ? bounds.x + bounds.width : 0);
      edges.peekBottom = String(bounds ? bounds.y + bounds.height : 0);
      placePage(id, bounds);
      showPage(id, bounds);
      pageShows(id, bounds !== null);
    };
    const stop = followLayout(() => [element], () => {
      const { left: x, top: y, width, height } = element.getBoundingClientRect();
      place(width > 0 && height > 0 ? { x, y, width, height } : null);
    });
    view.toggleAttribute("data-peek", true);
    view.addEventListener("close", close);
    (window.brigadierShell as Shell).peekGuest(guest, true);
    syncZoom(id);
    focusPage(id);
    return () => {
      stop();
      place(null);
      view.toggleAttribute("data-peek", false);
      view.removeEventListener("close", close);
      (window.brigadierShell as Shell).peekGuest(guest, false);
    };
  }, [id, live]);

  // A big page's picture can take longer than closing waits, so one is kept from its load, and from the pointer leaving it.
  useEffect(() => {
    if (!live) return;
    if (page?.loading) {
      shot.current = null;
      return;
    }
    let alive = true;
    requestAnimationFrame(() => requestAnimationFrame(() => alive && void shoot()));
    return () => void (alive = false);
  }, [live, page?.loading]);

  useLayoutEffect(() => {
    if (!closing) return;
    void (async () => {
      if (live) {
        await Promise.race([shoot(), new Promise((resolve) => setTimeout(resolve, SHOT_MS))]);
        flushSync(() => setPicture(shot.current));
        await image.current?.decode().catch(() => {});
      }
      setLeaving(true);
    })();
  }, [closing]);

  // After the page's effect above, so the page is out of sight as the card starts back.
  useLayoutEffect(() => {
    const parts = { frame: frame.current!, card: card.current!, bar: bar.current!, backdrop: backdrop.current! };
    movePeek(parts, origin, !leaving, () => {
      if (!leaving) setSettled(true);
      else if (peek.get()?.id === id) peek.set(null);
    });
  }, [leaving]);

  const url = page?.url || now.url;
  return (
    <div
      ref={root}
      id={ROOT}
      data-base-ui-portal=""
      inert={closing}
      onPointerEnter={() => void (live && shoot())}
      className="pointer-events-none fixed inset-0 z-popup flex justify-center pt-titlebar pb-8"
    >
      <div
        ref={backdrop}
        aria-hidden
        data-slot="peek-backdrop"
        className="pointer-events-auto absolute inset-0 bg-dialog-backdrop backdrop-motion"
        onClick={(event) => {
          // The card's edge is see-through to clicks, as its page is. A second click of a double click opened Peek, it isn't one outside.
          const { left, right, top, bottom } = card.current!.getBoundingClientRect();
          const inside = event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
          if (!inside && event.detail < 2) close();
        }}
      />
      <div ref={frame} className="relative h-full w-4/5 max-w-7xl">
        {/* Its border covers the page's square corners. */}
        <div ref={card} role="dialog" aria-modal aria-label="Peek" data-above-page tabIndex={-1} className="relative z-10 flex h-full w-full flex-col overflow-hidden rounded-overlay border-6 border-popover shadow-overlay outline-none">
          <div className="pointer-events-auto flex h-panel-header shrink-0 items-center gap-1.5 bg-popover px-2">
            <NavigationCapsule disabled={!ready} canGoBack={page?.canGoBack === true} canGoForward={page?.canGoForward === true} loading={page?.loading === true} onAct={(action) => act(id, action)} />
            <div ref={address} title={url} className="group/address flex h-control-md min-w-0 flex-1 items-center gap-1.5 text-sm">
              <SiteInfo url={url} />
              <span className="shrink-0">{shownAddress(url, false)}</span>
              <span className="min-w-0 truncate text-muted-foreground">{page?.title}</span>
            </div>
            <PermissionPrompt id={id} asking={live ? page?.asking : null} anchor={address} />
            <OsRefusedNotice id={id} refused={live && page?.osRefused?.origin === originOf(url) ? page.osRefused : null} anchor={address} />
            {profile && <PeekProfileButton profileId={profile} site={site} onPick={switchPeekProfile} onBeforeSettings={drop} />}
          </div>
          {page?.crashed && (
            <div className="pointer-events-auto bg-popover">
              <Banner slot="browser-crashed" text="This page stopped responding and had to close.">
                <Button size="sm" onClick={() => act(id, "reload")}>Reload page</Button>
              </Banner>
            </div>
          )}
          {page?.blocked && (
            <div className="pointer-events-auto bg-popover">
              <Banner text={<>This can't open here: <span className="text-muted-foreground">{page.blocked}</span></>} onDismiss={() => dismissBlocked(id)}>
                {webAddress(page.blocked) && <Button size="sm" variant="ghost" onClick={() => window.brigadier?.openLink(page.blocked!)}>Open in external browser</Button>}
              </Banner>
            </div>
          )}
          <PrAccessBanner id={id} owner={owner} account={now.account} peek currentProfile={profile} onSwitchProfile={switchPeekProfile} onBeforeImport={drop} />
          <div ref={area} className="relative min-h-0 flex-1">
            {(!live || picture) && (
              <div className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-2 bg-popover">
                {picture ? (
                  <img ref={image} src={`data:image/jpeg;base64,${picture}`} alt="" className="absolute inset-0 size-full max-w-none" />
                ) : leaving && ready ? null : broken === null ? (
                  <Spinner role="status" aria-label="Opening the page" className="size-icon-lg animate-spin text-muted-foreground" />
                ) : (
                  <>
                    <EmptyState as="div" variant="centered" icon={Warning} title="This page couldn't open" detail={broken} />
                    <Button size="sm" variant="outline" onClick={open}>Try again</Button>
                  </>
                )}
              </div>
            )}
          </div>
          {live && <SavePrompt tab={id} anchor={area} />}
          {live && <PasskeyPrompt tab={id} anchor={area} />}
        </div>
        <div ref={bar} role="toolbar" aria-label="Peek" aria-orientation="vertical" data-slot="peek-bar" className="pointer-events-auto absolute start-full top-0 z-0 ms-2 flex flex-col gap-1 rounded-capsule p-1 glass">
          <TooltipIconButton tooltip="Close" shortcut={keysOf("peek-close")[0]} side="left" size="icon-md" onClick={close}>
            <X />
          </TooltipIconButton>
          <TooltipIconButton tooltip="Open as tab" shortcut={keysOf("peek-tab")[0]} side="left" size="icon-md" onClick={toTab}>
            <Expand />
          </TooltipIconButton>
          <CopyButton text={addressOf(now)} tooltip="Copy link" shortcut={keysOf("peek-copy")[0]} side="left" size="icon-md" data-peek-copy="" />
          {among.length > 1 && (
            <>
              <TooltipIconButton tooltip="Previous page" shortcut={keysOf("peek-previous")[0]} side="left" size="icon-md" disabled={at === 0} onClick={() => step(-1)}>
                <ChevronUp />
              </TooltipIconButton>
              <TooltipIconButton tooltip="Next page" shortcut={keysOf("peek-next")[0]} side="left" size="icon-md" disabled={at === among.length - 1} onClick={() => step(1)}>
                <ChevronDown />
              </TooltipIconButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
