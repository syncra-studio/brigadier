import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { SearchEngines } from "../../../shared/browser";
import { cx } from "../components/cx";
import { putBack } from "../session/side";
import { Path } from "../shell/path-bar";
import { CHAT, selectTab, type Tab } from "../shell/tab-store";
import { browserAddress, shownAddress } from "./address";
import { BrowserAutofillButton } from "./autofill";
import { focusPage } from "./layer";
import { isTemporary, originOf, useBrowserPage } from "./pages";
import { useAgentPause, userUsed } from "./pause";
import { OsRefusedNotice, PermissionPrompt } from "./permission";
import { SiteInfo } from "./site-info";
import { AddressSuggestions, stepSuggestion, type Suggestion, useAddressSuggestions } from "./suggestions";
import type { PeekParts } from "./tab";
import { AddressLinks } from "./toolbar-parts";

/**
 * A Browser tab's address field: at rest where its page is, else what is typed, completed to a known site and with its
 * suggestions under it. `coming` is an address just asked for, shown at once; `url` stays the page that is really there.
 */
export function AddressField({ owner, tab, url, coming, active, field, open, engines, onGo, onNewTab, peek }: {
  owner: string;
  tab: Tab;
  url: string;
  coming: string | null;
  active: boolean;
  field: RefObject<HTMLInputElement | null>;
  /** Gives the field the keyboard, all of it selected, for ⌘L. */
  open: RefObject<(() => void) | null>;
  engines: SearchEngines;
  onGo: (text: string) => void;
  onNewTab: boolean;
  peek?: PeekParts;
}) {
  const id = tab.id;
  const page = useBrowserPage(id);
  const address = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  /** Whether what is typed may be completed: letters just added at its end, not after a deletion, a paste or Esc. */
  const [completing, setCompleting] = useState(false);
  /** The suggestion the arrow keys are on; -1: the field itself. */
  const [highlight, setHighlight] = useState(-1);
  /** Whether the suggestions may show: not on the focus a new tab opens with, which would cover its page, but once clicked or typed in. */
  const [suggesting, setSuggesting] = useState(false);
  const made = page !== undefined && !page.suspended;
  const signInStop = useAgentPause().asked[id];

  useEffect(() => {
    open.current = () => {
      setSuggesting(true);
      field.current?.focus();
      field.current?.select();
    };
  }, [field, open]);
  const leaveField = () => {
    setTyped(null);
    field.current?.blur();
  };
  const go = (text: string) => {
    if (!browserAddress(text)) return;
    leaveField();
    onGo(text);
  };
  // Words left in the field go once its page moves on.
  const movedOn = useEffectEvent(() => void (focused || setTyped(null)));
  useEffect(() => movedOn(), [url]);

  /** What the field shows: the page being opened at once, then the one there; before it is made, the tab's own. */
  const shown = coming ?? (url || (made ? "" : (tab.target ?? "")));
  // At rest a page shows its path: its site, then its title where that says more.
  const site = shownAddress(shown, false);
  const title = coming ? "" : page?.title;
  const resting = Boolean(shown) && !focused && typed === null;
  // The New tab's empty field suggests the recent sites.
  const { rows: suggestions, completion } = useAddressSuggestions({
    owner,
    self: id,
    typed: focused ? (typed ?? (onNewTab ? "" : null)) : null,
    focused,
    completing,
    recents: onNewTab,
    ask: !peek,
    engines,
    profile: peek ? (tab.profile ?? null) : undefined,
  });
  const suggestionsOpen = focused && suggesting && (typed !== null || onNewTab) && suggestions.length > 0;
  // What completes the address is in the field, selected: typing on replaces it, and moving the caret keeps it.
  const rest = completion?.rest ?? "";
  const words = typed === null ? shown : typed + rest;
  useLayoutEffect(() => {
    if (rest && typed !== null) field.current?.setSelectionRange(typed.length, typed.length + rest.length);
  }, [typed, rest]);
  const pick = (row: Suggestion) => {
    setHighlight(-1);
    if (row.kind !== "tab" && row.kind !== "ask") return go(row.url);
    leaveField();
    if (row.kind === "ask") {
      // Into the chat's composer, for the user to send.
      putBack(owner, row.text, true);
      selectTab(owner, CHAT);
    } else if (peek) peek.onTab(row.id);
    else selectTab(owner, row.id);
  };
  // What Open in external browser opens: what is being typed, else the page.
  const outside = (typed !== null ? (completion?.url ?? browserAddress(typed, engines)) : null) ?? (shown || null);

  return (
    <form
      className={cx("flex max-w-browser-address min-w-0 justify-center", !resting && "w-full")}
      onSubmit={(event) => {
        event.preventDefault();
        go(completion?.url ?? typed ?? shown);
      }}
    >
      <div
        ref={address}
        data-slot="browser-address"
        title={resting ? shown : undefined}
        className={cx("group/address relative flex h-control-md min-w-0 items-center rounded-capsule p-0.5", resting ? "hover:bg-fill" : "w-full bg-control ring-1 ring-glass-stroke ring-inset")}
      >
        {resting && url && !coming && <span className="relative z-10 flex shrink-0"><SiteInfo url={url} profile={isTemporary(id) ? undefined : tab.profile} /></span>}
        {resting && <span aria-hidden className="flex min-w-0 overflow-hidden"><Path parts={[{ label: site }, ...(title && title !== site && title !== url ? [{ label: title }] : [])]} /></span>}
        <input
          ref={field}
          // A new tab opens to type an address at once. A tab with an address has its page coming.
          autoFocus={active && !made && !tab.target}
          value={words}
          placeholder="Search or enter a URL"
          aria-label="Address"
          role="combobox"
          aria-autocomplete="both"
          aria-expanded={suggestionsOpen}
          aria-controls={suggestionsOpen ? "browser-suggestions" : undefined}
          aria-activedescendant={suggestionsOpen && highlight >= 0 ? `browser-suggestion-${highlight}` : undefined}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => {
            if (signInStop) userUsed(id);
            const { value, selectionEnd } = event.target;
            const added = event.nativeEvent as InputEvent;
            setTyped(value);
            setCompleting(added.inputType === "insertText" && !added.isComposing && selectionEnd === value.length);
            setHighlight(-1);
            setSuggesting(true);
          }}
          onSelect={({ currentTarget: { selectionStart, selectionEnd, value } }) => {
            if (!completing || typed === null || value !== words || (selectionStart === typed.length && selectionEnd === value.length)) return;
            setTyped(value);
            setCompleting(false);
          }}
          onFocus={(event) => {
            setFocused(true);
            // The whole URL replaces the site first, then is selected.
            const input = event.target;
            // select() also focuses: by the next frame Return may have sent the keyboard to the page.
            requestAnimationFrame(() => {
              // With no page, what's in it by then was just typed.
              if (shown && document.activeElement === input) input.select();
            });
          }}
          onMouseDown={() => setSuggesting(true)}
          onBlur={() => {
            setFocused(false);
            setSuggesting(false);
            setCompleting(false);
            // What was typed waits here, as in any browser; Esc or another page puts the address back.
            setTyped((now) => (now?.trim() && now !== shown ? now : null));
            setHighlight(-1);
          }}
          onKeyDown={(event) => {
            if (suggestions.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setSuggesting(true);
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
              setCompleting(false);
              setHighlight(-1);
              return;
            }
            if (event.key === "Escape" && (shown || typed !== null)) {
              event.stopPropagation();
              setTyped(null);
              // Back to the page, its path showing again.
              if (shown) (field.current?.blur(), focusPage(id));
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
        <AddressLinks url={shown} outside={outside} resting={resting} />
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
  );
}
