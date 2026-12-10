import { createContext, type ReactNode, useContext, useId, useState } from "react";

import { Badge } from "../components/badge";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { useSidebar } from "../components/sidebar";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { spacingPx } from "../components/tooltip";
import { useDaemon } from "../daemon";
import { lidHint, lidShown, loadLid, seenSlept, setLid, setSetting, useLid, useSettings } from "../settings/api";
import { KEEP_AWAKE } from "../settings/general";
import { openSettings } from "../settings/shell";
import { hhmm } from "../thread/words";
import { BarChart, ChevronRight, Lightbulb, Settings, ThumbMixed } from "../icons";
import { Reload } from "../icons/review";
import { openFeedback } from "../feedback/dialog";
import { keysOf } from "../shortcuts";
import { UpdatesRow } from "./updates";
import { readAccounts, refreshProviders, useAccounts, useNow } from "../accounts/api";
import { agentHref } from "../accounts/providers";
import { Share, resetsCompact, shortAgo, shortWindow, tightestScoped, tone } from "../accounts/usage";
import { usageEntries } from "../../../shared/accounts";
import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { errorText, readAgents, useAgents } from "../onboarding/api";

// Whether the foot lies as the expanded sidebar's row, or stands in the strip [D226].
const FootRow = createContext(false);
/** Archived, the strip's only by list, over the foot's buttons: what `SidebarPanel`'s rail is given goes through the shell's Strip. */
export const FootArchived = createContext<ReactNode>(null);
/** Where a foot menu and its tooltips open: beside the strip [D56], or above the expanded sidebar's row. */
export function useFootPlacement() {
  const row = useContext(FootRow);
  return { row, side: row ? "top" : "right", align: row ? "start" : "end", sideOffset: () => spacingPx() * (row ? 2 : 3) } as const;
}

/**
 * Keeping the computer awake: a light bulb, lit with a dot while it is; on click, how it stands, when to stay awake, and
 * with the lid closed too, as the old app's [D333].
 */
