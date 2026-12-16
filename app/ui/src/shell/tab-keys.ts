import { useEffect, useState } from "react";

import { allProfiles, switchProfile } from "../browser/profiles";
import { matches } from "../shortcuts";
import { newId } from "../session/store";
import { tabsBlocked } from "./titlebar";
import { closeTerminal, dockOf, onStrip, panelHasKeys, setDock, stepTerminal, termsOf } from "../terminal/dock";
import { closeOthers, openTab, reopenTab, stepTab, tabsOf } from "./tab-store";

/**
 * The old app's tab keys, for the kinds that exist so far. ⌘W comes through the File menu (main.ts), so it isn't here,
 * but in the terminal panel, where it and the tab-stepping keys are its terminals', as VS Code's: taken here, the menu
 * never hears it.
 */
export function useTabKeys(owner: string, archived: boolean): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || tabsBlocked()) return;
      const is = (id: string) => matches(event, id);
      let run: (() => void) | undefined;
      // ⌘J and ⌃` show or hide the terminal panel, on Home, in a chat and in a session, as VS Code's; with no terminal yet,
      // they start one [D428].
      if (is("terminal"))
        run = () => {
          const dock = dockOf(owner);
          const some = tabsOf(owner).tabs.some((tab) => !onStrip(tab));
          if (some) setDock(owner, { ...dock, open: !dock.open, keys: !dock.open });
          else if (!archived) openTab(owner, "terminal");
        };
      else if (is("new-terminal")) run = () => !archived && openTab(owner, "terminal");
      else if (is("close") && panelHasKeys()) run = () => closeTerminal(owner, termsOf(owner).front!);
      else if (is("previous-tab") || is("next-tab")) run = () => (panelHasKeys() ? stepTerminal : stepTab)(owner, is("previous-tab") ? -1 : 1);
      else if (is("close-others")) run = () => closeOthers(owner, tabsOf(owner).active);
      else if (is("reopen")) run = () => reopenTab(owner);
      else if (is("new-tab")) run = () => openTab(owner, "new");
      else if (is("new-note")) run = () => !archived && openTab(owner, "note", newId());
      else if (is("switch-profile") && window.brigadier) {
        const profile = allProfiles()[Number(event.code.slice(-1)) - 1];
        // One from a page comes as a press made here (browser/keys.ts): the page had the keyboard, and keeps it.
        if (profile) run = () => void switchProfile(owner, profile.id, { keyboard: !event.isTrusted });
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

// shortcut: the wait before the badges show is our own pick; it keeps ⌘T and the like from flashing them.
const HOLD_MS = 250;
const MAC = window.brigadier?.platform === "darwin";
/** ⌘ held alone for a moment, for the sidebar rows' ⌘1…⌘9 badges [D48]; any other key, letting go or leaving the window ends it. */
export function useCommandHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let timer = 0;
    const end = () => {
      clearTimeout(timer);
      setHeld(false);
    };
    const onDown = (event: KeyboardEvent) => {
      end();
      // Ctrl off macOS, as its ⌘1–9 are Ctrl+1–9 there.
      const alone = MAC ? event.key === "Meta" && !event.ctrlKey : event.key === "Control" && !event.metaKey;
      if (alone && !event.altKey && !event.shiftKey) timer = window.setTimeout(() => setHeld(true), HOLD_MS);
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
