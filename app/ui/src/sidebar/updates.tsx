import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { UsageBar } from "../components/usage-bar";
import { ArrowRotateCw, Check, DownloadSimple, Spinner } from "../icons";
import { BrigadierMark } from "../onboarding/mark";
import { type Agent, type AppUpdate, checkAll, lastAgentCheckAt, store, useAgents } from "../onboarding/api";
import { runFailure, useAgentSetup } from "../onboarding/agents";
import { versionText } from "../accounts/parts";
import { useOnline } from "../daemon";
import { MB } from "../settings/general";
import { Line, MENU, SettingsLink } from "./foot-menus";

/*
 * Updates, a compact pill or two gliding up centred above the sidebar's foot while something has one: the agents whose
 * own updater has a newer version, as Rust found it, and Brigadier's own. Each one's menu has a row per update.
 * The agents are checked a minute after launch and every six hours, as the old app did; Update runs the agent's own, as
 * its page's does. Brigadier's own shows once main finds it: Download fetches it, its bytes counted, then Restart, which
 * waits while an agent uses the computer or waits in line for it (app/main/update.ts) [D2003, D1].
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

/** How long an item takes to grow in or shrink away, and how long the floating bar glides (--duration-fold). */
const ITEM_MS = 200;
const FLOAT_MS = 300;

/** Something only sometimes there: it grows and fades in, and shrinks and fades out, so its neighbours glide. */
function BarItem({ show, children }: { show: boolean; children: ReactNode }) {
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
    <div inert={!show} aria-hidden={!show || undefined} data-open={(show && (opened || instant)) || undefined} className="bar-item shrink-0 motion-reduce:transition-none">
      <div className="flex min-w-0 items-center overflow-hidden">{children}</div>
    </div>
  );
}

/** `pixels`: the size its class draws it at, for Brigadier's small cut: the master blurs to a blob this small. */
const Glyph = ({ item, className, pixels }: { item: UpdateItem; className: string; pixels: number }) =>
  item.target === "app" ? <BrigadierMark aria-hidden pixels={pixels} className={cx(className, "text-foreground")} /> : <ProviderMark mark={item.mark} className={className} />;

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
  const app = appItem(appUpdate.use(), skipped);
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
  return { app, tools, update, cancel, skip };
}

type Updates = ReturnType<typeof useUpdates>;