function KeepAwakeMenu() {
  const { rows, lid: hold } = useDaemon();
  const slept = hold?.slept;
  // The same values as Settings › General's rows [D2016].
  const settings = useSettings().value;
  const mode = settings?.awake;
  const lid = useLid();
  const lidId = useId();
  const [error, setError] = useState<string | null>(null);
  const option = KEEP_AWAKE.find((each) => each.value === mode);
  const { row, ...placement } = useFootPlacement();
  // A night holds it whatever the setting, as the daemon does.
  const night = Boolean(rows?.some((row) => row.overnight?.state === "night"));
  const on = night || mode === "always" || (mode !== "off" && Boolean(rows?.some((row) => row.works)));
  const text = on ? `Awake now${settings?.awake_lid && hold?.held ? ", even with the lid closed" : ""}` : mode === "off" ? "The computer sleeps as it normally would" : "No agent is working";
  return (
    <Popover onOpenChange={(open) => (open ? loadLid() : slept && seenSlept(slept.at))}>
      <PopoverTrigger
        render={<TooltipIconButton look="rail" side={placement.side} tooltip={`Keep awake: ${option?.label ?? ""} · ${text}`} dot={on ? "bg-foreground" : undefined} />}
      >
        <Lightbulb className={cx(on && "text-foreground")} />
      </PopoverTrigger>
      <PopoverContent {...placement} padded={false} className="flex w-80 flex-col gap-3 p-3">
        <div className="flex items-start gap-2.5">
          <Lightbulb aria-hidden className={cx("mt-0.5 size-icon-md shrink-0", on ? "text-foreground" : "text-muted-foreground")} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">Keep awake</span>
            <span className={cx("flex items-center gap-1.5 text-xs", on ? "text-foreground" : "text-muted-foreground")}>
              <StateDot {...(on ? { color: "bg-foreground" } : { tone: "off" as const })} />
              {text}
            </span>
            {slept && (
              <span className="text-xs text-muted-foreground">
                Slept at {hhmm(slept.at)}, battery at {slept.percent}%, lid closed
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Segmented
            fill
            label="When to keep the computer awake"
            value={mode ?? "work"}
            options={KEEP_AWAKE}
            disabled={!mode}
            onChange={(value) => {
              setError(null);
              setSetting("awake", value).catch((cause: unknown) => setError(errorText(cause)));
            }}
          />
          <p className="text-xs text-muted-foreground">{option?.hint}</p>
        </div>
        {settings && lidShown(lid.state) && (
          <div className="flex items-start gap-3 border-t border-divider pt-3">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span id={`${lidId}-label`} className="text-sm">
                With the lid closed too
              </span>
              <span id={`${lidId}-hint`} className="min-h-8 text-xs text-muted-foreground">
                {lidHint(settings, lid)}
              </span>
            </span>
            <Switch
              className="mt-0.5"
              aria-labelledby={`${lidId}-label`}
              aria-describedby={`${lidId}-hint`}
              checked={settings.awake_lid}
              disabled={lid.settingUp}
              onCheckedChange={(next) => {
                setError(null);
                setLid(next).catch((cause: unknown) => setError(errorText(cause)));
              }}
            />
          </div>
        )}
        <ErrorLine error={error} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Usage, the old app's [D41]: one structured two-line row per agent, showing its active account's primary limit,
 * secondary windows and reset time without truncation, plus actionable sign-in/limit/unavailable states.
 */
function UsageMenu() {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const accountsState = useAccounts();
  const accounts = accountsState.agents;
  const agents = useAgents().list;
  const now = useNow();
  const entries = usageEntries(accounts ?? [], agents ?? [], now);
  const top = entries.find((entry) => entry.limit);
  const needsAttention = entries.find((entry) => entry.status === "signIn" || entry.status === "unavailable");
  const limited = entries.find((entry) => entry.status === "limited");
  const used = top?.limit?.used ?? 0;
  const alert = used >= 90 || limited ? "destructive" : used >= 80 || needsAttention ? "warning" : null;
  const tooltip = needsAttention
    ? `Usage · ${needsAttention.label} ${needsAttention.status === "signIn" ? "needs sign-in" : "unavailable"}`
    : top?.limit
      ? `Usage · ${top.label}${top.account ? ` (${top.account})` : ""} ${used}% used`
      : "Usage";
  const { row, ...placement } = useFootPlacement();
  const go = (name: string) => {
    setOpen(false);
    window.location.hash = agentHref(name);
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      void readAccounts();
      void readAgents();
    }
  };
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshProviders();
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <TooltipIconButton
            look="rail"
            side={placement.side}
            tooltip={tooltip}
            dot={alert === "destructive" ? "bg-destructive" : alert === "warning" ? "bg-warning" : undefined}
          />
        }
      >
        <BarChart className={alert === "destructive" ? "text-destructive" : alert === "warning" ? "text-warning" : undefined} />
      </PopoverTrigger>
      <PopoverContent {...placement} className="w-96">
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <span className="font-mono text-2xs font-medium tracking-wide text-muted-foreground uppercase">Usage</span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Refresh usage"
              disabled={refreshing || accountsState.loading}
              onClick={() => void refresh()}
              className="text-muted-foreground"
            >
              <Reload aria-hidden className={cx((refreshing || accountsState.loading) && "animate-spin motion-reduce:animate-none")} />
            </Button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openSettings("providers");
              }}
              className="flex cursor-pointer items-center gap-1 text-xs font-medium text-link hover:underline"
            >
              Providers
              <ChevronRight className="size-icon-xs" />
            </button>
          </div>
        </div>
        {accounts === undefined ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">Loading usage…</p>
        ) : entries.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">No agent has reported usage yet.</p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {entries.map((entry) => {
              const { name, label, mark, limit, limits = [], account, status, limitedUntil } = entry;
              if (status === "signIn" || status === "unavailable") {
                return (
                  <div key={name} className={cx(USAGE_ROW, "flex-row items-center gap-2 py-1.5")}>
                    <ProviderMark mark={mark} className="size-icon-md shrink-0" />
                    <span className="shrink-0 font-medium">{label}</span>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <StateDot tone="needs" />
                      <span className="truncate text-xs text-warning">{status === "signIn" ? "Not signed in" : "Folder unavailable"}</span>
                    </span>
                    <Button variant="outline" size="xs" onClick={() => go(name)}>
                      {status === "signIn" ? "Sign in" : "Open"}
                    </Button>
                  </div>
                );
              }
              if (status === "limited" || !limit) {
                return (
                  <button key={name} type="button" onClick={() => go(name)} className={cx(USAGE_ROW, "cursor-pointer text-start outline-none hover:bg-fill focus-visible:focus-ring")}>
                    <span className="flex w-full items-center gap-2">
                      <ProviderMark mark={mark} className="size-icon-md shrink-0" />
                      <span className="shrink-0 font-medium">{label}</span>
                      {account && <Badge variant="secondary" className="h-4.5 px-1.5 text-2xs font-normal">{account}</Badge>}
                      <span className="flex-1" />
                      <Badge variant="warning">At limit</Badge>
                    </span>
                    {limitedUntil && (
                      <span className="ps-6 text-xs text-muted-foreground">{resetsCompact(limitedUntil, now)}</span>
                    )}
                  </button>
                );
              }
              const secondary = limits.filter((each) => each.name !== limit.name && !each.scoped);
              const scoped = tightestScoped(limits, now);
              const extraScoped = limits.filter((each) => each.name !== limit.name && each.scoped && each !== scoped);
              const age = shortAgo(limit, now);
              return (
                <button key={name} type="button" onClick={() => go(name)} className={cx(USAGE_ROW, "cursor-pointer text-start outline-none hover:bg-fill focus-visible:focus-ring")}>
                  <span className="flex w-full items-center gap-2">
                    <ProviderMark mark={mark} className="size-icon-md shrink-0" />
                    <span className="shrink-0 font-medium">{label}</span>
                    {account && <Badge variant="secondary" className="h-4.5 px-1.5 text-2xs font-normal">{account}</Badge>}
                    <span className="flex-1" />
                    <Share limit={limit} />
                  </span>
                  <span className="flex w-full items-baseline justify-between gap-2 ps-6 text-xs text-muted-foreground tabular-nums">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      <span>{limit.used >= 100 ? `${limit.name} full` : limit.name}</span>
                      {limit.resets !== null && (
                        <>
                          <span aria-hidden>·</span>
                          <span>{resetsCompact(limit.resets, now)}</span>
                        </>
                      )}
                      {secondary.map((each) => (
                        <span key={each.name} className="flex items-baseline gap-1.5">
                          <span aria-hidden>·</span>
                          <span>{shortWindow(each)}</span>
                        </span>
                      ))}
                      {scoped && (
                        <span className="flex items-baseline gap-1.5">
                          <span aria-hidden>·</span>
                          <span className={cx(scoped.used >= 80 && tone(scoped.used).text)}>{shortWindow(scoped)}</span>
                        </span>
                      )}
                      {!scoped &&
                        extraScoped.slice(0, 1).map((each) => (
                          <span key={each.name} className="flex items-baseline gap-1.5">
                            <span aria-hidden>·</span>
                            <span>{shortWindow(each)}</span>
                          </span>
                        ))}
                    </span>
                    {age && <span className="shrink-0 text-2xs text-quiet-foreground">{age}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

const USAGE_ROW = "flex w-full flex-col gap-1 rounded-menu-item px-2 py-2 text-sm";

/**
 * The foot, in the strip top to bottom: updates (only while there are some), Usage, Keep awake, Feedback, Settings, lit
 * while `settings` shows [D56 D57 D18 D19]; the top's size, closer together [D190 D204], under a rule while the top
 * reaches it [D191]; by list, Archived first, over a rule of its own. As the expanded sidebar's `row` the same reversed, Settings first, as the old app's [D226].
 */
export function StripFoot({ settings = false, row = false }: { settings?: boolean; row?: boolean }) {
  const { setOpen } = useSidebar();
  const archived = useContext(FootArchived);
  const side = row ? "top" : "right";
  const items = [
    <UpdatesRow key="updates" />,
    <UsageMenu key="usage" />,
    <KeepAwakeMenu key="awake" />,
    // Feedback sits in the foot [new-design].
    <TooltipIconButton key="feedback" look="rail" side={side} tooltip="Send Feedback" onClick={() => openFeedback()}>
      <ThumbMixed />
    </TooltipIconButton>,
    <TooltipIconButton
      key="settings"
      look="rail"
      side={side}
      tooltip="Settings"
      shortcut={keysOf("settings")[0]}
      pressed={settings}
      onClick={() => {
        setOpen(true);
        openSettings("general");
      }}
    >
      <Settings />
    </TooltipIconButton>,
  ];
  return (
    <FootRow.Provider value={row}>
      <div data-slot="sidebar-foot" className={row ? "sidebar-foot-row flex shrink-0 items-center gap-0.5 px-2 pt-1 pb-2" : "flex flex-col items-center gap-0.5"}>
        {!row && <span aria-hidden className={cx("strip-rule strip-foot-rule mt-2 mb-1.5", Boolean(archived) && "invisible")} />}
        {!row && archived && (
          <>
            {archived}
            <span aria-hidden className="strip-rule my-1.5" />
          </>
        )}
        {row ? items.toReversed() : items}
      </div>
    </FootRow.Provider>
  );
}
