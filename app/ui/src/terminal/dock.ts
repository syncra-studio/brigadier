import { useSyncExternalStore } from "react";
import type { Tab, Tabs } from "../shell/tab-kinds";
import { notify, own, subscribe } from "../shell/tab-store";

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
export const useDock = (owner: string): Dock => useSyncExternalStore(subscribe, () => docks.get(own(owner)) ?? SHUT);
export const dockOf = (owner: string): Dock => docks.get(own(owner)) ?? SHUT;
export const setDock = (owner: string, dock: Dock): void => setDockKey(own(owner), dock);
/** By the slot's own key, as Rust answered it: Chats' `@home` stays Chats' whichever project Home is on. */
export function setDockKey(key: string, dock: Dock): void {
  docks.set(key, dock);
  notify();
}
