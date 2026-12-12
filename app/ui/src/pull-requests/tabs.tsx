import { useEffect } from "react";

import { cx } from "../components/cx";
import { useSidebar } from "../components/sidebar";
import { PullRequestOpen, X } from "../icons";
import { StateIcon } from "../landing/pr-parts";
import { BUTTON, CLOSE, LOOK, noAutoscroll, TAB, TITLE, TITLE_CLOSABLE } from "../shell/chat-tab";
import { BAR } from "../shell/tab-bar";
import { blocked } from "../shell/titlebar";
import { closePrTab, prName, prPageHash, prTabOf, prTabs } from "./route";

/*
 * The Pull Requests page's tab bar, in the titlebar row as a session's, drawn with its tabs' classes: "Pull requests", the
 * list, first and never closed; each PR opened a tab beside it, closed by its ×, a middle click or ⌘W.
 */

export function PrTabs({ current }: { current: string }) {
  const { open, library } = useSidebar();
  const tabs = prTabs.use();
  // A PR shown by its link alone (a review chat's start, a mention) gets its tab too.
  useEffect(() => {
    if (current && !prTabOf(current)) prTabs.set([...prTabs.get(), { ref: current }]);
  }, [current]);
  useEffect(() => window.brigadier?.closesTab(current !== ""), [current]);
  useEffect(() => () => window.brigadier?.closesTab(false), []);
  useEffect(() => window.brigadier?.onMenu((command) => command === "close-tab" && current && !blocked() && closePrTab(current, current)), [current]);
  const ids = ["", ...tabs.map((each) => each.ref)];
  // A rule after a tab unless the front tab is either side of it [D437 D840].
  const separator = (at: number) => at < ids.length - 1 && ids[at] !== current && ids[at + 1] !== current;
  const tab = (ref: string, at: number) => {
    const row = tabs.find((each) => each.ref === ref);
    const active = ref === current;
    const name = ref ? prName(ref) : "Pull requests";
    return (
      <div key={ref} data-session-tab data-tab-id={ref || "chat"} data-active={active || undefined} data-separator={separator(at) || undefined} className={cx(TAB, LOOK(active))}>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => (window.location.hash = prPageHash(ref))}
          onMouseDown={noAutoscroll}
          onAuxClick={(event) => ref && event.button === 1 && closePrTab(ref, current)}
          className={BUTTON}
        >
          {!ref || !row?.state ? <PullRequestOpen className="size-icon-md shrink-0" /> : <StateIcon state={row.state === "open" && row.draft ? "draft" : row.state} />}
          <span className={cx(TITLE, ref && TITLE_CLOSABLE)}>{name}</span>
        </button>
        {ref && (
          <button type="button" aria-label={`Close ${name}`} onClick={() => closePrTab(ref, current)} className={CLOSE}>
            <X className="size-icon-sm" />
          </button>
        )}
      </div>
    );
  };
  return (
    <header inert={open && library} className={cx(BAR, "session-tab-bar")}>
      {/* The tabs share its room (session-tab-list); the list takes Chat's width, as a session's Chat tab. */}
      <div className="@container flex min-w-0 flex-1 items-center self-stretch">
        <div role="tablist" aria-label="Pull request tabs" data-count={ids.length} className="session-tab-list app-no-drag hide-scrollbar flex h-8 min-w-0 items-center overflow-x-auto">
          {ids.map(tab)}
        </div>
      </div>
    </header>
  );
}
