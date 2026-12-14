import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { Kbd } from "../components/kbd";
import { MAC } from "../device/menus";
import { pressOf } from "../shortcuts";
import { ArrowLeft, ArrowRight, Chat, ChevronDown, ChevronUp, Reload, Search, Sparkle, Spinner, X } from "../icons";
import { HOME_DRAFT } from "../session/draft";
import { findInPage, findLabel, useBrowserFind } from "./find";
import { selectTab, type Tab } from "../shell/tab-store";
import { giveTabToChat } from "./give";
import { handBack, pauseNoteOf, setPauseNote, type SignInStop, useAgentPause } from "./pause";
import { stopDriving, takeOver, useAgentDoing, useAgentLit, useAgentPillSlot } from "./overlay";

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
    <div inert={disabled} data-gone={disabled || undefined} className={cx("makes-way flex shrink-0", disabled ? "-me-1.5 w-0" : "w-auto")}>
      <div role="group" aria-label="Navigation" data-slot="browser-navigation" className="flex h-control-md shrink-0 items-center rounded-capsule bg-control p-0.5 ring-1 ring-glass-stroke ring-inset">
        <TooltipIconButton tooltip="Back" size="icon-md" className={NAV_BUTTON} disabled={disabled || !canGoBack} onClick={() => onAct("back")}>
          <ArrowLeft />
        </TooltipIconButton>
        <TooltipIconButton tooltip="Forward" size="icon-md" className={NAV_BUTTON} disabled={disabled || !canGoForward} onClick={() => onAct("forward")}>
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
    </div>
  );
}

/**
 * The page's find bar, under the toolbar at its end: the text, which match of how many, the
 * previous and next match, and close. Enter goes to the next match, Shift+Enter the previous,
 * Esc closes.
 */
export function FindBar({ id, input, onClose }: { id: string; input: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const find = useBrowserFind(id);
  const label = findLabel(find);
  const step = (backwards: boolean) => {
    if (find.query) void findInPage(id, find.query, backwards ? "previous" : "next");
  };
  return (
    <div data-slot="browser-find-row" className="flex shrink-0 justify-end border-b border-border px-2 py-1">
      <div
        role="search"
        aria-label="Find in page"
        data-slot="browser-find"
        className="glass flex h-find-row w-browser-find max-w-full min-w-0 items-center gap-2 rounded-overlay ps-4 pe-2 text-foreground shadow-find"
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
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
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
      </div>
    </div>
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

/**
 * The floating glass pill at the page's top while an agent holds tab `id`: who works here and what it does now,
 * Take over, and Stop. The user's click on the shielded page focuses and gently nudges Take over [D779 D902].
 * Drawn in the app's agent layer (overlay.ts) over any site (theme.css's .brigadier-agent-pill).
 */
export function AgentPill({ id, driver }: { id: string; driver: string }) {
  const slot = useAgentPillSlot(id);
  const lit = useAgentLit(id);
  const doing = useAgentDoing(id);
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
      <span className="min-w-0 truncate">{doing ? `${driver} · ${doing}…` : `${driver} is working here`}</span>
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
        {!devtoolsOpen && <Kbd variant="chip" aria-hidden>↵</Kbd>}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => selectTab(owner, "chat")}>
        Back to chat
      </Button>
    </Banner>
  );
}