/** An update pill: one height, corner, fill and type; an icon then a short value; its tip above. */
function Pill({ tip, open, kind, lit, tone: ink, className, children, ...props }: { tip: string; open: boolean; kind: string; lit?: boolean; tone?: string; className?: string; children: ReactNode } & Record<string, unknown>) {
  return (
    <Tooltip disabled={open}>
      <TooltipTrigger render={<PopoverTrigger render={<button type="button" aria-label={tip} data-kind={kind} data-lit={lit || undefined} className={cx("sidebar-update-pill focus-visible:focus-ring", ink, className)} {...props} />} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

const Value = ({ children }: { children: ReactNode }) => <span className="sidebar-update-value">{children}</span>;

/** Compact update pills gliding up centred above the foot row while an update waits. */
export function UpdatePills({ updates }: { updates: Updates }) {
  const waiting = updates.app !== null || updates.tools.length > 0;
  const last = useRef(updates);
  if (waiting) last.current = updates;
  const [kept, setKept] = useState(waiting);
  useEffect(() => {
    if (waiting) return setKept(true);
    const timer = setTimeout(() => setKept(false), FLOAT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const instant = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!waiting && (!kept || instant)) return null;
  const { app, tools } = waiting ? updates : last.current;
  return (
    <div className="sidebar-updates-float" data-leaving={!waiting || undefined} inert={!waiting}>
      <UpdatePill items={tools} updates={updates} kind="tools" leaving={!waiting} />
      <UpdatePill items={app ? [app] : []} updates={updates} kind="app" leaving={!waiting} />
    </div>
  );
}

/** One update pill, there only while something waits: the download mark and what waits (agents' marks, or Brigadier's). */
function UpdatePill({ items, updates, kind, leaving }: { items: UpdateItem[]; updates: Updates; kind: "tools" | "app"; leaving: boolean }) {
  const [open, setOpen] = useState(false);
  // Kept while it leaves, so it doesn't empty as it goes.
  const last = useRef(items);
  if (items.length > 0) last.current = items;
  const shown = items.length > 0 ? items : last.current;
  const empty = items.length === 0;
  useEffect(() => {
    if ((empty || leaving) && open) setOpen(false);
  }, [empty, leaving, open]);
  if (shown.length === 0) return null;
  const busy = shown.some((item) => item.progress.type === "updating");
  const failed = shown.some((item) => item.progress.type === "failed");
  const restart = shown.some((item) => item.action.type === "restart");
  const percent = shown.map((item) => (item.progress.type === "updating" && item.progress.percent !== undefined && item.progress.percent < 100 ? Math.floor(item.progress.percent) : null)).find((each) => each !== null) ?? null;
  const tip = kind === "app" ? appTip(shown[0]!, percent) : toolsTip(shown);
  const lead = busy ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : restart ? <ArrowRotateCw aria-hidden /> : <DownloadSimple aria-hidden />;
  return (
    <BarItem show={!empty}>
      <Popover open={open} onOpenChange={setOpen}>
        <Pill kind={kind} open={open} tip={tip} aria-busy={busy || undefined} lit={restart} tone={failed ? "text-destructive" : undefined}>
          {lead}
          {kind === "tools" && (
            <Value>
              <span className="sidebar-update-marks">
                {shown.slice(0, 2).map((item) => (
                  <Glyph key={item.target} item={item} pixels={12} className="size-3 shrink-0" />
                ))}
                {shown.length > 2 && <span className="ms-1">+{shown.length - 2}</span>}
              </span>
            </Value>
          )}
          {kind === "app" && (busy && percent !== null ? <Value>{percent}%</Value> : <Glyph item={shown[0]!} pixels={12} className="size-3 shrink-0" />)}
        </Pill>
        <PopoverContent side="top" align="start" padded={false} className={MENU}>
          <UpdatesMenu items={shown} live={items} updates={updates} close={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    </BarItem>
  );
}

/** "Brigadier v0.49.0 ready to download · 148 MB", "Downloading Brigadier v0.49.0 · 40%", "… downloaded · restart to update". */
function appTip(item: UpdateItem, percent: number | null) {
  const name = `Brigadier ${item.latest}`;
  if (item.progress.type === "failed") return `${name} didn't ${item.action.type === "restart" ? "install" : "download"}`;
  if (item.progress.type === "updating") return `Downloading ${name}${percent !== null ? ` · ${percent}%` : ""}`;
  if (item.action.type === "restart") return `${name} downloaded · restart to update`;
  return `${name} ready to download${item.size ? ` · ${Math.round(item.size / MB)} MB` : ""}`;
}

/** "Nova v2.5.0 and Quill v0.63.2 ready to update", or what is happening to them. */
function toolsTip(items: readonly UpdateItem[]) {
  const join = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? ""));
  const failed = items.filter((item) => item.progress.type === "failed");
  if (items.some((item) => item.progress.type === "updating")) return rowLabel(items);
  if (failed.length) return `${join(failed.map((item) => item.name))} didn't update`;
  if (items.every((item) => item.progress.type === "updated")) return `${join(items.map((item) => `${item.name} ${item.current}`))} updated`;
  return `${join(items.map((item) => `${item.name} ${item.latest}`))} ready to update`;
}

function UpdatesMenu({ items, live, updates, close }: { items: UpdateItem[]; live: UpdateItem[]; updates: Updates; close: () => void }) {
  const waiting = live.filter((item) => item.progress.type === "available" && item.action.type !== "restart");
  return (
    <>
      <div className="flex flex-col">
        {items.map((item) => (
          <BarItem key={item.target} show={live.includes(item)}>
            <UpdateRow item={item} onUpdate={() => void updates.update(item)} onCancel={() => updates.cancel(item)} onSkip={() => updates.skip(item)} />
          </BarItem>
        ))}
      </div>
      {waiting.length > 1 && (
        <>
          <Line />
          <div className="flex items-center gap-2 px-2 py-1">
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">{waiting.length} updates waiting</span>
            <Button size="xs" variant="soft" onClick={() => waiting.forEach((item) => void updates.update(item))}>
              Update all
            </Button>
          </div>
        </>
      )}
      <Line />
      <SettingsLink label="Update settings" route="general" close={close} />
    </>
  );
}

/** What the row's second line says: the versions, else what it is doing, in plain words. */
function stateLine(item: UpdateItem) {
  const { progress, action } = item;
  if (progress.type === "updated") return `Updated to ${item.current}`;
  if (action.type === "restart" && action.waiting) return "Restarts after computer use";
  if (progress.type === "failed") return `${item.current} → ${item.latest} · didn't update`;
  if (progress.type === "updating") {
    if (progress.total && progress.transferred !== undefined && progress.transferred < progress.total) {
      const left = progress.speed ? Math.ceil((progress.total - progress.transferred) / progress.speed) : null;
      const time = left === null ? "" : left < 60 ? ` · ${left} s left` : ` · ${Math.ceil(left / 60)} min left`;
      return `${Math.round(progress.transferred / MB)} of ${Math.round(progress.total / MB)} MB${time}`;
    }
    return item.target === "app" ? "Getting the update ready…" : progress.line || `Updating to ${item.latest}…`;
  }
  if (action.type === "restart") return `${item.latest} is ready · restart to finish`;
  return `${item.current} → ${item.latest}${item.size !== undefined ? ` · ${Math.round(item.size / MB)} MB` : ""}`;
}

/** One thing with an update: its mark and name, from which version to which, one clear action; progress and failure in the row. */
function UpdateRow({ item, onUpdate, onCancel, onSkip }: { item: UpdateItem; onUpdate: () => void; onCancel: () => void; onSkip: () => void }) {
  const { progress, action } = item;
  const pressable = progress.type === "available" || progress.type === "failed";
  const share = progress.type === "updating" && progress.total && progress.transferred !== undefined ? (progress.transferred / progress.total) * 100 : null;
  const label = progress.type === "failed" ? "Try again" : action.type === "restart" ? "Restart" : action.type === "download" ? "Download" : "Update";
  const skip = pressable && action.type !== "restart";
  return (
    <div className="flex w-full flex-col gap-1 px-2 py-1.5">
      <div className="flex items-center gap-2">
        <Glyph item={item} pixels={16} className="size-icon-md shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-label">{item.name}</span>
          <span className={cx("truncate text-2xs tabular-nums", progress.type === "failed" ? "text-destructive" : "text-muted-foreground")}>{stateLine(item)}</span>
        </span>
        {progress.type === "updated" && <Check aria-label="Updated" className="size-icon-sm shrink-0 text-muted-foreground" />}
        {progress.type === "updating" && share === null && <Spinner aria-hidden className="size-icon-xs shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
        {progress.type === "updating" && (
          <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {pressable && (
          <Button size="xs" variant={action.type === "restart" ? "default" : "soft"} disabled={action.type === "restart" && action.waiting} onClick={onUpdate}>
            {label}
          </Button>
        )}
      </div>
      {share !== null && (
        <div className="ps-6">
          <UsageBar value={share} fill="bg-progress" label={`${item.name} download`} className="w-full" />
        </div>
      )}
      {progress.type === "failed" && (
        <div role="alert" className="ps-6">
          <ErrorLine error={progress.error} />
        </div>
      )}
      {progress.type === "available" && progress.note && <span className="ps-6 text-2xs text-muted-foreground">{progress.note}</span>}
      {(item.changelog || skip) && progress.type !== "updated" && progress.type !== "updating" && (
        <span className="flex items-center gap-1.5 ps-6 text-2xs text-muted-foreground">
          {item.changelog && (
            <a href={item.changelog} target="_blank" rel="noreferrer" className="font-medium text-link hover:underline">
              What's new
            </a>
          )}
          {skip && (
            <>
              {item.changelog && <span aria-hidden>·</span>}
              <button type="button" onClick={onSkip} className="cursor-pointer hover:text-foreground hover:underline focus-visible:focus-ring">
                Skip this version
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
