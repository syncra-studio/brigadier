import { Tabs } from "@base-ui/react/tabs";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { ProgressLine } from "../components/progress-line";
import { spacingPx } from "../components/tooltip";
import { ArrowRotateCw, Check, DownloadSimple, Spinner } from "../icons";
import { BrigadierMark } from "../onboarding/mark";
import { type Agent, type AppUpdate, checkAll, lastAgentCheckAt, store, useAgents } from "../onboarding/api";
import { runFailure, useAgentSetup } from "../onboarding/agents";
import { versionText } from "../accounts/parts";
import { useOnline } from "../daemon";

/*
 * The update pill at the Library strip's foot [D57]: one, whatever kinds of update
 * there are; a click opens its menu, one update at a time under a tab each [D41]. It holds the agents whose own updater has a newer version, as Rust found it: checked a minute
 * after launch and every six hours, as the old app did; Update runs the agent's own, as its page's does. Brigadier's own
 * shows once main finds it: Download fetches it, its bytes and speed counted, then "Restart to update", which waits while an agent uses the computer or waits in line for it (app/main/update.ts) [D2003, D1].
 */

type UpdateItem = {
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

/** `pixels`: the size its class draws it at, for Brigadier's small cut: the master blurs to a blob this small. */
const Glyph = ({ item, className, pixels }: { item: UpdateItem; className: string; pixels: number }) =>
  item.target === "app" ? <BrigadierMark aria-hidden pixels={pixels} className={className} /> : <ProviderMark mark={item.mark} className={className} />;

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
  if (items.some((item) => item.action.type === "restart")) return items.some((item) => item.action.type === "restart" && item.action.waiting) ? "Restart to update once computer use ends" : "Restart to update";
  return `${names} ${items.length > 1 ? "updates" : "update"} available`;
}

/** What has an update, by its mark: three at most, or two and how many more. */
function Marks({ items, column }: { items: readonly UpdateItem[]; column: boolean }) {
  const count = items.length;
  return (
    <span className={cx("flex shrink-0 items-center gap-1 text-foreground", column && "flex-col")}>
      {items.slice(0, count > 3 ? 2 : 3).map((item) => (
        <Glyph key={item.target} item={item} pixels={14} className="size-icon-sm shrink-0" />
      ))}
      {count > 3 && <span className="text-2xs font-medium tabular-nums">+{count - 2}</span>}
    </span>
  );
}

export const MB = 1_000_000;

/** At the bar's end: "41% · 61 / 148 MB · 6.8 MB/s". */
export const transfer = (done: number, total: number, speed = 0) => `${percentOf(done, total)}% · ${Math.round(done / MB)} / ${Math.round(total / MB)} MB · ${(speed / MB).toFixed(1)} MB/s`;

/** Whole percent done, never 100 while bytes still move. */
const percentOf = (done: number, total: number) => Math.min(99, Math.floor((done / total) * 100));

/** The share a download has, while its bytes move: none for an agent's run or once all are in. */
function counting(item: UpdateItem) {
  const { progress } = item;
  return progress.type === "updating" && progress.total && progress.transferred !== undefined && progress.transferred < progress.total ? percentOf(progress.transferred, progress.total) : null;
}

/** The bar's line: "Downloading · 13 s left", once the speed tells. */
function stage(done: number, total: number, speed = 0) {
  if (speed <= 0) return "Downloading";
  const left = Math.ceil((total - done) / speed);
  return `Downloading · ${left < 60 ? `${left} s` : `${Math.ceil(left / 60)} min`} left`;
}

/** A tab's state, as a dot after its name: red when it failed, pulsing while it goes, lit once it's in or ready to restart. */
function tabDot(item: UpdateItem) {
  if (item.progress.type === "failed") return "bg-destructive";
  if (item.progress.type === "updating") return "bg-progress animate-pulse motion-reduce:animate-none";
  if (item.progress.type === "updated" || item.action.type === "restart") return "bg-foreground";
  return null;
}

