import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Agent, type AppUpdate, checkAll, lastAgentCheckAt, store, useAgents } from "../onboarding/api";
import { runFailure, useAgentSetup } from "../onboarding/agents";
import { versionText } from "../accounts/parts";
import { useOnline } from "../daemon";

/*
 * What has an update, for the pill above the sidebar's foot (update-pill.tsx): the agents whose own updater has a newer
 * version, as Rust found it, and Brigadier's own.
 * The agents are checked a minute after launch and every six hours, as the old app did; Update runs the agent's own, as
 * its page's does. Brigadier's own shows once main finds it: Download fetches it, its bytes counted, then Restart, which
 * waits while an agent uses the computer or waits in line for it (app/main/update.ts) [D2003, D1].
 */

export type UpdateItem = {
  /** "app" for Brigadier, or the agent's id. */
  target: string;
  name: string;
  /** The agent's provider mark. */
  mark: string | null;
  current: string;
  latest: string;
  action: { type: "run" } | { type: "download" } | { type: "restart"; waiting: boolean };
  /** Brigadier's download counts its bytes; an agent's own updater doesn't say. */
  progress: { type: "available"; /** Its updater ended well, yet the CLI in use is still the older one. */ note?: string } | { type: "updating"; /** Its updater ended well; the new version is being checked. */ verifying?: boolean; percent?: number; transferred?: number; total?: number; speed?: number; line?: string } | { type: "updated" } | { type: "failed"; error: string };
  /** Bytes to download, where known. */
  size?: number;
  /** The release notes' points, where they came with it (Brigadier's own). */
  notes: string[];
  /** The release notes page, "What's new". */
  changelog: string | null;
};

/** The old app's: the agents are checked a minute after launch, then this often. */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** Skipped versions (`name@version`), this window's own choice, kept across launches as the old app kept them. */
const SKIPPED = "skipped-updates";
function readSkipped(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SKIPPED) ?? "[]") as string[];
  } catch {
    // Read as the module loads: one that can't be read must not keep the window from starting.
    return [];
  }
}
const skippedVersions = store(readSkipped());

/** The version a click on Restart left for: the next launch says once that it's on it. */
const RESTARTED = "restarted-for";
const restarting = store(false);
const arrived = store<string | null>(null);
const restartedFor = localStorage.getItem(RESTARTED);
if (restartedFor && window.brigadier) {
  localStorage.removeItem(RESTARTED);
  void window.brigadier.updateStatus().then(({ appVersion }) => appVersion === restartedFor && arrived.set(appVersion));
}
const arrivedItem = (version: string): UpdateItem => ({ target: "app", name: "Brigadier", mark: null, current: `v${version}`, latest: `v${version}`, action: { type: "restart", waiting: false }, progress: { type: "updated" }, notes: [], changelog: null });

/** Brigadier's own update, as main has it: told on each change, and asked once in case it came first. */
const appUpdate = store<AppUpdate>(null);
let heardApp = false;
window.brigadier?.onAppUpdate((update) => {
  heardApp = true;
  // It didn't restart after all.
  if (update?.state !== "ready" || update.waiting || update.error) {
    localStorage.removeItem(RESTARTED);
    restarting.set(false);
  }
  appUpdate.set(update);
});
void window.brigadier?.appUpdate().then((update) => heardApp || appUpdate.set(update));

/** Brigadier's update as a row, unless that version was skipped: Download, its download, then Restart [D1]. */
function appItem(update: AppUpdate, skipped: readonly string[]): UpdateItem | null {
  if (!update || skipped.includes(`app@${update.version}`)) return null;
  const action = update.state === "ready" ? ({ type: "restart", waiting: update.waiting } as const) : ({ type: "download" } as const);
  const progress =
    update.state === "downloading"
      ? ({ type: "updating", percent: update.percent, transferred: update.transferred, total: update.total, speed: update.speed } as const)
      : update.error
        ? ({ type: "failed", error: update.error } as const)
        : ({ type: "available" } as const);
  return {
    target: "app",
    name: "Brigadier",
    mark: null,
    current: `v${update.current}`,
    latest: `v${update.version}`,
    action,
    progress,
    size: update.size,
    notes: update.notes,
    changelog: `${RELEASES}/v${update.version}`,
  };
}

/** Brigadier's releases, one page per version's tag. */
const RELEASES = "https://github.com/syncra-studio/brigadier/releases/tag";

/** How long an update that went through shows its check before it leaves. */
const UPDATED_MS = 2000;

