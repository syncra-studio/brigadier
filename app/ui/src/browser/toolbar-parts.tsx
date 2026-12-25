import { type MouseEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { Popover, PopoverContent } from "../components/popover";
import { MAC } from "../device/menus";
import { pressOf } from "../shortcuts";
import { ArrowLeft, ArrowRight, ArrowUpRight, Chat, ChevronDown, ChevronUp, Globe, Reload, Search, Sparkle, Spinner, X } from "../icons";
import { daemonRun } from "../session/composer";
import { answeringSource, SessionApprovals, useDecisions } from "../session/decisions";
import { HOME_DRAFT } from "../session/draft";
import { findInPage, findLabel, takeOpened, useBrowserFind } from "./find";
import { selectTab, type Tab } from "../shell/tab-store";
import { webAddress } from "./address";
import { giveTabToChat } from "./give";
import { handBack, pauseNoteOf, setPauseNote, type SignInStop, useAgentPause } from "./pause";
import { dismissBlocked, useBrowserPage } from "./pages";
import { INSET, usePageVisible } from "./save-prompt";
import { dismissSignInRejected, useSignInRejected } from "./sign-in";
import { stopDriving, takeOver, useAgentLit, useAgentPillSlot } from "./overlay";
import { tabOf } from "./windows";

/** The address bar's Copy link, for the page's `url`, and Open in external browser, for `outside`; at rest they show on hover. */
export function AddressLinks({ url, outside, resting }: { url: string; outside: string | null; resting: boolean }) {
  const button = {
    size: "icon-md",
    className: cx("relative z-10 shrink-0 rounded-capsule @max-lg/browser-toolbar:hidden", resting && "opacity-0 group-hover/address:opacity-100 focus-visible:opacity-100"),
    // Typing goes on after the click.
    onMouseDown: (event: MouseEvent) => event.preventDefault(),
  } as const;
  return (
    <>
      {url && <CopyButton {...button} text={url} tooltip="Copy link" />}
      {outside && (
        <TooltipIconButton {...button} tooltip="Open in external browser" onClick={() => window.brigadier?.openLink(outside)}>
          <ArrowUpRight />
        </TooltipIconButton>
      )}
    </>
  );
}

/** Back, Forward and Reload: round, and faint while they can't act (the button's own disabled look). */
const NAV_BUTTON = "rounded-capsule";

export type NavAction = "back" | "forward" | "reload" | "stop";

/** The browser toolbar's Back, Forward and Reload (Stop while the page loads), in one capsule. */
export function NavigationCapsule({ disabled, canGoBack, canGoForward, loading, onAct }: {
  disabled: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  onAct: (action: NavAction) => void;
}) {
  return (
    <div role="group" aria-label="Navigation" data-slot="browser-navigation" className="flex h-control-md shrink-0 items-center rounded-capsule bg-control p-0.5 ring-1 ring-glass-stroke ring-inset">
      <TooltipIconButton tooltip="Back" size="icon-md" className={NAV_BUTTON} disabled={!canGoBack} onClick={() => onAct("back")}>
        <ArrowLeft />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Forward" size="icon-md" className={NAV_BUTTON} disabled={!canGoForward} onClick={() => onAct("forward")}>
        <ArrowRight />
      </TooltipIconButton>
      <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
      {/* While the page loads the spinner stands in for Reload, and stops the load. */}
      <TooltipIconButton
        tooltip={loading ? "Stop loading" : "Reload"}
        size="icon-md"
        className={NAV_BUTTON}
        aria-busy={loading}
        disabled={disabled}
        onClick={() => onAct(loading ? "stop" : "reload")}
      >
        {loading ? <Spinner className="animate-spin" /> : <Reload />}
      </TooltipIconButton>
    </div>
  );
}

/**
 * The page's find bar, over the top end corner of `anchor`, the tab's page, which stays live and doesn't move: the
 * text, which match of how many, the previous and next match, and close. Enter goes to the next match, Shift+Enter
 * the previous, Esc closes. `inside`: drawn in the page's own area, for Peek, whose keys stop at its edge.
 */
export function FindBar({ id, input, anchor, inside, onClose }: { id: string; input: RefObject<HTMLInputElement | null>; anchor: RefObject<HTMLElement | null>; inside: boolean; onClose: () => void }) {
  const visible = usePageVisible(anchor, true);
  const find = useBrowserFind(id);
  const label = findLabel(find);
  const step = (backwards: boolean) => {
    if (find.query) void findInPage(id, find.query, backwards ? "previous" : "next");
  };
  return (
    <Popover open={visible} onOpenChange={() => {}}>
      <PopoverContent
        container={inside ? anchor : undefined}
        anchor={anchor}
        side="bottom"
        align="end"
        sideOffset={({ anchor: box }) => INSET - box.height}
        alignOffset={INSET}
        role="search"
        aria-label="Find in page"
        data-slot="browser-find"
        // Not a menu: the page stays live around it.
        data-above-page
        padded={false}
        initialFocus={() => (takeOpened(id) ? input.current : false)}
        finalFocus={false}
        // From its buttons too, which hold the keyboard after a click.
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        className="pointer-events-auto flex h-find-row w-browser-find min-w-0 items-center gap-2 ps-4 pe-2 shadow-find"
      >
        <Search aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
        <input
          ref={input}
          value={find.query}
          placeholder="Find in page…"
          aria-label="Find in page"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => void findInPage(id, event.target.value, "type")}
          onFocus={(event) => event.target.select()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              step(event.shiftKey);
            }
          }}
          className="h-6 min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-muted-foreground"
        />
        <span data-slot="browser-find-count" aria-live="polite" className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums select-none">
          {label}
        </span>
        <TooltipIconButton tooltip="Previous match" shortcut={MAC ? "⇧↵" : pressOf("Shift+Enter")} size="icon-xs" disabled={!find.found} onClick={() => step(true)}>
          <ChevronUp />
        </TooltipIconButton>
        <TooltipIconButton tooltip="Next match" shortcut={MAC ? "↵" : pressOf("Enter")} size="icon-xs" disabled={!find.found} onClick={() => step(false)}>
          <ChevronDown />
        </TooltipIconButton>
        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
        <TooltipIconButton tooltip="Close find" size="icon-xs" onClick={onClose}>
          <X />
        </TooltipIconButton>
      </PopoverContent>
    </Popover>
  );
}

