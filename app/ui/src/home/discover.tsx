import { useSyncExternalStore } from "react";

import { cx } from "../components/cx";
import { Plug, Shuffle } from "../icons";
import { Sparkle } from "../icons/thread";
import { openSettings } from "../settings/shell";

const PREF = "brigadier.discover";
const LEGACY_DISMISSED = "brigadier.discover.dismissed";

export type DiscoverPref = "auto" | "on" | "off";

const listeners = new Set<() => void>();
const readPref = (): DiscoverPref => {
  const saved = localStorage.getItem(PREF);
  if (saved === "on" || saved === "off") return saved;
  return localStorage.getItem(LEGACY_DISMISSED) === "1" ? "off" : "auto";
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
// Set in the Settings window, it shows in the main one at once.
addEventListener("storage", (event) => event.key === PREF && listeners.forEach((listener) => listener()));

export function useDiscoverPref(): DiscoverPref {
  return useSyncExternalStore(subscribe, readPref, () => "auto");
}

export function setDiscoverPref(on: boolean): void {
  localStorage.setItem(PREF, on ? "on" : "off");
  localStorage.removeItem(LEGACY_DISMISSED);
  listeners.forEach((listener) => listener());
}

const PILLS = [
  { id: "mockup", icon: Sparkle, tone: "text-group-purple", title: "Quick UI mockups", prompt: "/mockup Show me 3 quick visual options for " },
  { id: "workers", icon: Shuffle, tone: "text-group-blue", title: "Parallel workers", prompt: "Split this task across parallel workers and have another model review the diff: " },
  { id: "extensions", icon: Plug, tone: "text-group-orange", title: "Extensions", prompt: null },
] as const;

/** The starter pills under Home's question [D388]: two put a prompt in the composer, Extensions opens Settings › Plugins. */
export function HomeDiscover({ fresh, onTry }: { fresh: boolean; onTry: (prompt: string) => void }) {
  const pref = useDiscoverPref();
  if (!(pref === "on" || (pref === "auto" && fresh))) return null;
  return (
    <nav aria-label="Try what Brigadier can do" className="flex flex-wrap justify-center gap-2">
      {PILLS.map(({ id, icon: Icon, tone, title, prompt }) => (
        <button
          key={id}
          type="button"
          onClick={() => (prompt ? onTry(prompt) : openSettings("plugins"))}
          className="flex h-9 cursor-pointer items-center gap-2 rounded-capsule border border-popover-edge px-3.5 text-label text-muted-foreground transition-colors hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring"
        >
          <Icon aria-hidden className={cx("size-4 shrink-0", tone)} />
          {title}
        </button>
      ))}
    </nav>
  );
}
