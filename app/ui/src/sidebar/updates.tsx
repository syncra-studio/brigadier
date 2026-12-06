import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { ArrowRotateCw, Check, DownloadSimple, Spinner, X } from "../icons";
import { BrigadierMark } from "../onboarding/mark";
import { type Agent, type AppUpdate, checkAll, store, useAgents } from "../onboarding/api";
import { runFailure, useAgentSetup } from "../onboarding/agents";
import { versionText } from "../accounts/parts";
import { useDaemon } from "../daemon";
import { useFootPlacement } from "./foot";

/*
 * The update pill at the foot, after Usage in the row and above it in the strip [D57]: one, whatever kinds of update
 * there are, and what to update is chosen in its list [D41]. It holds the agents whose own updater has a newer version, as Rust found it: checked a minute
 * after launch and every six hours, as the old app did; Update runs the agent's own, as its page's does. Brigadier's own
 * shows once main finds it: Download fetches it, then "Restart to update", which waits while an agent uses the computer or waits in line for it (app/main/update.ts) [D2003, D1].
 */

type UpdateItem = {
  /** "app" for Brigadier, or the agent's id. */
  target: string;
  name: string;
  /** The agent's provider mark. */
  mark: string | null;
  current: string;
  latest: string;
  action: { type: "run" } | { type: "download" } | { type: "restart"; waiting: boolean } | { type: "manual"; command: string };
  progress: { type: "available" } | { type: "updating"; percent?: number } | { type: "updated" } | { type: "failed"; error: string };
};

/** The old app's: the agents are checked a minute after launch, then this often. */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** Skipped versions (`name@version`), this window's own choice, kept across launches as the old app kept them; one list for the row's pill and the strip's. */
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

/** Brigadier's own update, as main has it: told on each change, and asked once in case it came first. */
const appUpdate = store<AppUpdate>(null);
let heardApp = false;
window.brigadier?.onAppUpdate((update) => {
  heardApp = true;
  appUpdate.set(update);
});
void window.brigadier?.appUpdate().then((update) => heardApp || appUpdate.set(update));

/** Brigadier's update as a row, unless that version was skipped: Download, its download, then Restart [D1]. */
function appItem(update: AppUpdate, skipped: readonly string[]): UpdateItem | null {
  if (!update || skipped.includes(`app@${update.version}`)) return null;
  const action = update.state === "ready" ? ({ type: "restart", waiting: update.waiting } as const) : ({ type: "download" } as const);
  const progress = update.state === "downloading" ? ({ type: "updating", percent: update.percent } as const) : update.error ? ({ type: "failed", error: update.error } as const) : ({ type: "available" } as const);
  return { target: "app", name: "Brigadier", mark: null, current: `v${update.current}`, latest: `v${update.version}`, action, progress };
}

/** How long an update that went through shows its check before it leaves. */
const UPDATED_MS = 2000;

/** An agent's update as a row: one newer than it, its run while it goes, its check a moment once it went through, or why it failed until tried again or closed. */
function itemOf(agent: Agent, skipped: readonly string[], failed: string | undefined, starting: boolean, done: boolean): UpdateItem | null {
  const run = agent.setup?.action === "update" ? agent.setup : null;
  // Updating from the click, not only once Rust's run shows: that comes after the run starts and the agent is checked again.
  const updating = starting || Boolean(run?.running);
  const error = runFailure(run, agent.label) ?? (agent.outdated ? failed : undefined);
  const updated = done && !agent.outdated;
  if (!updating && !error && !updated && (!agent.outdated || skipped.includes(`${agent.name}@${agent.latest}`))) return null;
  const progress = updating ? ({ type: "updating" } as const) : error ? ({ type: "failed", error } as const) : ({ type: updated ? "updated" : "available" } as const);
  return { target: agent.name, name: agent.label, mark: agent.mark, current: versionText(agent) ?? "", latest: agent.latest ? `v${agent.latest}` : "", action: { type: "run" }, progress };
}

/** How long an item takes to grow in or shrink away. */
const ITEM_MS = 200;

