import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { ChevronDown, ChevronUp, Expand, Spinner, Warning, X } from "../icons";
import { errorText } from "../onboarding/api";
import { closeSheets } from "../palette/places";
import { stepHistory } from "../shell/history";
import { HOME, driveTab, selectTab, setTabProfile, userTab } from "../shell/tab-store";
import { keysOf, matches } from "../shortcuts";
import { devOf } from "./dev";
import { closeFind, findState } from "./find";
import { openPageChat } from "./give";
import { type BrowserKey, browserKey } from "./keys";
import { type BrowserBounds, focusPage, guestOf, setPageAwake } from "./layer";
import { onHome } from "./links";
import { browserPage, closeBrowserPage, openPage, useBrowserPage } from "./pages";
import { asksPasskey } from "./passkeys";
import { type Peek, peek, peekHost } from "./peek";
import { movePeek } from "./peek-motion";
import { pickEsc, pickOff } from "./pick";
import { allProfiles, loadProfiles, pickSiteProfile, resolveProfile, useSite } from "./profiles";
import { prAccessOf, usePrAccess } from "./pr-access";
import { BrowserTab } from "./tab";

/*
 * Peek's card: the same view a Browser tab has (tab.tsx), with its page in the tabs' own <webview> layer, on its link's
 * browser profile. It lies over every dialog, so the theme cuts the same hole in those and in its own backdrop (data-peek-*).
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
  if (!now || now.closing || url === undefined) return;
  // Each link opens on its own profile, never the last one's pick.
  peek.set({ ...now, url, at: now.at + by, profile: undefined, project: now.projectOf ? now.projectOf(url) : now.project });
  focusPage(now.id);
}

/** Peek gives way to a tab of `owner`'s, which `show` brings to the front. */
function leaveFor(owner: string, show: () => void): void {
  if (owner === HOME) onHome(show);
  else show();
  closeSheets();
  // Peek lets go of its page before a tab places it.
  drop();
}

/** Peek's page goes on as a browser tab, live: Home's, or the chat's it was opened in. */
function toTab(): void {
  const now = peek.get();
  if (!now) return;
  const { id, owner } = now;
  const profile = profileOf(now);
  // One that hasn't opened goes, so its tab opens it afresh: it may be the link before's, on another profile.
  if (!profile || !browserPage(id)?.ready) closeBrowserPage(id);
  leaveFor(owner, () => {
    // The one way a tab takes a page that is open already: as a driven one, then the user's.
    driveTab(owner, id, targetOf(now), "peek");
    userTab(owner, id);
    if (profile) setTabProfile(owner, id, profile);
    selectTab(owner, id);
  });
}

const LAYERS = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-slot=popover-content]";
/** A menu or popover over Peek has the keys: an open one, or a page's question while the keyboard is in it. `except` leaves some out. */
function covered(root: HTMLElement, target: Node | null, except?: string): boolean {
  return [...document.querySelectorAll(LAYERS)].some(
    (layer) => !(except && layer.closest(except)) && !root.contains(layer) && root.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING && (layer.contains(target) || !layer.matches("[data-above-page]")),
  );
}

/** Peek's own part of the window: its card and bar, and the Pick layer over its page. */
const inPeek = (target: EventTarget | null): target is Element => target instanceof Element && target.closest(`#${ROOT}, #brigadier-agent-layer`) !== null;
const FIELD = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

