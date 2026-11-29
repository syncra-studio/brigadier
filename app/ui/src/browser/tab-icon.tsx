import { useState } from "react";

import { useDaemon } from "../daemon";
import { useMockup } from "../mockup/live";
import { busy } from "../../../shared/mockup";
import { mockupName } from "../../../shared/words";
import { Globe, Spinner } from "../icons";
import { useAgentHoldsAny } from "./overlay";
import { useBrowserPage } from "./pages";
import { useAgentPause } from "./pause";

/** Who works tabs [D778]: a worker by its name, the session's own agent as Brigadier. */
export function useDriverNames(drivers: readonly string[]): string[] {
  const { rows } = useDaemon();
  return drivers.map((driver) => {
    const row = rows?.find((each) => each.id === driver);
    return row?.worker ? row.title || "A worker" : "Brigadier";
  });
}

/** Who works a tab: as useDriverNames; null for the user's own. */
export function useDriverName(driver: string | undefined): string | null {
  return useDriverNames(driver ? [driver] : [])[0] ?? null;
}

/** A session's states between turns, as Rust's result TAKES: its agent holds no tab there. */
const BETWEEN = new Set(["idle", "idle_jobs", "stopped", "failed", "interrupted"]);

/** Whether `driver`'s turn is over: its tabs' bar and pill go, though their group stays [D894 D901]. */
export function useDriverDone(driver: string | undefined): boolean {
  const state = useDaemon().rows?.find((each) => each.id === driver)?.state;
  return state !== undefined && BETWEEN.has(state);
}

/** Whether `driver`'s agent is in a turn, holding a tab or not: a mockup variant's drawing in its own folder. */
function useDriverBusy(drivers: readonly (string | undefined)[]): boolean {
  const { rows } = useDaemon();
  return drivers.some((driver) => {
    const state = driver ? rows?.find((each) => each.id === driver)?.state : undefined;
    return state !== undefined && !BETWEEN.has(state);
  });
}

/** What a tab group's agents need: the user, after one failed or while one waits on them; else none, or working. */
export type GroupState = "failed" | "waiting" | "working" | undefined;

/**
 * A tab group's name and its agents' state, for its tab in the strip [D793 D894]: a mockup's named for the mockup, not
 * one of its variants' workers; an agent's for who drives (Brigadier or the worker).
 */
export function useTabGroup(tabs: readonly { id: string; driver?: string; group?: string }[]): { name: string; state: GroupState } {
  const mockup = Boolean(tabs[0]?.group);
  const drawn = useMockup(...(mockup ? tabs.map((tab) => tab.driver ?? "") : []));
  const title = drawn?.title;
  const name = useDriverName(tabs[0]?.driver);
  // A mockup's agents draw in their own folders, holding no tab, so its group works while one of them does.
  const drawing = useDriverBusy(mockup ? tabs.map((tab) => tab.driver) : []);
  const holds = useAgentHoldsAny(tabs.map((tab) => tab.id)) || drawing;
  const { paused } = useAgentPause();
  const { rows } = useDaemon();
  const failed = tabs.some((tab) => rows?.find((row) => row.id === tab.driver)?.state === "failed");
  const state = failed ? "failed" : tabs.some((tab) => tab.id in paused) ? "waiting" : holds || busy(drawn) ? "working" : undefined;
  return { name: mockup ? mockupName(title) : (name ?? ""), state };
}

/** Your turn, inside the group, on the agent's tab that waits for the user. */
export function BrowserYourTurn({ tabId }: { tabId: string }) {
  if (!(tabId in useAgentPause().paused)) return null;
  return <span data-slot="browser-your-turn" className="shrink-0 text-xs font-medium whitespace-nowrap text-warning">Your turn</span>;
}

/**
 * The tab's icon: a spinner, a loaded favicon small inside its ring, then the whole favicon (the old app's
 * FaviconGlyph). While an agent holds the tab, its orange cursor instead, as Claude in Chrome's [D894].
 */
export function BrowserTabIcon({ tabId, drawer }: { tabId: string; /** A mockup variant's agent: a spinner while it draws. */ drawer?: string }) {
  const page = useBrowserPage(tabId);
  const drawing = useDriverBusy([drawer]);
  const held = useAgentHoldsAny([tabId]);
  const favicon = page?.favicon ?? null;
  const loading = (page?.loading ?? false) || drawing;
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const usable = !!favicon && favicon !== failed && favicon === loaded;
  const phase = loading ? (usable ? "loading-favicon" : "spinner-only") : "settled";
  if (held) {
    return (
      <span data-slot="browser-tab-icon" data-agent aria-hidden="true" className="browser-tab-icon">
        <svg viewBox="0 0 20 22">
          <path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z" />
        </svg>
      </span>
    );
  }
  return (
    <span data-slot="browser-tab-icon" data-phase={phase} aria-hidden="true" aria-busy={loading} className="browser-tab-icon">
      <span className="browser-tab-favicon" data-visible={usable || !loading}>
        {favicon && favicon !== failed ? <img src={favicon} alt="" onLoad={() => setLoaded(favicon)} onError={() => setFailed(favicon)} /> : <Globe />}
      </span>
      {loading && <Spinner data-slot="favicon-spinner" className="browser-tab-spinner" />}
    </span>
  );
}