/** An agent's update as a row: one newer than it, its run while it goes, its check a moment once it went through, or why it failed until tried again or closed. */
function itemOf(agent: Agent, skipped: readonly string[], failed: string | undefined, starting: boolean, verifying: boolean, done: boolean, unchanged: boolean): UpdateItem | null {
  const run = agent.setup?.action === "update" ? agent.setup : null;
  // Updating from the click, not only once Rust's run shows: that comes after the run starts and the agent is checked again.
  // Ended well, it still updates until the live check says which version is in use: the card holds the old one till then.
  const checking = !starting && (verifying || (run !== null && !run.running && run.code === 0 && failed === undefined));
  const updating = starting || checking || Boolean(run?.running);
  const error = runFailure(run, agent.label) ?? (agent.outdated ? failed : undefined);
  const updated = done && !agent.outdated;
  if (!updating && !error && !updated && (!agent.outdated || skipped.includes(`${agent.name}@${agent.latest}`))) return null;
  const note = unchanged ? `Updated, but the active CLI${agent.path ? ` at ${agent.path}` : ""} is still on ${versionText(agent) ?? "the older version"}. Check its Location in Settings › Providers.` : undefined;
  const progress = updating
    ? ({ type: "updating", verifying: checking, line: checking ? "Checking updated version…" : (run?.reason ?? undefined) } as const)
    : error
      ? ({ type: "failed", error } as const)
      : updated
        ? ({ type: "updated" } as const)
        : ({ type: "available", note } as const);
  return {
    target: agent.name,
    name: agent.label,
    mark: agent.mark,
    current: versionText(agent) ?? "",
    latest: agent.latest ? `v${agent.latest}` : "",
    action: { type: "run" },
    progress,
    notes: [],
    changelog: agent.changelog ?? null,
  };
}

/** What has an update now (Brigadier's own, the agents'), and what its rows do. The checks run here too, whatever shows: used once, by the foot. */
export function useUpdates() {
  const online = useOnline();
  const { list } = useAgents();
  const setup = useAgentSetup(list, online);
  useEffect(() => {
    if (!online) return;
    let repeat: number | undefined;
    const first = window.setTimeout(() => {
      // Skip the 1-minute recheck if boot's `loadProfile()` already ran a live check recently.
      if (Date.now() - lastAgentCheckAt() > 5 * 60_000) void checkAll(true);
      repeat = window.setInterval(() => void checkAll(), CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(repeat);
    };
  }, [online]);
  const skipped = skippedVersions.use();
  const found = appItem(appUpdate.use(), skipped);
  const now = arrived.use();
  const app = now ? arrivedItem(now) : found;
  const [updated, setUpdated] = useState<readonly string[]>([]);
  // The version each agent's updater ended well for while the CLI in use stayed on an older one.
  const [unchanged, setUnchanged] = useState<Readonly<Record<string, string | null | undefined>>>({});
  const tools = (list ?? []).flatMap((agent) => itemOf(agent, skipped, setup.failed[agent.name], setup.starting[agent.name] === "update", Boolean(setup.verifying[agent.name]), updated.includes(agent.name), Boolean(agent.latest) && unchanged[agent.name] === agent.latest) ?? []);
  const items = [...(app ? [app] : []), ...tools];
  // One that was updating and is now neither there nor outdated went through. Before paint, so the button never starts to leave first.
  const before = useRef(items);
  useLayoutEffect(() => {
    const prev = before.current.filter((item) => item.progress.type === "updating");
    before.current = items;
    const done = prev.map((item) => item.target).filter((name) => !items.some((item) => item.target === name) && list?.some((agent) => agent.name === name && agent.outdated === false));
    // Its updater ended well but the CLI in use is still the older one (another install on PATH, or a custom path).
    const stuck = prev.filter((was) => was.progress.type === "updating" && was.progress.verifying && items.some((item) => item.target === was.target && item.progress.type === "available"));
    if (stuck.length) setUnchanged((all) => ({ ...all, ...Object.fromEntries(stuck.map(({ target }) => [target, list?.find((agent) => agent.name === target)?.latest])) }));
    if (!done.length) return;
    setUpdated((all) => [...all, ...done]);
    setTimeout(() => setUpdated((all) => all.filter((name) => !done.includes(name))), UPDATED_MS);
  });
  const update = (item: UpdateItem): Promise<boolean> => {
    if (item.target === "app") {
      if (item.action.type === "download") window.brigadier?.downloadUpdate();
      else {
        localStorage.setItem(RESTARTED, item.latest.slice(1));
        restarting.set(true);
        window.brigadier?.restartToUpdate();
      }
      return Promise.resolve(true);
    }
    setUnchanged(({ [item.target]: _, ...rest }) => rest);
    const agent = list?.find((each) => each.name === item.target);
    return agent ? setup.begin(agent, "update") : Promise.resolve(false);
  };
  const cancel = (item: UpdateItem) => {
    if (item.target === "app") {
      window.brigadier?.cancelUpdateDownload();
      return;
    }
    void setup.close(item.target);
  };
  const skip = (item: UpdateItem) => {
    const agent = list?.find((each) => each.name === item.target);
    // Keep only the latest skipped version per target so localStorage never grows unbounded.
    const replaceSkip = (prefix: string, entry: string) => {
      const next = [...skippedVersions.get().filter((each) => !each.startsWith(`${prefix}@`)), entry];
      localStorage.setItem(SKIPPED, JSON.stringify(next));
      skippedVersions.set(next);
    };
    if (item.target === "app") {
      replaceSkip("app", `app@${item.latest.slice(1)}`);
    } else if (agent) {
      setUnchanged(({ [item.target]: _, ...rest }) => rest);
      if (item.progress.type === "failed") void setup.close(item.target);
      replaceSkip(agent.name, `${agent.name}@${agent.latest}`);
    }
  };
  return { app, tools, restarting: restarting.use(), update, cancel, skip, /** The new version has been said. */ seen: () => arrived.set(null) };
}

export type Updates = ReturnType<typeof useUpdates>;