/** Something only sometimes there: it grows and fades in, and shrinks and fades out, so its neighbours glide. */
function BarItem({ show, axis = "x", children }: { show: boolean; axis?: "x" | "y"; children: ReactNode }) {
  const [kept, setKept] = useState(show);
  const [opened, setOpened] = useState(show);
  useEffect(() => {
    if (show) {
      const open = () => {
        setKept(true);
        setOpened(true);
      };
      // Laid out closed first, so the opening has somewhere to start from. Frames stop while the window is hidden, so a timer opens it too.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(open);
      });
      const timer = setTimeout(open, ITEM_MS / 4);
      return () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      };
    }
    const timer = setTimeout(() => {
      setKept(false);
      setOpened(false);
    }, ITEM_MS);
    return () => clearTimeout(timer);
  }, [show]);
  const instant = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!show && (!kept || instant)) return null;
  return (
    <div inert={!show} aria-hidden={!show || undefined} data-axis={axis} data-open={(show && (opened || instant)) || undefined} className="bar-item shrink-0 motion-reduce:transition-none">
      <div className={cx("flex overflow-hidden", axis === "x" ? "min-w-0 items-center" : "min-h-0 flex-col")}>{children}</div>
    </div>
  );
}

/** `pixels`: the size its class draws it at, for Brigadier's small cut under 2x. */
const Glyph = ({ item, className, pixels }: { item: UpdateItem; className: string; pixels: number }) =>
  item.target === "app" ? <BrigadierMark aria-hidden under2x={pixels} className={className} /> : <ProviderMark mark={item.mark} className={className} />;

/** "Codex update available", "Brigadier and Codex updates available", "Updating Codex". */
function rowLabel(items: readonly UpdateItem[]) {
  const join = (some: readonly UpdateItem[]) => {
    const all = some.map((item) => item.name);
    return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? "");
  };
  const names = join(items);
  const updating = items.filter((item) => item.progress.type === "updating");
  if (updating.length) return `Updating ${join(updating)}`;
  if (items.every((item) => item.progress.type === "updated")) return `${names} updated`;
  if (items.every((item) => item.action.type === "restart")) return items.some((item) => item.action.type === "restart" && item.action.waiting) ? "Restart to update once computer use ends" : "Restart to update";
  return `${names} ${items.length > 1 ? "updates" : "update"} available`;
}

/** What has an update, by its mark: three at most, or two in a narrow foot, the last place then saying how many more. */
function Marks({ items, column }: { items: readonly UpdateItem[]; column: boolean }) {
  const count = items.length;
  return (
    <span className={cx("flex shrink-0 items-center gap-1 text-foreground foot-narrow:gap-0.5", column && "flex-col")}>
      {items.slice(0, count > 3 ? 2 : 3).map((item, at) => (
        <Glyph key={item.target} item={item} pixels={14} className={cx("size-icon-sm shrink-0", count > 2 && at > 0 && "foot-narrow:hidden")} />
      ))}
      {count > 3 && <span className="text-2xs font-medium tabular-nums foot-narrow:hidden">+{count - 2}</span>}
      {count > 2 && <span className="hidden text-2xs font-medium tabular-nums foot-narrow:inline">+{count - 1}</span>}
    </span>
  );
}

