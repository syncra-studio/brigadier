import { useEffect, useState } from "react";

import { allProfiles, switchProfile } from "../browser/profiles";
import { matches } from "../shortcuts";
import { tabsBlocked } from "./titlebar";
import { closeOthers, frontOwner, inStrip, openTab, rawOf, reopenTab, selectTab, shownOf, stepTab, stripOf, type Tab } from "./tab-store";

/** The old app's tab keys, for the kinds that exist so far. ⌘W comes through the File menu (main.ts), so it isn't here. */
export function useTabKeys(owner: string, archived: boolean): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || tabsBlocked()) return;
      const is = (id: string) => matches(event, id);
      let run: (() => void) | undefined;
      // ⌘J and ⌃` go to the terminal opened last, on Home, in a chat and in a session; with none yet, they start one [D428].
      if (is("terminal"))
        run = () => {
          // One in its own pane of a split counts too.
          const { tabs, active } = inStrip(owner) === shownOf(owner) ? stripOf(owner) : rawOf(owner);
          const newest = tabs.filter((tab) => tab.kind === "terminal").reduce<Tab | undefined>((last, tab) => (last && (last.made ?? 0) > (tab.made ?? 0) ? last : tab), undefined);
          if (!newest) return void (archived || openTab(frontOwner(owner), "terminal"));
          // In front already, only the keyboard is left to go to it.
          if (newest.id === active) [...document.querySelectorAll<HTMLElement>('[role="tabpanel"] .xterm-helper-textarea')].find((each) => !each.closest("[inert], [data-rest]"))?.focus();
          else selectTab(owner, newest.id);
        };
      else if (is("new-terminal")) run = () => !archived && openTab(frontOwner(owner), "terminal");
      else if (is("previous-tab") || is("next-tab")) run = () => stepTab(owner, is("previous-tab") ? -1 : 1);
      else if (is("close-others")) run = () => closeOthers(owner, stripOf(owner).active);
      else if (is("reopen")) run = () => reopenTab(owner);
      else if (is("new-tab")) run = () => openTab(frontOwner(owner), "new");
      else if (is("switch-profile") && window.brigadier) {
        const profile = allProfiles()[Number(event.code.slice(-1)) - 1];
        // One from a page comes as a press made here (browser/keys.ts): the page had the keyboard, and keeps it.
        if (profile) run = () => void switchProfile(frontOwner(owner), profile.id, { keyboard: !event.isTrusted });
      }
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [owner, archived]);
}

const MAC = window.brigadier?.platform === "darwin";
/** ⌘ held alone, for the sidebar rows' ⌘1…⌘9 badges [D48]; any other key, letting go or leaving the window ends it. */
export function useCommandHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const end = () => setHeld(false);
    const onDown = (event: KeyboardEvent) => {
      // Ctrl off macOS, as its ⌘1–9 are Ctrl+1–9 there.
      const alone = MAC ? event.key === "Meta" && !event.ctrlKey : event.key === "Control" && !event.metaKey;
      setHeld(alone && !event.altKey && !event.shiftKey);
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", end, true);
    window.addEventListener("blur", end);
    return () => {
      end();
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", end, true);
      window.removeEventListener("blur", end);
    };
  }, []);
  return held;
}