/** Tab goes round Peek's own controls, never to the app under it. */
function tabRound(root: HTMLElement, back: boolean): void {
  const stops = [...root.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")].filter((each) => each.tabIndex >= 0 && each.checkVisibility());
  const at = stops.indexOf(document.activeElement as HTMLElement);
  stops.at(at < 0 ? (back ? -1 : 0) : (at + (back ? -1 : 1)) % stops.length)?.focus();
}

/** Esc or a click outside closes Peek, but not from under a passkey its page waits for: that takes its ✕ or ⌘W. */
const leave = () => void (asksPasskey(peek.get()?.id ?? "") || close());

/** Esc ends what is on over the page first: finding, then a pick's open card, then picking, then Peek itself. */
function escape(id: string): void {
  if (findState(id).open) {
    closeFind(id);
    focusPage(id);
  } else if (devOf(id).picking) (pickEsc.get(id) ?? pickOff)(id);
  else leave();
}

/** Does a browser key in Peek's view, while that is drawn (tab.tsx). */
const browserKeys: { current: ((key: BrowserKey) => void) | null } = { current: null };

// Every key while Peek is open, ahead of the app's own listeners (this one is added first, as the app loads): the app
// under it hears none. Keys of no use here keep their own meaning (⌘C, the menu's).
window.addEventListener("keydown", (event) => {
  const now = peek.get();
  const root = document.getElementById(ROOT);
  if (!now || !root) return;
  const { target } = event;
  const field = inPeek(target) && target.closest(FIELD) !== null;
  const key = browserKey(event, MAC);
  // ⌘D and ⌘Y close the toolbar's popover they opened, or open theirs in its place.
  const over = key === "bookmark" || key === "library" ? "[data-slot=popover-content]" : undefined;
  // On its way out, only a second Esc is kept from the app. A field's own suggestions don't cover it.
  if (now.closing ? !matches(event, "peek-close") : !field && covered(root, target as Node | null, over)) return;
  const { id } = now;
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
  const tab = plain && event.key === "Tab" && (!inPeek(target) || root.contains(target));
  // A plain key goes on to the field or button it's pressed in, and the card keeps it from the app after that (onKeyDown).
  if (inPeek(target) && plain && !key && !tab && (field || event.key !== "Escape")) return;
  event.stopImmediatePropagation();
  if (matches(event, "peek-close")) void (event.key === "Escape" ? escape(id) : close());
  else if (matches(event, "peek-tab")) toTab();
  else if (matches(event, "ask-page")) (toTab(), openPageChat(now.owner, now.id));
  else if (matches(event, "peek-copy")) root.querySelector<HTMLElement>("[data-peek-copy]")?.click();
  else if (matches(event, "peek-next")) step(1);
  else if (matches(event, "peek-previous")) step(-1);
  else if (matches(event, "switch-profile")) {
    const profile = allProfiles()[Number(event.code.slice(-1)) - 1];
    if (profile) switchPeekProfile(profile.id);
  } else if (matches(event, "back")) stepHistory(-1);
  else if (matches(event, "forward")) stepHistory(1);
  else if (tab) tabRound(root, event.shiftKey);
  // A field's own ⌘← and ⌘→ move its caret.
  else if (key && !(field && (key === "back" || key === "forward"))) browserKeys.current?.(key);
  else return;
  event.preventDefault();
}, true);

// ⌘W, ⌘[ and ⌘] come as the menu's commands from its page. Closed a moment later, so the app's own listeners to the
// same command still find Peek open and leave what's under it alone.
window.brigadier?.onMenu((command) => {
  const now = peek.get();
  if (!now) return;
  if (command === "close-tab") setTimeout(close);
  else if (command === "back" || command === "forward") stepHistory(command === "back" ? -1 : 1);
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
  if (isPeeks(from) && root && !document.fullscreenElement && !covered(root, null)) escape(peek.get()!.id);
});
// A page's new tab opens beside its own, so Peek's becomes one first. Heard before pages.ts opens that tab: this listener
// is added as the app loads, the layer's only after (main.tsx's installTabLayer).
window.brigadierShell?.onGuestPopup(({ from }) => void (isPeeks(from) && toTab()));

/** The page's edges, for the theme to cut the backdrop and the dialogs under Peek at. */
function cutPage(bounds: BrowserBounds | null): void {
  const { dataset: edges } = document.documentElement;
  document.documentElement.toggleAttribute("data-peek-cut", bounds !== null);
  edges.peekLeft = String(bounds?.x ?? 0);
  edges.peekTop = String(bounds?.y ?? 0);
  edges.peekRight = String(bounds ? bounds.x + bounds.width : 0);
  edges.peekBottom = String(bounds ? bounds.y + bounds.height : 0);
}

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
    // Back and Forward took the page there already.
    if (opened.current && now.found?.walked && now.found.url === now.url) opened.current.url = now.url;
    if (profile && !opening && !closing && (opened.current?.url !== now.url || opened.current.profile !== profile)) open();
  }, [now, profile, opening]);
  /** An address typed in Peek opens on the profile it's on, the one already open again too. */
  const goTo = (to: string) => {
    if (closing) return;
    if (opened.current) opened.current.url = "";
    if (!profile) setTries((n) => n + 1);
    peek.set({ ...now, url: to, profile, found: undefined });
  };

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
    const under = [...document.querySelectorAll<HTMLElement>("body > [data-base-ui-portal]:not([data-toasts])")].filter((each) => each !== root.current && !each.inert);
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
    setPageAwake(id, true, "peek");
    return () => setPageAwake(id, false, "peek");
  }, [id, ready, settled]);

  // The page is Peek's while it shows, which its view has just placed (tab.tsx).
  useLayoutEffect(() => {
    const view = document.querySelector<HTMLElement>(`webview[data-tab="${CSS.escape(id)}"]`);
    if (!live || !view) return;
    const guest = guestOf(id);
    view.toggleAttribute("data-peek", true);
    view.addEventListener("close", close);
    (window.brigadierShell as Shell).peekGuest(guest, true);
    // Not out of an address being typed as it comes.
    if (!document.activeElement?.matches(FIELD)) focusPage(id);
    return () => {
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

  return (
    <div
      ref={root}
      id={ROOT}
      data-base-ui-portal=""
      inert={leaving}
      onKeyDown={(event) => {
        // A menu's or popover's own keys come this way too, and are its own.
        if (!inPeek(event.target)) return;
        event.stopPropagation();
        // An Esc its field had no use for leaves the field; the next one closes Peek.
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) card.current?.focus();
      }}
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
          if (!inside && event.detail < 2) leave();
        }}
      />
      <div ref={frame} className="relative h-full w-4/5 max-w-7xl">
        {/* Its border covers the page's square corners. */}
        <div ref={card} role="dialog" aria-modal aria-label="Peek" data-above-page tabIndex={-1} className="relative z-10 flex h-full w-full flex-col overflow-hidden rounded-overlay border-6 border-popover shadow-overlay outline-none">
          <BrowserTab
            owner={owner}
            tab={{ id, kind: "browser", opener: "", target: now.url, profile }}
            active={settled && !leaving}
            peek={{
              area,
              keys: browserKeys,
              site,
              account: now.account,
              onOpen: goTo,
              onPlace: cutPage,
              onSwitchProfile: switchPeekProfile,
              onTab: (tab) => leaveFor(owner, () => selectTab(owner, tab)),
              onLeave: drop,
            }}
          >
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
          </BrowserTab>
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