/** One update in the list: its mark, name and versions, then Update or Download, its progress or its check, and Skip. */
function UpdateRow({ item, onUpdate, onSkip }: { item: UpdateItem; onUpdate: () => void; onSkip: () => void }) {
  const { progress, action } = item;
  return (
    <div className="flex flex-col gap-1.5 px-1.5 py-1.5">
      <div className="flex items-center gap-2.5">
        <Glyph item={item} pixels={16} className="size-icon-md shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{item.name}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{progress.type === "updated" ? `Updated to ${item.current}` : `${item.current} → ${item.latest}`}</span>
        </div>
        {progress.type === "updating" ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <Spinner className="size-icon-sm animate-spin motion-reduce:animate-none" />
            {/* A percent only while bytes move: a cached download, and Squirrel.Mac unpacking it after 100%, spin without one. */}
            Updating…{progress.percent !== undefined && progress.percent < 100 && ` ${Math.floor(progress.percent)}%`}
          </span>
        ) : progress.type === "updated" ? (
          <Check aria-label="Updated" className="size-icon-sm shrink-0 text-muted-foreground" />
        ) : (
          <>
            {action.type !== "manual" && (
              <Button size="sm" variant="outline" disabled={action.type === "restart" && action.waiting} onClick={onUpdate}>
                {progress.type === "failed" ? "Try again" : action.type === "restart" ? "Restart" : action.type === "download" ? "Download" : "Update"}
              </Button>
            )}
            <TooltipIconButton tooltip="Skip this version" side="top" aria-label={`Skip ${item.name} ${item.latest}`} onClick={onSkip}>
              <X />
            </TooltipIconButton>
          </>
        )}
      </div>
      {action.type === "manual" && progress.type === "available" && (
        <div className="flex flex-col gap-1 ps-7">
          <span className="text-xs text-muted-foreground">Run this in a terminal to update:</span>
          <div className="flex items-center gap-1 rounded-sm bg-setup-raised ps-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{action.command}</code>
            <CopyButton text={action.command} tooltip="Copy the command" />
          </div>
        </div>
      )}
      {action.type === "restart" && action.waiting && <span className="ps-7 text-xs text-muted-foreground">Waits until no agent is using your computer or waiting for it.</span>}
      {progress.type === "failed" && (
        <div role="alert" className="ps-7">
          <ErrorLine error={progress.error} />
        </div>
      )}
    </div>
  );
}

