import { Menu } from "@base-ui/react/menu";
import { useEffect } from "react";

import { readAccounts, startOn } from "../accounts/api";
import { resetsWords, tone } from "../accounts/usage";
import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../components/menu";
import { UsageBar } from "../components/usage-bar";
import { useLid as useDaemonLid } from "../daemon-hooks";
import { Check, ChevronRight } from "../icons";
import { readAgents } from "../onboarding/api";
import { lidHint, lidShown, loadSettings, seenSlept, setLid, setSetting, useLid } from "../settings/api";
import { useSave } from "../settings/general";
import { openSettings } from "../settings/shell";
import { AT_LIMIT_OPTIONS, type AtLimit, type Limit } from "../../../shared/accounts";
import { KEEP_AWAKE, type Settings, sleptLine } from "../../../shared/settings";
import { CANT_RUN } from "../../../shared/words";
import type { AwakeState, FallbackState, UsageAccount, UsageState } from "./foot-menus";

export const ink = (used: number | null) => (used !== null && used >= 80 ? tone(used).text : undefined);
export const lower = (words: string) => words.replace(/^R/, "r");
export const tightestOf = (row: UsageAccount) => row.limits.reduce<Limit | null>((most, each) => (most && most.used >= each.used ? most : each), null);
const routedAway = (row: UsageAccount) => row.picked && !row.inUse && row.nowName !== "";

function useUseAccount() {
  const { run, error } = useSave();
  return { error, use: (row: UsageAccount) => run(() => startOn(row.agent, row.id)) };
}

const SHORT_FALLBACK: Record<AtLimit, string> = { wait: "Wait", accounts: "Other accounts", switch: "Next agent" };
const SHORT_AWAKE: Record<Settings["awake"], string> = { off: "Off", work: "While working", always: "Always" };

const RING_R = 5;
const RING_ROUND = 2 * Math.PI * RING_R;

