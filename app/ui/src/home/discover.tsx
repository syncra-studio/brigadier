import { useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Plugin, Shuffle, X } from "../icons";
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

export function useDiscoverPref(): DiscoverPref {
  return useSyncExternalStore(subscribe, readPref, () => "auto");
}

export function setDiscoverPref(on: boolean): void {
  localStorage.setItem(PREF, on ? "on" : "off");
  localStorage.removeItem(LEGACY_DISMISSED);
  listeners.forEach((listener) => listener());
}

const CARDS = [
  {
    id: "mockup",
    icon: Sparkle,
    tone: "bg-group-purple",
    title: "Quick UI mockups",
    line: "Compare visual HTML or image options inline.",
    prompt: "/mockup Show me 3 quick visual options for ",
  },
  {
    id: "workers",
    icon: Shuffle,
    tone: "bg-group-blue",
    title: "Parallel workers",
    line: "Split tasks and cross-review diffs.",
    prompt: "Split this task across parallel workers and have another model review the diff: ",
  },
  {
    id: "capabilities",
    icon: Plugin,
    tone: "bg-group-orange",
    title: "Capabilities",
    line: "Voice, Computer Use, Simulators & MCPs.",
    prompt: null,
  },
] as const;

/** Compact horizontal row of small starter tiles on Home, always above the composer [D388]. */
export function HomeDiscover({ fresh, onTry }: { fresh: boolean; onTry: (prompt: string) => void }) {
  const pref = useDiscoverPref();
  const shown = pref === "on" || (pref === "auto" && fresh);
  if (!shown) return null;
  return (
    <section aria-label="Explore Brigadier" className="mx-auto flex w-full max-w-reading flex-col gap-1.5 px-4">
      <div className="flex items-center justify-between px-1">
        <span className="text-2xs font-medium text-faint-foreground">Try what Brigadier can do</span>
        <Button variant="ghost" size="icon-xs" aria-label="Dismiss suggestions" className="text-faint-foreground hover:text-foreground" onClick={() => setDiscoverPref(false)}>
          <X className="size-3" />
        </Button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {CARDS.map(({ id, icon: Icon, tone, title, line, prompt }) => (
          <button
            key={id}
            type="button"
            onClick={() => (prompt ? onTry(prompt) : openSettings("plugins"))}
            className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-row border border-border bg-fill-subtle px-3 py-2.5 text-left transition-colors hover:bg-fill focus-visible:focus-ring"
          >
            <span className={cx("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-chat-title", tone)}>
              <Icon aria-hidden className="size-3" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-xs font-medium text-foreground">{title}</span>
              <span className="line-clamp-2 text-2xs leading-snug text-quiet-foreground">{line}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