/** A strip across the top of the tab's page: what happened, and what to do about it (the old shared Banner). */
export function Banner({ text, children, onDismiss, slot }: { text: ReactNode; children?: ReactNode; onDismiss?: () => void; slot?: string }) {
  return (
    <div role="status" data-slot={slot ?? "banner"} className="flex shrink-0 items-center gap-2 border-b border-border bg-fill-subtle px-4 py-2 text-sm">
      {/* Words and buttons wrap as one; the × keeps to the first line's end. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-48 wrap-break-word">{text}</span>
        {children}
      </div>
      {onDismiss && (
        <TooltipIconButton tooltip="Dismiss" size="icon-xs" onClick={onDismiss}>
          <X />
        </TooltipIconButton>
      )}
    </div>
  );
}

/** A Browser tab's area while it has no page. */
export function StartBrowsing() {
  return (
    <div className="m-auto p-6 text-center text-sm text-muted-foreground">
      <Globe aria-hidden className="mx-auto mb-3 size-6" />
      <p className="font-medium text-foreground">Start browsing</p>
      <p className="mt-1">Enter a URL to open a page</p>
    </div>
  );
}

/** What went wrong on tab `id`'s page: it crashed, Google refused its sign-in, or a link of it can't open here. */
export function PageBanners({ id, onReload }: { id: string; onReload: () => void }) {
  const page = useBrowserPage(id);
  const signInRejected = useSignInRejected(id);
  const outside = (url: string) => (
    <Button size="sm" variant="ghost" onClick={() => window.brigadier?.openLink(url)}>
      Open in browser
    </Button>
  );
  return (
    <>
      {page?.crashed && (
        <Banner slot="browser-crashed" text="This page stopped responding and had to close.">
          <Button size="sm" onClick={onReload}>
            Reload page
          </Button>
        </Banner>
      )}
      {signInRejected && (
        <Banner
          slot="browser-signin-rejected"
          text={<><span className="font-medium">Google refused this sign-in.</span> It doesn't allow this browser. Your account is fine: use your usual browser for this site.</>}
          onDismiss={() => dismissSignInRejected(id)}
        >
          {outside("https://accounts.google.com/")}
        </Banner>
      )}
      {page?.blocked && (
        <Banner text={<>This can't open here: <span className="text-muted-foreground">{page.blocked}</span></>} onDismiss={() => dismissBlocked(id)}>
          {webAddress(page.blocked) && outside(page.blocked)}
        </Banner>
      )}
    </>
  );
}

/**
 * The floating glass pill at the page's bottom while an agent holds tab `id`: who works here, Take over, and Stop.
 * Its words never change, so it sits still; the agent's cursor names each action. The user's click on the shielded
 * page focuses and gently nudges Take over [D779 D902].
 * Drawn in the app's agent layer (overlay.ts) over any site (theme.css's .brigadier-agent-pill).
 */
export function AgentPill({ id, driver }: { id: string; driver: string }) {
  const slot = useAgentPillSlot(id);
  const lit = useAgentLit(id);
  const take = useRef<HTMLButtonElement>(null);
  const [nudged, setNudged] = useState(false);
  useEffect(() => {
    if (!lit) return;
    take.current?.focus({ focusVisible: true } as FocusOptions);
    setNudged(true);
    const timer = setTimeout(() => setNudged(false), 240);
    return () => clearTimeout(timer);
  }, [lit]);
  if (!slot) return null;
  return createPortal(
    <div role="status" data-slot="browser-agent-pill" data-nudged={nudged || undefined}>
      <span aria-hidden data-agent-dot />
      <span className="min-w-0 truncate">{driver} is working here</span>
      <button ref={take} type="button" onClick={() => takeOver(id)}>
        Take over
      </button>
      {/* data-stop: the pill's quiet button look (theme.css), which Take over alone doesn't have. */}
      <button type="button" data-stop onClick={() => stopDriving(id)}>
        <span aria-hidden data-square />
        Stop
      </button>
    </div>,
    slot,
  );
}

/** The approvals of steps on tab `id`, over the page the user watches: the chat's own cards, so its words, choices and answer. */
export function TabApprovals({ owner, id }: { owner: string; id: string }) {
  const waiting = useDecisions(owner, answeringSource);
  const approvals = waiting.approvals.filter((each) => each.tab && tabOf(each.tab) === id);
  if (approvals.length === 0) return null;
  return (
    <div data-slot="browser-approvals" className="shrink-0 border-b border-border p-2">
      <SessionApprovals id={owner} run={daemonRun} waiting={{ ...waiting, approvals }} onEsc={() => false} />
    </div>
  );
}

/** One click between a tab's page and its session: Give to Brigadier on the user's own web page, Chat on an agent's. */
export function ChatHandoffButton({ owner, tab, url }: { owner: string; tab: Tab; url: string }) {
  if (owner === HOME_DRAFT) return null;
  if (tab.driver)
    return (
      <Button size="sm" variant="ghost" className="shrink-0" onClick={() => selectTab(owner, "chat")}>
        <Chat />
        Chat
      </Button>
    );
  if (!/^https?:/i.test(url)) return null;
  return (
    <TooltipIconButton tooltip="Give to Brigadier" size="icon-md" className="shrink-0 rounded-capsule" onClick={() => giveTabToChat(owner, tab.id)}>
      <Sparkle />
    </TooltipIconButton>
  );
}

/** Why a tab's agent stopped for the user at a page only they can go through. */
function SignInStopWords({ stop, driver }: { stop: SignInStop; driver: string }) {
  const who = <span className="font-medium">{driver}</span>;
  if (stop.kind === "ask") return <>{who} asks you: {stop.what}</>;
  if (stop.kind === "rejected") return <>Google refused this sign-in, so {who} stopped. Hand the page back when you're done here.</>;
  if (stop.kind === "captcha") return <>This page shows a captcha, so {who} stopped. Solve it, then hand it back.</>;
  if (stop.window) return <>A sign-in window opened, so {who} stopped. Finish in that window, then hand it back.</>;
  return <>This page asks you to sign in, so {who} stopped. Agents don't sign in: do it here, then hand it back.</>;
}

/** The bar over a tab whose agent waits for the user: why, an optional note it hears as they hand it back, and Back to chat. */
export function PausedBanner({ owner, id, driver }: { owner: string; id: string; driver: string }) {
  const pause = useAgentPause();
  const devtoolsOpen = id in pause.devtools;
  const stop = pause.asked[id];
  const [note, setNote] = useState(() => pauseNoteOf(id));
  useEffect(() => setNote(pauseNoteOf(id)), [id]);
  const updateNote = (next: string) => {
    setNote(next);
    setPauseNote(id, next);
  };
  const back = () => handBack(id, true, undefined, note);
  return (
    <Banner
      slot="browser-paused"
      text={devtoolsOpen
        ? <>DevTools is open on this page, so <span className="font-medium">{driver}</span> is waiting. Close it to hand the page back.</>
        : stop
          ? <SignInStopWords stop={stop} driver={driver} />
          : <>You're using this page, so <span className="font-medium">{driver}</span> is waiting.</>}
    >
      {!devtoolsOpen && (
        <div className="w-56 shrink-0">
          <Input
            value={note}
            placeholder={`Add a note for ${driver}…`}
            aria-label={`Note for ${driver}`}
            className="h-control-sm text-xs"
            onChange={(event) => updateNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              back();
            }}
          />
        </div>
      )}
      <Button size="sm" disabled={devtoolsOpen} onClick={back}>
        {stop && !devtoolsOpen ? "Done, hand it back" : "Continue"}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => selectTab(owner, "chat")}>
        Back to chat
      </Button>
    </Banner>
  );
}
