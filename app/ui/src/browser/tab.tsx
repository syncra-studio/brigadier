import { type ReactNode, type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { showToast } from "../components/toast";
import { ArrowUpRight } from "../icons";
import { run } from "../onboarding/api";
import { canTabBack, canTabForward, stepTabHistory, useHistory } from "../shell/history";
import { Path, PathBar } from "../shell/path-bar";
import { selectTab, setTabUrl, type Tab, tabOpenAnywhere } from "../shell/tab-store";
import { browserAddress, shownAddress } from "./address";
import { closeFind, findInPage, findState, openFind, useBrowserFind } from "./find";
import { followLayout } from "./follow";
import { showPage } from "./hole";
import { type BrowserKey, browserKey, stepZoom } from "./keys";
import { type BrowserBounds, focusPage, go, placePage, printPage } from "./layer";
import { closeBrowserPage, openPage, originOf, syncZoom, useBrowserPage, zoomPage } from "./pages";
import { agentDrive } from "./hands";
import { agentShields } from "./overlay";
import { handBack, pageShows, useAgentPause, userUsed } from "./pause";
import { OsRefusedNotice, PermissionPrompt } from "./permission";
import { SiteInfo } from "./site-info";
import { useDriverDone, useDriverName } from "./tab-icon";
import { BrowserOptions } from "./options";
import { PeekProfileButton, ProfileButton } from "./profile-button";
import { AgentPill, ChatHandoffButton, FindBar, type NavAction, NavigationCapsule, PageBanners, PausedBanner, StartBrowsing } from "./toolbar-parts";
import { BrowserDevFrame } from "./devtools";
import { BrowserPickBar, BrowserPickButton, BrowserShotButton } from "./pick-bar";
import { PickLayer } from "./pick-layer";
import { BrowserDeviceBar } from "./device-sizes";
import { AddressSuggestions, stepSuggestion, type Suggestion, useAddressSuggestions } from "./suggestions";
import { BrowserAutofillButton } from "./autofill";
import { PasskeyPrompt } from "./passkey-prompt";
import { PrAccessBanner, usePrAccess } from "./pr-access";
import { SavePrompt } from "./save-prompt";

/**
 * A Browser tab: one page, such as the app a worker is running on localhost. The page is a <webview> in the layer
 * under the app (layer.ts), made on the tab's address and hidden whenever the tab is; the app cuts a hole where it
 * shows (hole.ts), so its menus and dialogs draw over the live page.
 */

const MAC = window.brigadier?.platform === "darwin";
/** The longest address Rust keeps for a tab (tabs.rs's URL_MAX); a longer one isn't followed. */
const URL_MAX = 8192;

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
  const address = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const finding = useBrowserFind(id).open;
  const [typed, setTyped] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  /** The suggestion the arrow keys are on; -1: the field itself. */
  const [highlight, setHighlight] = useState(-1);
  /** Whether the suggestions may show: not on the focus a new tab opens with, which would cover its page, but once clicked or typed in. */
  const [suggesting, setSuggesting] = useState(false);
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

  // Kept in the tab's own profile, which Rust can't look up for Peek's page.
  const keep = useEffectEvent((...words: string[]) => {
    if (peek && !tab.profile) return;
    run(["browser", owner, "history", ...words, ...(tab.profile && peek ? ["--profile", tab.profile] : ["--tab", id])]).catch(() => {});
  });
  useEffect(() => {
    if (!made || loading || !/^https?:/i.test(url) || url.length > URL_MAX) return;
    const key = `${url}\0${page?.title ?? ""}`;
    if (key === recorded.current) return;
    recorded.current = key;
    keep("record", url, page?.title ?? "");
  }, [url, page?.title, loading, made]);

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

  const showFind = () => {
    const { query, open } = findState(id);
    openFind(id);
    if (!open && query) void findInPage(id, query, "type");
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

  /** Does what `key` asks of this tab; false when it has nothing to do it on. */
  const onBrowserKey = useEffectEvent((key: BrowserKey): boolean => {
    if (key === "address") {
      setSuggesting(true);
      field.current?.focus();
      field.current?.select();
      return true;
    }
    if (key === "back" || key === "forward") return stepTabHistory(owner, id, key === "back" ? -1 : 1);
    if (!ready) return false;
    const find = findState(id);
    switch (key) {
      case "reload":
      case "force-reload":
        act(key);
        return true;
      case "find":
        showFind();
        return true;
      case "find-next":
      case "find-previous":
        if (!find.open || !find.query) showFind();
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
    }
  });

  const peekKeys = peek?.keys;
  // The tab's keys while it is in front (see `browserKey`): ⌘L the address, ⌘←/⌘→, ⌘R and ⇧⌘R
  // the page, ⌘F/⌘G/⇧⌘G finding, ⌘=/⌘-/⌘0 zoom. A field's own ⌘← and ⌘→ stay its own.
  useEffect(() => {
    if (peekKeys) {
      peekKeys.current = (key) => void onBrowserKey(key);
      return () => void (peekKeys.current = null);
    }
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const key = browserKey(event, MAC);
      if (!key) return;
      const target = event.target instanceof Element ? event.target : null;
      if ((key === "back" || key === "forward") && target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')) return;
      if (onBrowserKey(key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, peekKeys]);

  // The New tab in front has the keyboard in its address field, or takes it on the first character or ⌘V, as the chat composer does.
  const onNewTab = active && !peek && Boolean(onNavigate);
  useEffect(() => {
    if (!onNewTab) return;
    const elsewhere = () => document.activeElement?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-own-keys]") || document.querySelector(OVERLAYS);
    if (!elsewhere()) field.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const paste = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "v";
      const char = event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey;
      if ((char || paste) && !event.defaultPrevented && !event.isComposing && !elsewhere()) field.current?.focus();
    };
    addEventListener("keydown", onKeyDown, true);
    return () => removeEventListener("keydown", onKeyDown, true);
  }, [onNewTab]);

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
    const to = browserAddress(text);
    if (!to) return;
    userUsed(id);
    setTyped(null);
    field.current?.blur();
    // Reading the page comes next, as in any browser.
    if (onNavigate) {
      onNavigate(to);
      keyboardToPage();
      return;
    }
    openAt(to);
    keyboardToPage();
  };
  // At rest a page shows its path: its site, then its title where that says more.
  const site = shownAddress(url, false);
  const resting = Boolean(url) && !focused && typed === null;
  // The New tab's empty field suggests the recent sites.
  const suggestions = useAddressSuggestions(owner, id, focused ? (typed ?? (onNavigate ? "" : null)) : null, Boolean(onNavigate), peek ? (tab.profile ?? null) : undefined);
  const suggestionsOpen = focused && suggesting && (typed !== null || Boolean(onNavigate)) && suggestions.length > 0;
  const pick = (row: Suggestion) => {
    setHighlight(-1);
    if (row.kind === "tab") {
      setTyped(null);
      field.current?.blur();
      if (peek) peek.onTab(row.id);
      else selectTab(owner, row.id);
      return;
    }
    goTo(row.kind === "go" ? row.text : row.url);
  };
  // What Open in external browser opens: what is being typed, else the page.
  const outside = (typed !== null ? browserAddress(typed) : null) ?? (url || null);

  return (
    <div data-pane="browser" data-active={active || undefined} className="flex min-h-0 flex-1 flex-col">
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
              {!peek && <ChatHandoffButton owner={owner} tab={tab} url={made ? url : ""} />}
              {!peek ? (
                <ProfileButton owner={owner} tab={tab} />
              ) : (
                tab.profile && <PeekProfileButton profileId={tab.profile} site={peek.site} onPick={peek.onSwitchProfile} onBeforeSettings={peek.onLeave} />
              )}
              <BrowserShotButton id={id} ready={ready} />
              <BrowserPickButton id={id} ready={ready} />
              <BrowserOptions id={id} ready={ready} url={made ? url : ""} title={page?.title} favicon={page?.favicon} zoom={zoom} onFind={showFind} onPrint={print} onZoom={zoomTo} onBeforeSettings={peek?.onLeave} />
            </>
          }
        >
          <form
            className={cx("flex max-w-browser-address min-w-0 justify-center", !resting && "w-full")}
            onSubmit={(event) => {
              event.preventDefault();
              goTo(typed ?? url);
            }}
          >
            <div
              ref={address}
              data-slot="browser-address"
              title={resting ? url : undefined}
              className={cx("group/address relative flex h-control-md min-w-0 items-center rounded-capsule p-0.5", resting ? "hover:bg-fill" : "w-full bg-control ring-1 ring-glass-stroke ring-inset")}
            >
              {resting && <span className="relative z-10 flex shrink-0"><SiteInfo url={url} /></span>}
              {resting && <span aria-hidden className="flex min-w-0"><Path parts={[{ label: site }, ...(page?.title && page.title !== site && page.title !== url ? [{ label: page.title }] : [])]} /></span>}
              <input
                ref={field}
                // A new tab opens to type an address at once. A tab with an address has its page coming.
                autoFocus={active && !made && !initialUrl}
                value={typed ?? url}
                placeholder="Search or enter a URL"
                aria-label="Address"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestionsOpen}
                aria-controls={suggestionsOpen ? "browser-suggestions" : undefined}
                aria-activedescendant={suggestionsOpen && highlight >= 0 ? `browser-suggestion-${highlight}` : undefined}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                onChange={(event) => {
                  if (signInStop) userUsed(id);
                  setTyped(event.target.value);
                  setHighlight(-1);
                  setSuggesting(true);
                }}
                onFocus={(event) => {
                  setFocused(true);
                  // The whole URL replaces the site first, then is selected.
                  const input = event.target;
                  // select() also focuses: by the next frame Return may have sent the keyboard to the page.
                  requestAnimationFrame(() => {
                    // With no page, what's in it by then was just typed.
                    if (url && document.activeElement === input) input.select();
                  });
                }}
                onMouseDown={() => setSuggesting(true)}
                onBlur={() => {
                  setFocused(false);
                  setSuggesting(false);
                  setTyped(null);
                  setHighlight(-1);
                }}
                onKeyDown={(event) => {
                  if (suggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                    event.preventDefault();
                    setHighlight((at) => stepSuggestion(at, event.key === "ArrowDown" ? 1 : -1, suggestions.length));
                    return;
                  }
                  const row = suggestionsOpen && highlight >= 0 ? suggestions[highlight] : undefined;
                  if (event.key === "Enter" && row) {
                    event.preventDefault();
                    pick(row);
                    return;
                  }
                  if (event.key === "Escape" && suggestionsOpen) {
                    // The first Esc closes the suggestions; the next puts the page's address back.
                    event.stopPropagation();
                    setSuggesting(false);
                    setHighlight(-1);
                    return;
                  }
                  if (event.key === "Escape" && (url || typed !== null)) {
                    event.stopPropagation();
                    setTyped(null);
                    // Back to the page, its path showing again.
                    if (url) (field.current?.blur(), keyboardToPage());
                  }
                }}
                className={cx(
                  "browser-address-field h-full min-w-0 bg-transparent px-2 text-label outline-none placeholder:text-muted-foreground",
                  // At rest it lies unseen over the path, so a click or Tab there opens it.
                  resting ? "absolute inset-0 w-full cursor-default opacity-0" : "flex-1",
                  focused ? "text-start" : "text-center",
                )}
              />
              {made && <span className="relative z-10 flex shrink-0"><BrowserAutofillButton id={id} url={url} active={active} onBeforeSettings={peek?.onLeave} /></span>}
              {outside && (url || typed !== null) && (
                <TooltipIconButton
                  tooltip="Open in external browser"
                  size="icon-md"
                  className={cx("relative z-10 shrink-0 rounded-capsule @max-lg/browser-toolbar:hidden", resting && "opacity-0 group-hover/address:opacity-100 focus-visible:opacity-100")}
                  // Typing goes on after the click.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => window.brigadier?.openLink(outside)}
                >
                  <ArrowUpRight />
                </TooltipIconButton>
              )}
            </div>
            <AddressSuggestions
              anchor={address}
              rows={suggestions}
              open={suggestionsOpen}
              highlight={highlight}
              onPick={pick}
              onHighlight={setHighlight}
              onClose={() => setSuggesting(false)}
            />
            {/* Only over its own tab: a question waits, unanswered, while another tab is in front. */}
            <PermissionPrompt id={id} asking={active ? page?.asking : null} anchor={address} />
            <OsRefusedNotice id={id} refused={active && page?.osRefused?.origin === originOf(url) ? page?.osRefused : null} anchor={address} />
          </form>
        </PathBar>
        {finding && ready && <FindBar id={id} input={findInput} onClose={hideFind} />}
        {!paused && driver !== null && <AgentPill id={id} driver={driver} />}
        {paused && driver !== null && <PausedBanner owner={owner} id={id} driver={driver} />}
        <PageBanners id={id} onReload={() => (ready ? act("reload") : openAt(page?.url || initialUrl || "about:blank"))} />
        <PrAccessBanner id={id} owner={owner} {...(peek && { peek: true, account: peek.account, currentProfile: tab.profile, onSwitchProfile: peek.onSwitchProfile, onBeforeImport: peek.onLeave })} />
        <BrowserPickBar id={id} owner={owner} />
        <BrowserDeviceBar id={id} />
      </div>
      <PickLayer id={id} owner={owner} area={area} active={active} />
      <BrowserDevFrame id={id} active={active}>
        <div ref={area} data-slot="browser-page" className={cx("browser-device flex min-h-0 w-full flex-1", peek && "relative data-width:outline-1000 data-width:outline-popover")}>
          {active && made && <SavePrompt tab={id} anchor={area} />}
          {active && made && <PasskeyPrompt tab={id} anchor={area} />}
          {peek && children}
          {!peek && !made && (children ?? <StartBrowsing />)}
        </div>
      </BrowserDevFrame>
    </div>
  );
}
