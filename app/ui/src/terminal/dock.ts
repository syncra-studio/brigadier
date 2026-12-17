import { useSyncExternalStore } from "react";
import type { Tab, Tabs } from "../shell/tab-kinds";
import { closeTab, notify, own, subscribe, tabsOf } from "../shell/tab-store";

/** A terminal isn't on the strip nor in the main area: Rust keeps it a tab, the app shows it in its panel. */
export const onStrip = (tab: Tab): boolean => tab.kind !== "terminal";
/** `now` as the strip shows it. */
export const stripOf = (now: Tabs): Tabs => (now.tabs.every(onStrip) ? now : { ...now, tabs: now.tabs.filter(onStrip) });

/**
 * The terminal panel under the main area, each chat's own, as VS Code's: open or not, the terminal in front, and whether
 * it takes the keyboard (the user opened it, not an agent). Its terminals are the chat's `terminal` tabs.
 */
export type Dock = { open: boolean; front?: string; keys?: boolean };
const SHUT: Dock = { open: false };
const docks = new Map<string, Dock>();
/** What had the keyboard before the panel took it: closing its last terminal gives it back, as a dialog does. */
const before = new Map<string, HTMLElement>();
export const useDock = (owner: string): Dock => useSyncExternalStore(subscribe, () => docks.get(own(owner)) ?? SHUT);
export const dockOf = (owner: string): Dock => docks.get(own(owner)) ?? SHUT;
export const setDock = (owner: string, dock: Dock): void => setDockKey(own(owner), dock);
/** By the slot's own key, as Rust answered it: Chats' `@home` stays Chats' whichever project Home is on. */
export function setDockKey(key: string, dock: Dock): void {
  docks.set(key, dock);
  notify();
}
/** Forgets the panels of chats that are gone. */
export function dropDocks(gone: (key: string) => boolean): void {
  for (const key of [...docks.keys()]) if (gone(key)) docks.delete(key);
  for (const key of [...before.keys()]) if (gone(key)) before.delete(key);
}

/** The keyboard came into the panel, from `from`, or left it: the panel's own focus events say so. */
export function panelKeys(owner: string, keys: boolean, from?: Element | null): void {
  if (keys && from instanceof HTMLElement) before.set(own(owner), from);
  const dock = dockOf(owner);
  if (Boolean(dock.keys) !== keys) setDock(owner, { ...dock, keys });
}

/** The chat's terminals, and the one in front: the one picked, else the last opened. */
export function termsOf(owner: string): { terms: Tab[]; front?: string } {
  const terms = tabsOf(owner).tabs.filter((tab) => !onStrip(tab));
  return { terms, front: (terms.find((tab) => tab.id === dockOf(owner).front) ?? terms.at(-1))?.id };
}

/** Whether the keyboard is in the open panel: there ⌘W and the tab-stepping keys are its terminals', as VS Code's. */
export const panelHasKeys = (owner: string): boolean => dockOf(owner).open && Boolean(dockOf(owner).keys) && termsOf(owner).terms.length > 0;

/** Brings a terminal to the front with the keyboard; `step` from the one in front, round. */
export function showTerminal(owner: string, id: string): void {
  setDock(owner, { open: true, front: id, keys: true });
}
export function stepTerminal(owner: string, step: 1 | -1): void {
  const { terms, front } = termsOf(owner);
  const at = terms.findIndex((tab) => tab.id === front);
  if (terms.length > 0) showTerminal(owner, terms[(at + step + terms.length) % terms.length]!.id);
}

/** The next one comes to the front, as a tab's neighbour does; the last one closing hides the panel. */
export function closeTerminal(owner: string, id: string): void {
  const { terms, front } = termsOf(owner);
  const at = terms.findIndex((tab) => tab.id === id);
  const next = terms[at + 1] ?? terms[at - 1];
  if (!next) {
    // The keyboard goes back where it came from, the composer most often.
    const back = before.get(own(owner));
    before.delete(own(owner));
    if (panelHasKeys(owner) && back?.isConnected) back.focus();
    setDock(owner, { open: false });
  } else if (id === front) showTerminal(owner, next.id);
  closeTab(owner, id);
}
