import { type ReactNode, type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { showToast } from "../components/toast";
import { useResting } from "../daemon";
import { run } from "../onboarding/api";
import { canTabBack, canTabForward, stepTabHistory, useHistory } from "../shell/history";
import { PathBar } from "../shell/path-bar";
import { openTab, setTabProfile, setTabUrl, type Tab, tabOpenAnywhere, tabsOf } from "../shell/tab-store";
import { blocked } from "../shell/titlebar";
import { openBrowserSettings } from "../settings/browser-parts";
import { browserAddress } from "./address";
import { AddressField } from "./address-field";
import { changeDev, devOf } from "./dev";
import { closeFind, findInPage, findState, openFind, useBrowserFind } from "./find";
import { followLayout } from "./follow";
import { showPage } from "./hole";
import { DownloadsButton } from "./downloads-popover";
import { type BrowserKey, browserKey, stepZoom } from "./keys";
import { type BrowserBounds, focusPage, go, placePage, printPage } from "./layer";
import { closeBrowserPage, isTemporary, openPage, originOf, syncZoom, useBrowserPage, zoomPage } from "./pages";
import { agentDrive } from "./hands";
import { agentShields } from "./overlay";
import { handBack, pageShows, useAgentPause, userUsed } from "./pause";
import { useDriverDone, useDriverName } from "./tab-icon";
import { useNewTabKeyboard } from "./new-tab-keyboard";
import { BookmarkStar, LibraryPopover, type Shelf, type ShelfProps } from "./library-popover";
import { BrowserOptions } from "./options";
import { PeekProfileButton, ProfileButton } from "./profile-button";
import { known, useSessionProfile } from "./profiles";
import { AgentPill, ToChatButton, FindBar, type NavAction, NavigationCapsule, PageBanners, PausedBanner, StartBrowsing, TabApprovals } from "./toolbar-parts";
import { BrowserDevFrame } from "./devtools";
import { PageChat } from "./page-chat";
import { BrowserPickButton, BrowserShotButton } from "./pick-bar";
import { PickLayer } from "./pick-layer";
import { BrowserDeviceBar } from "./device-sizes";
import { PasskeyPrompt } from "./passkey-prompt";
import { PrAccessBanner, usePrAccess } from "./pr-access";
import { SavePrompt } from "./save-prompt";
import { useSearchEngines } from "./search-engines";

/**
 * A Browser tab: one page, such as the app a worker is running on localhost. The page is a <webview> in the layer
 * under the app (layer.ts), made on the tab's address and hidden whenever the tab is; the app cuts a hole where it
 * shows (hole.ts), so its menus and dialogs draw over the live page.
 */

const MAC = window.brigadier?.platform === "darwin";
/** The longest address Rust keeps for a tab (tabs.rs's URL_MAX); a longer one isn't followed. */
const URL_MAX = 8192;
/** What isn't a dialog over the page: the toolbar's popovers and Peek's own card. */
const OVER_PAGE = "[data-slot=popover-content], [data-above-page]";
/** The same without Peek's card, which has its own keys. */
const BESIDE_PAGE = "[data-slot=popover-content], [data-above-page]:not([aria-modal])";

function boundsOf(element: HTMLElement): BrowserBounds {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function failed(cause: unknown) {
  showToast(cause instanceof Error ? cause.message : String(cause), { tone: "error" });
}

/** What Peek does itself with the page it shows (peek-view.tsx), which no tab holds: its `tab` is only its link and profile. */
export type PeekParts = {
  area: RefObject<HTMLDivElement | null>;
  /** Does a browser key here, for Peek, which hears every key itself. */
  keys: RefObject<((key: BrowserKey) => void) | null>;
  /** Whose profile a pick is kept for. */
  site: string | null;
  account?: string | null;
  onOpen: (url: string) => void;
  onPlace: (bounds: BrowserBounds | null) => void;
  onSwitchProfile: (profile: string) => void;
  onTab: (id: string) => void;
  /** Before Settings opens, which Peek would cover. */
  onLeave: () => void;
};

type BrowserTabProps = { owner: string; tab: Tab; active: boolean; children?: ReactNode; onNavigate?: (url: string) => void; peek?: PeekParts };

/**
 * `children` show until a page is made, and in Peek over its area; `onNavigate` takes the first address instead (the New
 * tab, which becomes a page).
 */
export function BrowserTab({ owner, tab, active, children, onNavigate, peek }: BrowserTabProps) {
  const id = tab.id;
  const page = useBrowserPage(id);
  useHistory();
  const ownArea = useRef<HTMLDivElement>(null);
  const area = peek?.area ?? ownArea;
  const field = useRef<HTMLInputElement>(null);
  const openField = useRef<(() => void) | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const finding = useBrowserFind(id).open;
  /** The address last opened here: shown at once, while the page before it is still the one loaded. */
  const [going, setGoing] = useState<string | null>(null);
  const made = page !== undefined && !page.suspended;
  const initialUrl = tab.target;
  const pause = useAgentPause();
  const paused = id in pause.paused;
  const signInStop = pause.asked[id];
  const driver = useDriverName(tab.driver);
  const driverDone = useDriverDone(tab.driver);
  const doneRef = useRef(driverDone);
  doneRef.current = driverDone;
  // Its turn ended, so the hold goes, as its "end" call does (agent.ts): this keeps the pill from outliving a lost one.
  useEffect(() => {
    if (driverDone && agentShields(id)) agentDrive(id, false, false, () => !doneRef.current).catch(() => {});
  }, [id, driverDone]);

  const openAt = (to: string) => {
    setGoing(to);
    if (peek) peek.onOpen(to);
    else if (area.current) openPage(owner, id, to, boundsOf(area.current)).catch(failed);
  };
  useEffect(() => {
    const targetUrl = page?.url || initialUrl;
    // Peek opens its own, once its profile is known.
    if (!peek && active && !made && targetUrl) openAt(targetUrl);
  }, [owner, id, initialUrl, page?.url, made, active]);

  // The page goes with its tab, not when the session's tabs are no longer on screen; a paused one is handed back as closed.
  const closed = useEffectEvent(() => handBack(id, true, tab.driver ?? ""));
  useEffect(() => () => void (tabOpenAnywhere(id) || (closed(), closeBrowserPage(id))), [id]);

  // Keep the page over this tab's area, and hide it when the tab goes: before paint, so Peek never moves with it still showing.
  const onPlace = peek?.onPlace;
  useLayoutEffect(() => {
    const element = area.current;
    if (!page?.ready || !element || !active) return;
    let placed = "";
    const show = (bounds: BrowserBounds | null) => {
      onPlace?.(bounds);
      placePage(id, bounds);
      showPage(id, bounds);
      pageShows(id, bounds !== null);
    };
    const stop = followLayout(() => [element], () => {
      const rect = boundsOf(element);
      const bounds = !element.closest("[inert]") && rect.width > 0 && rect.height > 0 ? rect : null;
      const key = JSON.stringify(bounds);
      if (key !== placed) show(bounds);
      placed = key;
    });
    return () => {
      stop();
      show(null);
    };
  }, [id, page?.ready, active, onPlace]);

  const url = page?.url || (peek && initialUrl) || "";
  const loading = page?.loading === true;
  const coming = page?.asked ? going : null;
  useEffect(() => void (page?.asked || setGoing(null)), [page?.asked]);
  const zoom = page?.zoom ?? 1;
  const ready = page?.ready === true;

  // The tab follows its page, so it opens there again after a restart, and records visits for address suggestions.
  const followed = useRef(tab.target);
  const recorded = useRef("");
  const prAccess = usePrAccess(id);
  const saveUrl = prAccess?.reason === "sign-in" ? prAccess.prUrl : url;
  useEffect(() => {
    if (peek || !/^https?:/i.test(saveUrl) || saveUrl.length > URL_MAX || saveUrl === followed.current) return;
    followed.current = saveUrl;
    setTabUrl(owner, id, saveUrl);
  }, [owner, id, saveUrl]);
  // Its title once it has settled: some pages blink theirs.
  const title = page?.title?.trim();
  useEffect(() => {
    if (peek || !title || loading || saveUrl !== url || !/^https?:/i.test(url) || url.length > URL_MAX) return;
    const later = setTimeout(() => setTabUrl(owner, id, url, title), 1000);
    return () => clearTimeout(later);
  }, [owner, id, url, saveUrl, title, loading]);

  // Kept in the tab's own profile, which Rust can't look up for Peek's page.
  const keep = useEffectEvent((...words: string[]) => {
    if ((peek && !tab.profile) || isTemporary(id)) return;
    run(["browser", owner, "history", ...words, ...(tab.profile && peek ? ["--profile", tab.profile] : ["--tab", id])]).catch(() => {});
  });
  useEffect(() => {
    if (!made || loading || page?.failed || !/^https?:/i.test(url) || url.length > URL_MAX) return;
    const key = `${url}\0${page?.title ?? ""}`;
    if (key === recorded.current) return;
    recorded.current = key;
    keep("record", url, page?.title ?? "");
  }, [url, page?.title, page?.failed, loading, made]);

  // The site's icon, kept beside its history for the New tab's tiles and the address field's recents.
  const favicon = page?.favicon;
  const iconRecorded = useRef("");
  useEffect(() => {
    if (!favicon || !/^https?:/i.test(url) || url.length > URL_MAX) return;
    const key = `${originOf(url)}\0${favicon}`;
    if (key === iconRecorded.current) return;
    iconRecorded.current = key;
    keep("icon", url, favicon);
  }, [url, favicon]);

  useEffect(() => {
    if (active && ready) syncZoom(id);
  }, [active, ready, id]);

  const act = (action: NavAction | "force-reload") => {
    userUsed(id);
    try {
      go(id, action);
    } catch (error) {
      failed(error);
    }
  };

  /** A click on the toolbar took the keyboard from the page; it goes back, so the page can be used at once. */
  const keyboardToPage = () => focusPage(id);

  const showFind = (step: "reopen" | "next" | "previous" = "reopen") => {
    const { query, open } = findState(id);
    openFind(id);
    if (!open && query) void findInPage(id, query, step);
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  };
  const hideFind = () => {
    closeFind(id);
    // Back to the page, as before the find bar opened.
    if (made) keyboardToPage();
  };
  const zoomTo = (to: number) => {
    try {
      zoomPage(id, to);
    } catch (error) {
      failed(error);
    }
  };
  const print = () => void printPage(id).catch(failed);

  // The toolbar's popover that is open, over the tab's own profile; a temporary sub-profile's page keeps nothing in one.
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const optionsButton = useRef<HTMLSpanElement>(null);
  const sessionProfile = useSessionProfile(owner);
  const shelfProfile = isTemporary(id) ? null : (known(tab.profile) ?? (peek ? null : sessionProfile));
  const engines = useSearchEngines(shelfProfile ?? sessionProfile);
  const canBookmark = made && shelfProfile !== null && /^https?:/i.test(url) && url.length <= URL_MAX;
  // Not open again, nor a page saved again, when the tab or a page to save comes back.
  const shelfGone = !active || (shelf === "bookmark" && !canBookmark);
  useEffect(() => {
    if (shelfGone) setShelf(null);
  }, [shelfGone]);
  const shelfProps = (which: Shelf, profile: string): ShelfProps => ({
    profile,
    open: active && shelf === which,
    // One opening closes the other, whose own closing comes after.
    onOpenChange: (open) => setShelf((now) => (open ? which : now === which ? null : now)),
    // Not from a field the user went on to, nor from a dialog or popover opened next.
    onClosed: () => {
      const on = document.activeElement;
      if (made && !blocked(OVER_PAGE) && (!on || on === document.body || on.closest("[data-slot=popover-content]:not([data-open])"))) keyboardToPage();
    },
  });

  /** Does what `key` asks of this tab; false when it has nothing to do it on. */
  const onBrowserKey = useEffectEvent((key: BrowserKey): boolean => {
    if (key === "address") {
      openField.current?.();
      return true;
    }
    if (key === "back" || key === "forward") return stepTabHistory(owner, id, key === "back" ? -1 : 1);
    if (key === "library" && shelfProfile !== null) {
      setShelf((now) => (now === "library" ? null : "library"));
      return true;
    }
    if (key === "bookmark" && canBookmark) {
      setShelf((now) => (now === "bookmark" ? null : "bookmark"));
      return true;
    }
    // A page still opening keeps the key from the app around it.
    if (!ready) return made;
    const find = findState(id);
    switch (key) {
      case "reload":
      case "force-reload":
        act(key);
        return true;
      case "print":
        print();
        return true;
      case "devtools":
        changeDev(id, { devtools: !devOf(id).devtools });
        return true;
      case "find":
        showFind();
        return true;
      case "find-next":
      case "find-previous":
        if (!find.open || !find.query) showFind(key === "find-next" ? "next" : "previous");
        else void findInPage(id, find.query, key === "find-next" ? "next" : "previous");
        return true;
      case "zoom-in":
        zoomTo(stepZoom(zoom, 1));
        return true;
      case "zoom-out":
        zoomTo(stepZoom(zoom, -1));
        return true;
      case "zoom-reset":
        zoomTo(1);
        return true;
      // A page with nothing to save, or that keeps nothing.
      case "bookmark":
      case "library":
        return true;
    }
  });

  const peekKeys = peek?.keys;
  // The tab's keys while it is in front (see `browserKey`): ⌘L the address, ⌘←/⌘→, ⌘R and ⇧⌘R
  // the page, ⌘P print, ⌥⌘I its DevTools, ⌘F/⌘G/⇧⌘G finding, ⌘=/⌘-/⌘0 zoom. A field's own ⌘← and ⌘→ stay its own.
  const resting = useResting();
  useEffect(() => {
    if (peekKeys) {
      peekKeys.current = (key) => void onBrowserKey(key);
      return () => void (peekKeys.current = null);
    }
    if (!active || resting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const key = browserKey(event, MAC);
      if (!key || key === "bookmark" || key === "library") return;
      const target = event.target instanceof Element ? event.target : null;
      if ((key === "back" || key === "forward") && target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')) return;
      if (onBrowserKey(key)) event.preventDefault();
    };
    // Ahead of the app's own ⌘D, which pins the chat, and of a field's Ctrl+H.
    const onShelfKey = (event: KeyboardEvent) => {
      const key = browserKey(event, MAC);
      if (key !== "bookmark" && key !== "library") return;
      // The address field's own suggestions are no dialog: they close as the keyboard leaves it.
      if ((event.target !== field.current && blocked(BESIDE_PAGE)) || !onBrowserKey(key)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onShelfKey, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onShelfKey, true);
    };
  }, [active, resting, peekKeys]);

  useNewTabKeyboard(active && !resting && !peek && Boolean(onNavigate), field);

  // A page loaded while the find bar is open: its matches are looked for again.
  const wasLoading = useRef(loading);
  useEffect(() => {
    const was = wasLoading.current;
    wasLoading.current = loading;
    if (!was || loading) return;
    const { open, query } = findState(id);
    if (open && query && ready) void findInPage(id, query, "type");
  }, [loading, id, ready]);

  const goTo = (text: string) => {
    const to = browserAddress(text, engines);
    if (!to) return;
    userUsed(id);
    // Reading the page comes next, as in any browser.
    if (onNavigate) {
      onNavigate(to);
      keyboardToPage();
      return;
    }
    openAt(to);
    keyboardToPage();
  };
  const openFromLibrary = (to: string, behind: boolean) => {
    if (!behind) return goTo(to);
    setTabProfile(owner, openTab(owner, "browser", to, undefined, true), shelfProfile!);
  };
  return (
    <div data-pane="browser" data-page={made || undefined} data-active={active || undefined} className="flex min-h-0 flex-1 flex-col">
      {/* In Peek nothing lies behind these but its blurred backdrop, and clicks go through where nothing takes them. */}
      <div className={peek ? "pointer-events-auto flex shrink-0 flex-col bg-popover" : "contents"}>
        {/* No line under it on the New tab page, only over a page [D216]. */}
        <PathBar
          slot="browser-toolbar"
          className={cx("@container/browser-toolbar", !onNavigate && "border-b border-border")}
          start={
            <NavigationCapsule
              disabled={!made}
              canGoBack={canTabBack(id, made && page.canGoBack === true)}
              canGoForward={canTabForward(id, made && page.canGoForward === true)}
              loading={loading}
              onAct={(action) => {
                if (action === "back" || action === "forward") {
                  if (stepTabHistory(owner, id, action === "back" ? -1 : 1) && (action === "forward" || page?.canGoBack)) keyboardToPage();
                } else (act(action), keyboardToPage());
              }}
            />
          }
          end={
            <>
              {canBookmark && <BookmarkStar {...shelfProps("bookmark", shelfProfile)} url={url} title={title ?? ""} active={active} />}
              {shelfProfile !== null && <DownloadsButton {...shelfProps("downloads", shelfProfile)} />}
              {!peek && tab.driver && <ToChatButton owner={owner} />}
              {/* In a narrow pane of a split their room goes to the address. */}
              <span className="contents @max-new-tab/browser-toolbar:hidden">
                {!peek ? (
                  <ProfileButton owner={owner} tab={tab} />
                ) : (
                  tab.profile && <PeekProfileButton profileId={tab.profile} site={peek.site} onPick={peek.onSwitchProfile} onBeforeSettings={peek.onLeave} />
                )}
                <BrowserShotButton id={id} ready={ready} />
              </span>
              <BrowserPickButton id={id} ready={ready} />
              <span ref={optionsButton} className="flex shrink-0">
                <BrowserOptions id={id} ready={ready} url={made ? url : ""} title={page?.title} favicon={page?.favicon} zoom={zoom} onFind={() => showFind()} onPrint={print} onZoom={zoomTo} onBeforeSettings={peek?.onLeave} onShelf={shelfProfile === null ? undefined : setShelf} />
              </span>
              {shelfProfile !== null && (
                <LibraryPopover {...shelfProps("library", shelfProfile)} anchor={optionsButton} onOpenPage={openFromLibrary} onClear={peek && (() => (peek.onLeave(), openBrowserSettings("clear")))} />
              )}
            </>
          }
        >
          <AddressField owner={owner} tab={tab} url={url} coming={coming} active={active} field={field} open={openField} engines={engines} onGo={goTo} onNewTab={Boolean(onNavigate)} peek={peek} />
        </PathBar>
        {!paused && driver !== null && <AgentPill id={id} driver={driver} />}
        {paused && driver !== null && <PausedBanner owner={owner} id={id} driver={driver} />}
        {active && !peek && driver !== null && <TabApprovals owner={owner} id={id} />}
        <PageBanners id={id} onReload={() => (ready ? act("reload") : openAt(page?.url || initialUrl || "about:blank"))} />
        <PrAccessBanner id={id} owner={owner} {...(peek && { peek: true, account: peek.account, currentProfile: tab.profile, onSwitchProfile: peek.onSwitchProfile, onBeforeImport: peek.onLeave })} />
        <BrowserDeviceBar id={id} />
      </div>
      <PickLayer id={id} owner={owner} area={area} active={active} />
      <BrowserDevFrame id={id} active={active}>
        <div ref={area} data-slot="browser-page" className={cx("browser-device flex min-h-0 w-full flex-1", peek && "relative data-width:outline-1000 data-width:outline-popover")}>
          {active && ready && finding && <FindBar id={id} input={findInput} anchor={area} inside={Boolean(peek)} onClose={hideFind} />}
          {active && made && <SavePrompt tab={id} anchor={area} />}
          {active && made && <PasskeyPrompt tab={id} anchor={area} />}
          {peek && children}
          {!peek && !made && (children ?? <StartBrowsing />)}
        </div>
      </BrowserDevFrame>
      {/* After the page area, which it measures as it mounts: its place is on the page by then. */}
      {!peek && <PageChat id={id} owner={owner} area={area} active={active} ready={made && ready} />}
    </div>
  );
}