/** The foot's one update pill, there only while something has a newer version: an outlined chip of what it does and the marks, lying along the row or standing up in the strip. */
export function UpdatesRow() {
  const online = Boolean(useDaemon().daemon);
  const { list } = useAgents();
  const setup = useAgentSetup(list, online);
  const { row, ...placement } = useFootPlacement();
  const skipped = skippedVersions.use();
  const app = appItem(appUpdate.use(), skipped);
  useEffect(() => {
    if (!online) return;
    let every: number | undefined;
    const first = window.setTimeout(() => {
      void checkAll(true);
      every = window.setInterval(() => void checkAll(), CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [online]);
  const [updated, setUpdated] = useState<readonly string[]>([]);
  const items = [...(app ? [app] : []), ...(list ?? []).flatMap((agent) => itemOf(agent, skipped, setup.failed[agent.name], setup.starting[agent.name] === "update", updated.includes(agent.name)) ?? [])];
  // One that was updating and is now neither there nor outdated went through. Before paint, so the pill never starts to leave first.
  const updating = items.filter((item) => item.progress.type === "updating").map((item) => item.target).join(" ");
  const before = useRef(updating);
  useLayoutEffect(() => {
    const done = before.current.split(" ").filter((name) => !items.some((item) => item.target === name) && list?.some((agent) => agent.name === name && agent.outdated === false));
    before.current = updating;
    if (!done.length) return;
    setUpdated((all) => [...all, ...done]);
    setTimeout(() => setUpdated((all) => all.filter((name) => !done.includes(name))), UPDATED_MS);
    // updating changes when a run starts or ends.
  }, [updating]);
  const update = (item: UpdateItem): Promise<boolean> => {
    if (item.target === "app") {
      if (item.action.type === "download") window.brigadier?.downloadUpdate();
      else window.brigadier?.restartToUpdate();
      return Promise.resolve(true);
    }
    const agent = list?.find((each) => each.name === item.target);
    return agent ? setup.begin(agent, "update") : Promise.resolve(false);
  };
  // What a click on the pill does: when all there is is one update it can start itself (a run, Brigadier's download or restart), it starts at once;
  // anything else (several, a command to copy, a failure to read, a restart that waits) opens the list [D199].
  const direct = items.length === 1 && (items[0].action.type === "run" || items[0].action.type === "download" || (items[0].action.type === "restart" && !items[0].action.waiting)) && items[0].progress.type === "available" ? items[0] : null;
  const skip = (item: UpdateItem) => {
    const agent = list?.find((each) => each.name === item.target);
    // A failed run is closed; an available version is hidden until a newer one comes out.
    if (item.target === "app") {
      const next = [...skippedVersions.get(), `app@${item.latest.slice(1)}`];
      localStorage.setItem(SKIPPED, JSON.stringify(next));
      skippedVersions.set(next);
    } else if (item.progress.type === "failed") void setup.close(item.target);
    else if (agent) {
      const next = [...skippedVersions.get(), `${agent.name}@${agent.latest}`];
      localStorage.setItem(SKIPPED, JSON.stringify(next));
      skippedVersions.set(next);
    }
  };
  const [open, setOpen] = useState(false);
  // Kept while the chip leaves, so it doesn't empty as it shrinks.
  const [last, setLast] = useState(items);
  if (items.length > 0 && JSON.stringify(items) !== JSON.stringify(last)) setLast(items);
  const shown = items.length > 0 ? items : last;
  const busy = shown.some((item) => item.progress.type === "updating");
  const finished = shown.length > 0 && shown.every((item) => item.progress.type === "updated");
  const restart = shown.length > 0 && shown.every((item) => item.action.type === "restart");
  const empty = items.length === 0;
  // The list closes once its last row has shrunk away.
  useEffect(() => {
    if (!empty || !open) return;
    const timer = setTimeout(() => setOpen(false), ITEM_MS);
    return () => clearTimeout(timer);
  }, [empty, open]);
  // Every row an "Update" button could run right now, for "Update all" [D199].
  const runnable = shown.filter((item) => item.target !== "app" && item.action.type !== "manual" && (item.progress.type === "available" || item.progress.type === "failed"));
  return (
    <BarItem show={!empty || open} axis={row ? "x" : "y"}>
      {/* A direct click never opens the list, but one left open on its last update still closes. */}
      <Popover open={open} onOpenChange={(next) => setOpen(next && !direct)}>
        <PopoverTrigger
          render={
            <TooltipIconButton
              look="chip"
              side={placement.side}
              tooltip={direct?.action.type === "run" ? `Update ${direct.name} to ${direct.latest}` : rowLabel(shown)}
              className={row ? "h-7.5 px-2 foot-narrow:gap-1" : "mb-1 w-8 flex-col py-2"}
            />
          }
          onClick={direct ? () => void update(direct).then((started) => !started && setOpen(true)) : undefined}
        >
          {busy ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : finished ? <Check aria-hidden /> : restart ? <ArrowRotateCw aria-hidden /> : <DownloadSimple aria-hidden />}
          <Marks items={shown} column={!row} />
        </PopoverTrigger>
        <PopoverContent {...placement} padded={false} className="flex w-96 max-w-available flex-col p-1.5">
          <BarItem axis="y" show={shown.length > 1}>
            <div className="flex justify-end px-1.5 pt-1 pb-1.5">
              <Button size="sm" variant="secondary" disabled={runnable.length < 2} onClick={() => runnable.forEach((item) => void update(item))}>
                Update all
              </Button>
            </div>
          </BarItem>
          {shown.map((item) => (
            <BarItem key={item.target} axis="y" show={items.includes(item)}>
              <UpdateRow item={item} onUpdate={() => update(item)} onSkip={() => skip(item)} />
            </BarItem>
          ))}
          <BarItem axis="y" show={items.some((item) => item.target !== "app" && item.progress.type !== "available")}>
            <p className="px-1.5 pt-1 pb-1 text-xs text-muted-foreground">Sessions already running keep the version they started with.</p>
          </BarItem>
          <BarItem axis="y" show={items.some((item) => item.target === "app")}>
            <p className="px-1.5 pt-1 pb-1 text-xs text-muted-foreground">Your sessions keep working while Brigadier restarts.</p>
          </BarItem>
        </PopoverContent>
      </Popover>
    </BarItem>
  );
}