/** One update, the menu's open tab: its mark, name and versions, What's new, its download or run, then Skip and its action. */
function UpdatePane({ item, onUpdate, onCancel, onSkip }: { item: UpdateItem; onUpdate: () => void; onCancel: () => void; onSkip: () => void }) {
  const { progress, action } = item;
  const app = item.target === "app";
  const counted = progress.type === "updating" && progress.total && progress.transferred !== undefined && progress.transferred < progress.total ? progress : null;
  const pressable = progress.type === "available" || progress.type === "failed";
  return (
    <div className="flex min-h-0 flex-col gap-3 p-3">
      <div className="flex items-center gap-2.5">
        <Glyph item={item} pixels={20} className="size-icon-lg shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{item.name}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{progress.type === "updated" ? `Updated to ${item.current}` : `${item.current} → ${item.latest}`}</span>
        </div>
        {progress.type === "updated" ? (
          <Check aria-label="Updated" className="size-icon-sm shrink-0 text-muted-foreground" />
        ) : (
          // With notes, their Read in full opens the same page.
          item.changelog &&
          item.notes.length === 0 && (
            <a href={item.changelog} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-medium text-link hover:underline">
              What's new
            </a>
          )
        )}
      </div>
      {/* Three lines of the notes, then the release notes page for the rest. */}
      {item.notes.length > 0 && progress.type !== "updated" && (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">What's new in {item.latest}</span>
          <ul className="line-clamp-3 list-disc ps-4 text-xs text-foreground">
            {item.notes.map((line, i) => (
              <li key={`${i}:${line}`}>{line}</li>
            ))}
          </ul>
          {item.changelog && (
            <a href={item.changelog} target="_blank" rel="noreferrer" className="self-start text-xs font-medium text-link hover:underline">
              Read in full
            </a>
          )}
        </div>
      )}
      {counted ? (
        <ProgressLine title={stage(counted.transferred ?? 0, counted.total ?? 0, counted.speed)} done={counted.transferred ?? 0} total={counted.total ?? 0} meta={transfer(counted.transferred ?? 0, counted.total ?? 0, counted.speed)} />
      ) : (
        progress.type === "updating" && (
          // A cached download, Squirrel.Mac unpacking it after 100%, and an agent's own updater count no bytes.
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Spinner aria-hidden className="size-icon-sm shrink-0 animate-spin motion-reduce:animate-none" />
            <span className="truncate">{app ? "Getting the update ready…" : progress.line || "Updating…"}</span>
          </span>
        )
      )}
      {progress.type === "failed" && (
        <div role="alert">
          <ErrorLine error={progress.error} />
        </div>
      )}
      {progress.type === "available" && progress.note && <span className="text-xs wrap-anywhere text-muted-foreground">{progress.note}</span>}
      {/* A restart that failed still says why its Try again waits. */}
      {action.type === "restart" && action.waiting && <span className="text-xs text-muted-foreground">Waits until no agent is using your computer or waiting for it.</span>}
      {action.type === "restart" && !action.waiting && progress.type !== "failed" && (
        <span className="text-xs text-muted-foreground">Downloaded. Your chats keep working while Brigadier restarts.</span>
      )}
      {!app && (progress.type === "updating" || progress.type === "updated") && <span className="text-xs text-muted-foreground">Chats already running keep the version they started with.</span>}
      {progress.type === "updating" && (
        <div className="flex items-center justify-end">
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
      {pressable && (
        <div className="flex items-center justify-end gap-1.5">
          {/* Once downloaded, there is nothing left to skip. */}
          {action.type !== "restart" && (
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={onSkip}>
              Skip this version
            </Button>
          )}
          <Button size="sm" variant="default" disabled={action.type === "restart" && action.waiting} onClick={onUpdate}>
            {progress.type === "failed" ? "Try again" : action.type === "restart" ? "Restart to update" : action.type === "download" ? "Download" : "Update"}
            {action.type === "download" && progress.type === "available" && item.size !== undefined && <span className="font-normal opacity-70 tabular-nums">{Math.round(item.size / MB)} MB</span>}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Something has an update not skipped: the Library button's dot, with the Library closed. */
export function useUpdatesWaiting() {
  const skipped = skippedVersions.use();
  const { list } = useAgents();
  return appItem(appUpdate.use(), skipped) !== null || (list ?? []).some((agent) => agent.outdated && !skipped.includes(`${agent.name}@${agent.latest}`));
}

// Ref-counted singleton timer so dual-mounted expanded/rail `UpdatesRow` instances never double-poll.
let updateWatchers = 0;
let firstTimer: number | undefined;
let repeatTimer: number | undefined;

/** The foot's one update pill, there only while something has a newer version: an outlined chip of what it does and the marks, standing up in the Library strip. */
export function UpdatesRow() {
  const online = useOnline();
  const { list } = useAgents();
  const setup = useAgentSetup(list, online);
  // Beside the Library strip's foot, as the old strip's [D56].
  const placement = { side: "right", align: "end", sideOffset: () => spacingPx() * 3 } as const;
  const skipped = skippedVersions.use();
  const app = appItem(appUpdate.use(), skipped);
  useEffect(() => {
    if (!online) return;
    if (++updateWatchers === 1) {
      firstTimer = window.setTimeout(() => {
        // Skip the 1-minute recheck if boot's `loadProfile()` already ran a live check recently.
        if (Date.now() - lastAgentCheckAt() > 5 * 60_000) void checkAll(true);
        repeatTimer = window.setInterval(() => void checkAll(), CHECK_EVERY_MS);
      }, FIRST_CHECK_MS);
    }
    return () => {
      if (--updateWatchers === 0) {
        clearTimeout(firstTimer);
        clearInterval(repeatTimer);
        firstTimer = undefined;
        repeatTimer = undefined;
      }
    };
  }, [online]);
  const [updated, setUpdated] = useState<readonly string[]>([]);
  // The version each agent's updater ended well for while the CLI in use stayed on an older one.
  const [unchanged, setUnchanged] = useState<Readonly<Record<string, string | null | undefined>>>({});
  const items = [...(app ? [app] : []), ...(list ?? []).flatMap((agent) => itemOf(agent, skipped, setup.failed[agent.name], setup.starting[agent.name] === "update", Boolean(setup.verifying[agent.name]), updated.includes(agent.name), Boolean(agent.latest) && unchanged[agent.name] === agent.latest) ?? [])];
  // One that was updating and is now neither there nor outdated went through. Before paint, so the pill never starts to leave first.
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
      else window.brigadier?.restartToUpdate();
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
  const [open, setOpen] = useState(false);
  // Kept while the chip leaves, so it doesn't empty as it shrinks.
  const lastRef = useRef(items);
  if (items.length > 0) lastRef.current = items;
  const shown = items.length > 0 ? items : lastRef.current;
  const busy = shown.some((item) => item.progress.type === "updating");
  // The download's percent, beside the spinner while its bytes move.
  const percent = shown.map(counting).find((each) => each !== null) ?? null;
  const finished = shown.length > 0 && shown.every((item) => item.progress.type === "updated");
  // Brigadier ready to restart shows at once, whatever the agents' updates wait on.
  const restart = shown.some((item) => item.action.type === "restart");
  const empty = items.length === 0;
  // The list closes once its last row has shrunk away.
  useEffect(() => {
    if (!empty || !open) return;
    const timer = setTimeout(() => setOpen(false), ITEM_MS);
    return () => clearTimeout(timer);
  }, [empty, open]);
  // The menu's open tab: the one picked, else the first; only one still there, so a skipped one's buttons are gone at once.
  const [chosen, setChosen] = useState<string | null>(null);
  const current = items.find((item) => item.target === chosen) ?? items[0];
  // Each one not started yet, through its own button's action: Brigadier's download, an agent's own updater.
  const waiting = items.filter((item) => item.progress.type === "available" && item.action.type !== "restart");
  return (
    <BarItem show={!empty || open} axis="y">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<TooltipIconButton look="chip" side={placement.side} tooltip={percent === null ? rowLabel(shown) : `${rowLabel(shown)} · ${percent}%`} className="mb-1 w-8 flex-col py-2" />}
        >
          {busy ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : finished ? <Check aria-hidden /> : restart ? <ArrowRotateCw aria-hidden /> : <DownloadSimple aria-hidden />}
          {percent !== null && <span className="text-2xs font-medium tabular-nums">{percent}%</span>}
          <Marks items={shown} column />
        </PopoverTrigger>
        {/* One update at a time, a tab each along the top wearing its state [D1]. */}
        <PopoverContent {...placement} padded={false} className="flex max-h-available w-96 max-w-available flex-col">
          <Tabs.Root value={current?.target ?? null} onValueChange={(value) => setChosen(String(value))} className="flex min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-1 border-b border-divider p-1.5">
            <Tabs.List activateOnFocus aria-label="Updates" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {shown.map((item) => {
                const dot = tabDot(item);
                return (
                  <BarItem key={item.target} show={items.includes(item)}>
                    <Tabs.Tab
                      value={item.target}
                      className="relative flex h-control-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-capsule px-2.5 text-xs text-muted-foreground outline-none not-data-active:hover:bg-fill-subtle data-active:bg-fill data-active:text-foreground"
                    >
                      <Glyph item={item} pixels={14} className="size-icon-sm shrink-0" />
                      <span className="truncate">{item.name}</span>
                      {dot && <span aria-hidden className={cx("size-1.5 shrink-0 rounded-capsule", dot)} />}
                    </Tabs.Tab>
                  </BarItem>
                );
              })}
            </Tabs.List>
            {waiting.length > 1 && (
              <Button size="sm" variant="ghost" className="shrink-0 rounded-capsule text-xs text-muted-foreground" onClick={() => waiting.forEach((item) => void update(item))}>
                Update all
              </Button>
            )}
            </div>
            {current && (
              <Tabs.Panel value={current.target} className="flex min-h-0 flex-col outline-none">
                <UpdatePane key={current.target} item={current} onUpdate={() => void update(current)} onCancel={() => cancel(current)} onSkip={() => skip(current)} />
              </Tabs.Panel>
            )}
          </Tabs.Root>
        </PopoverContent>
      </Popover>
    </BarItem>
  );
}