function Ring({ used, className }: { used: number | null; className?: string }) {
  const filled = (Math.max(0, Math.min(100, used ?? 0)) / 100) * RING_ROUND;
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className={cx("shrink-0", used !== null && tone(used).text, className)}>
      <circle cx="7" cy="7" r={RING_R} fill="none" strokeWidth="2" className="usage-ring-track" />
      {used ? <circle cx="7" cy="7" r={RING_R} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${filled.toFixed(2)} ${RING_ROUND.toFixed(2)}`} transform="rotate(-90 7 7)" /> : null}
    </svg>
  );
}

const Failed = ({ error }: { error: string | null | undefined }) =>
  error ? (
    <div role="alert" className="px-2 py-1">
      <ErrorLine error={error} />
    </div>
  ) : null;

const StatusDot = ({ on }: { on: boolean }) => <span aria-hidden className={cx("size-1.5 shrink-0 rounded-capsule", on ? "bg-success" : "bg-placeholder")} />;

/** One limit with full room for multi-day resets ("Resets Thu 10:30 AM") so nothing clips. */
function LimitMeter({ row, limit, now }: { row: UsageAccount; limit: Limit; now: number }) {
  const { text, fill } = tone(limit.used);
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span className="truncate text-foreground">{limit.name}</span>
        <span className={cx("shrink-0 font-medium", text)}>{limit.used >= 100 ? "At limit" : `${limit.used}%`}</span>
      </span>
      <UsageBar value={limit.used} fill={fill} label={`${row.label} ${row.name}, ${limit.name}`} className="w-full" />
      {limit.resets !== null && <span className="text-2xs text-faint-foreground tabular-nums">{resetsWords(limit.resets, now)}</span>}
    </div>
  );
}

const NoLimits = ({ row, now }: { row: UsageAccount; now: number }) =>
  row.limits.length > 0 ? null : row.limited !== null ? (
    <span className="text-xs text-destructive tabular-nums">{row.cant ?? `At limit · ${lower(resetsWords(row.limited, now))}`}</span>
  ) : (
    <span className="text-xs text-faint-foreground">No usage yet</span>
  );

/** Accessible summary of a details-only provider submenu: account limit notice plus each meter and reset. */
function detailsSummary(label: string, row: UsageAccount, limitedWords: string | null, showLimited: boolean, now: number) {
  const parts = [label];
  if (routedAway(row)) parts.push(row.away);
  if (showLimited && limitedWords !== null) parts.push(`At limit, ${lower(limitedWords)}`);
  if (row.cant) parts.push(row.cant);
  else if (row.limits.length === 0) {
    parts.push(limitedWords !== null ? `At limit, ${lower(limitedWords)}` : "No usage yet");
  } else {
    for (const limit of row.limits) {
      const state = limit.used >= 100 ? "at limit" : `${limit.used}%`;
      const when = limit.resets !== null ? `, ${lower(resetsWords(limit.resets, now))}` : "";
      parts.push(`${limit.name} ${state}${when}`);
    }
  }
  return parts.join(". ");
}

/** Compact one-line summary of an account's tightest limit and reset, for account picker rows. */
function accountSubline(row: UsageAccount, now: number) {
  if (row.cant) return row.cant;
  if (routedAway(row)) return `Using ${row.nowName} for now`;
  const top = tightestOf(row);
  if (!top) return row.limited !== null ? `At limit · ${lower(resetsWords(row.limited, now))}` : "No usage yet";
  const when = top.resets !== null ? ` · ${lower(resetsWords(top.resets, now))}` : "";
  return `${top.name} ${top.used >= 100 ? "at limit" : `${top.used}%`}${when}`;
}

/** Marks the low-battery sleep notice seen once the Keep awake submenu closes or the window leaves, as Settings does. */
function SleptNotice({ slept }: { slept: { at: number; percent: number } }) {
  useEffect(() => {
    const seen = () => seenSlept(slept.at);
    addEventListener("pagehide", seen);
    return () => {
      removeEventListener("pagehide", seen);
      seen();
    };
  }, [slept.at]);
  return <div className="px-2 py-1 text-2xs text-warning">{sleptLine(slept)}</div>;
}

export function MinimalSubmenus({ usage, awake, fallback, close }: { usage: UsageState; awake: AwakeState; fallback: FallbackState; close: () => void }) {
  const { use, error } = useUseAccount();
  const awakeSave = useSave();
  const lidSave = useSave();
  const lid = useLid();
  const slept = useDaemonLid()?.slept;
  const { settings } = awake;
  const awakeSummary = awake.night ? "Overnight" : awake.mode ? SHORT_AWAKE[awake.mode] : "";

  return (
    <>
      {usage.loading &&
        (usage.error ? (
          <div role="alert" className="flex flex-col items-start gap-1.5 px-2 py-1.5">
            <ErrorLine error={usage.error} />
            <Button size="xs" variant="soft" onClick={() => void Promise.all([readAccounts(), readAgents()])}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</div>
        ))}
      {!usage.loading && usage.agents.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No signed-in agents</div>}
      {usage.agents.map((group) => {
        const focused = group.picked;
        const used = group.used;
        const routed = routedAway(focused);
        const limitedWords = focused.limited !== null ? resetsWords(focused.limited, usage.now) : null;
        const showLimited =
          limitedWords !== null &&
          focused.limits.length > 0 &&
          !focused.limits.some((limit) => limit.used >= 100 && limit.resets !== null && resetsWords(limit.resets, usage.now) === limitedWords);
        const details = (
          <>
            <span className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
              <span className="truncate">{group.rows.length > 1 ? `${group.label} · ${focused.name}` : group.label}</span>
            </span>
            {routed && <span className="text-2xs text-warning">{focused.away}</span>}
            {showLimited && <span className="text-xs text-destructive tabular-nums">At limit · {lower(limitedWords)}</span>}
            <NoLimits row={focused} now={usage.now} />
            {focused.limits.map((limit) => (
              <LimitMeter key={limit.name} row={focused} limit={limit} now={usage.now} />
            ))}
          </>
        );
        return (
          <DropdownMenuSub key={group.agent}>
            <DropdownMenuSubTrigger>
              <ProviderMark mark={group.mark} className="size-icon-sm shrink-0" />
              <span className="shrink-0">{group.label}</span>
              {group.rows.length > 1 ? <span className={cx("min-w-0 flex-1 truncate text-xs", routed ? "text-warning" : "text-muted-foreground")}>{group.inUse.name}</span> : <span className="flex-1" />}
              <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                <span className={cx("text-xs", ink(used) ?? "text-muted-foreground")}>{used === null ? "—" : group.inUse.cant ? CANT_RUN.short : used >= 100 ? "Limit" : `${used}%`}</span>
                <Ring used={used} className="size-3.5" />
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent side="right" align="start" className="w-64 p-1.5">
              {group.rows.length > 1 ? (
                <div className="flex flex-col gap-2 px-2 py-1">{details}</div>
              ) : (
                <Menu.Item
                  closeOnClick={false}
                  aria-label={detailsSummary(group.label, focused, limitedWords, showLimited, usage.now)}
                  className="flex flex-col gap-2 rounded-menu-item px-2 py-1 outline-none focus-visible:focus-ring"
                >
                  {details}
                </Menu.Item>
              )}
              {(group.rows.length > 1 || (!focused.picked && !focused.disabled)) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuRadioGroup
                    value={focused.picked ? focused.id : null}
                    onValueChange={(id) => {
                      const row = group.rows.find((each) => each.id === id);
                      if (row && !row.picked && !row.disabled) use(row);
                    }}
                  >
                    {group.rows.map((row) => {
                      const rowUsed = row.top < 0 ? null : Math.min(100, row.top);
                      return (
                        <DropdownMenuRadioItem key={row.id} value={row.id} inset disabled={row.disabled} closeOnClick={false} indicator={<Check className="size-icon-sm" />} className="py-1.5">
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate">{row.name}</span>
                            <span className={cx("truncate text-2xs tabular-nums", routedAway(row) ? "text-warning" : "text-faint-foreground")}>{accountSubline(row, usage.now)}</span>
                          </span>
                          <Ring used={rowUsed} className="size-3.5 shrink-0" />
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      {!usage.loading && <Failed error={usage.error} />}
      <Failed error={error} />

      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <span className="min-w-0 flex-1 truncate">At limit</span>
          <span className="shrink-0 text-xs text-muted-foreground">{SHORT_FALLBACK[fallback.mode]}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent side="right" align="end" className="w-64">
          <DropdownMenuRadioGroup value={fallback.mode} onValueChange={(to) => fallback.choose(to as AtLimit)}>
            {AT_LIMIT_OPTIONS.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick={false} indicator={<Check className="size-icon-sm" />}>
                <span className="truncate">{option.label}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <Failed error={fallback.error} />

      <DropdownMenuSeparator />

      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <StatusDot on={awake.on} />
          <span className="min-w-0 flex-1 truncate">Keep awake</span>
          {awakeSummary && <span className="shrink-0 text-xs text-muted-foreground">{awakeSummary}</span>}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent side="right" align="end" className="w-56">
          {!settings ? (
            awake.error ? (
              <div role="alert" className="flex flex-col items-start gap-1.5 px-2 py-1.5">
                <ErrorLine error={awake.error} />
                <Button size="xs" variant="soft" onClick={() => void loadSettings()}>
                  Try again
                </Button>
              </div>
            ) : (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</div>
            )
          ) : (
            <>
              {awake.night && <div className="px-2 py-1 text-2xs text-muted-foreground">Awake now for an overnight run</div>}
              <DropdownMenuRadioGroup value={settings.awake} onValueChange={(to) => awakeSave.run(() => setSetting("awake", to as Settings["awake"]))}>
                {KEEP_AWAKE.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick={false} indicator={<Check className="size-icon-sm" />}>
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {lidShown(lid.state) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem closeOnClick={false} checked={settings.awake_lid} disabled={lid.settingUp} title={lidHint(settings, lid)} onCheckedChange={(on) => lidSave.run(() => setLid(Boolean(on)))}>
                    With lid closed
                  </DropdownMenuCheckboxItem>
                  {(lid.settingUp || (lid.state === "low" && settings.awake_lid)) && (
                    <div className={cx("px-2 pb-1 text-2xs", lid.state === "low" ? "text-warning" : "text-faint-foreground")}>{lidHint(settings, lid)}</div>
                  )}
                </>
              )}
              {slept && <SleptNotice slept={slept} />}
            </>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <Failed error={awakeSave.error ?? lidSave.error} />

      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => (close(), openSettings("providers"))} className="text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">All accounts</span>
        <ChevronRight aria-hidden className="size-icon-sm shrink-0" />
      </DropdownMenuItem>
    </>
  );
}
