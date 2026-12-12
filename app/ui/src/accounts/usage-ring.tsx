import { type ReactNode, useEffect, useRef, useState } from "react";

import { AT_LIMIT, type AtLimit, SWITCH_ASKS, USAGE_WORDS, accountChoices, activeLimits, atLimit, inUseOf, type Limit, nowOn, tightest, visibleAccounts } from "../../../shared/accounts";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Select } from "../components/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { UsageBar } from "../components/usage-bar";
import { Check, ChevronRight } from "../icons";
import { errorText, readAgents, useAgents } from "../onboarding/api";
import { openSettings } from "../settings/shell";
import { setAtLimit, useAccounts, useNow } from "./api";
import { resetsWords, tone } from "./usage";

const RADIUS = 5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/**
 * The ring's account list, where its agent has logins to pick from: `value` the picked one. `automatic` (Home) adds the
 * Automatic row, `value` undefined, naming the account it starts on now; a session runs on one login and has none.
 */
export type RingAccounts = { value?: string; automatic?: string; onPick: (account: string | undefined) => void; disabled?: boolean };

/** A used share as a ring, toned by it; an empty track for none. */
function Ring({ used, className }: { used: number | null; className?: string }) {
  const filled = (Math.max(0, Math.min(100, used ?? 0)) / 100) * CIRCUMFERENCE;
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className={cx("shrink-0", used !== null && tone(used).text, className)}>
      <circle cx="7" cy="7" r={RADIUS} fill="none" strokeWidth="2" className="usage-ring-track" />
      {used ? <circle cx="7" cy="7" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${filled.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`} transform="rotate(-90 7 7)" /> : null}
    </svg>
  );
}

/** One row of the list: a check on the picked one, its name and line, and what's on the right; its tip on hover. */
function AccountRow({ checked, name, line, end, tip, disabled, onPick }: { checked: boolean; name: string; line?: string; end?: ReactNode; tip?: ReactNode; disabled?: boolean; onPick: () => void }) {
  const row = (
    <button
      type="button"
      aria-disabled={disabled || undefined}
      aria-checked={checked}
      role="menuitemradio"
      onClick={() => !disabled && onPick()}
      className="flex min-h-menu-item w-full shrink-0 cursor-pointer items-center gap-2 rounded-menu-item px-2 py-1 text-start text-label hover:bg-fill focus-visible:focus-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-disabled aria-disabled:hover:bg-transparent"
    >
      <span className="flex size-icon-sm shrink-0">{checked && <Check aria-hidden className="size-icon-sm text-foreground" />}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {line && <span className="truncate text-2xs text-faint-foreground">{line}</span>}
      </span>
      {end}
    </button>
  );
  if (!tip) return row;
  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipContent side="left">{tip}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Small ring beside the model name in the composer: shows the highest used share of the picked account's active limits.
 * Its popover is the one place to switch account, where there are accounts to pick from, each with its own usage; else
 * the meters. Then the at-a-limit choice and a link to Settings › Usage.
 */
export function UsageRing({ provider, model, account, accounts: list }: { provider?: string; model?: string | null; account?: string; accounts?: RingAccounts }) {
  const accounts = useAccounts();
  const agents = useAgents().list;
  const now = useNow();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) void readAgents();
  }, [open]);

  const switchAgent = provider ? accounts.agents?.find((each) => each.name === provider) : undefined;
  const picked = switchAgent?.accounts
    ? (switchAgent.accounts.list.find((each) => each.id === (account !== undefined ? account : nowOn(switchAgent, model))) ?? inUseOf(switchAgent, model))
    : undefined;
  const raw = switchAgent?.accounts ? picked?.check.usage : switchAgent?.usage;
  const limits = activeLimits(raw, now);
  const top = tightest(limits, now);
  // With accounts to pick it shows with no usage too, an empty track, else an API-key login couldn't be switched.
  const choices = list && switchAgent?.accounts ? accountChoices(switchAgent) : null;
  if (!top && !choices) return null;

  const tip = top ? USAGE_WORDS.ringTip(top.used, top.name) : USAGE_WORDS.ringAccounts;
  const pick = (id: string | undefined) => {
    setOpen(false);
    if (id !== list?.value) list?.onPick(id);
  };
  const limitsLine = (each: readonly Limit[]) => each.map((limit) => `${limit.name} ${limit.used}%`).join(" · ");
  const mode = atLimit(accounts.switchAgents, accounts.switchAccounts);
  const choose = (to: AtLimit) => {
    setError(null);
    return setAtLimit(to).catch((cause: unknown) => setError(errorText(cause)));
  };
  const targets = (agents ?? [])
    .filter((each) => each.path && each.enabled !== false && (each.signed_in === true || visibleAccounts(accounts.agents?.find((item) => item.name === each.name)).some((row) => row.check.signed_in === true && row.check.kept_apart !== false)))
    .map((each) => each.label);

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          if (details.reason === "focus-out") return;
          setOpen(next);
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    aria-label={tip}
                    data-slot="composer-usage-ring"
                    className={cx(
                      "inline-flex size-control-sm shrink-0 cursor-pointer items-center justify-center rounded-capsule transition-colors",
                      "hover:bg-fill aria-expanded:bg-fill focus-visible:focus-ring motion-safe:active:scale-press-button",
                    )}
                  />
                }
              >
                <Ring used={top?.used ?? null} className="size-3.5" />
              </PopoverTrigger>
            }
          />
          <TooltipContent side="top">{tip}</TooltipContent>
        </Tooltip>
        <PopoverContent side="top" align="end" padded={false} className={cx(choices ? "w-75" : "w-68", "p-1.5")}>
          <div ref={panel} className="flex flex-col">
            {choices ? (
              <div role="menu" aria-label={USAGE_WORDS.accounts} className="flex flex-col">
                {list?.automatic !== undefined && (
                  <AccountRow checked={list.value === undefined} name={USAGE_WORDS.automatic} line={USAGE_WORDS.automaticLine(list.automatic)} disabled={list.disabled} onPick={() => pick(undefined)} />
                )}
                {choices.map((choice) => {
                  const each = switchAgent?.accounts?.list.find((item) => item.id === choice.value);
                  const own = activeLimits(each?.check.usage, now);
                  const until = each?.limited_until != null && each.limited_until > now ? each.limited_until : null;
                  return (
                    <AccountRow
                      key={choice.value}
                      checked={list?.value === choice.value}
                      name={choice.label}
                      line={choice.hint ?? limitsLine(own)}
                      disabled={choice.disabled || list?.disabled}
                      onPick={() => pick(choice.value)}
                      end={until !== null ? <span className="shrink-0 text-2xs text-destructive">{resetsWords(until, now)}</span> : <Ring used={tightest(own, now)?.used ?? null} className="size-4" />}
                      tip={own.length > 0 && (
                        <span className="flex flex-col">
                          {own.map((limit) => <span key={limit.name}>{[`${limit.name} ${limit.used}%`, limit.resets !== null && resetsWords(limit.resets, now)].filter(Boolean).join(" · ")}</span>)}
                        </span>
                      )}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5 px-2 py-1.5">
                {limits.map((limit) => (
                  <div key={limit.name} className="flex flex-col gap-1">
                    <span className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
                      <span className="truncate text-foreground">{limit.name}</span>
                      <span className={cx("shrink-0 font-medium", tone(limit.used).text)}>{limit.used}%</span>
                    </span>
                    <UsageBar value={limit.used} fill={tone(limit.used).fill} label={limit.name} className="w-full" />
                    {limit.resets !== null && <span className="text-2xs text-faint-foreground">{resetsWords(limit.resets, now)}</span>}
                  </div>
                ))}
              </div>
            )}
            <span aria-hidden className="my-1 h-px bg-border" />
            <div className="flex flex-col gap-1 px-2 py-1">
              <span className="text-2xs text-faint-foreground">{AT_LIMIT.label}</span>
              <Select
                label={AT_LIMIT.label}
                value={mode}
                options={AT_LIMIT_OPTIONS}
                align="start"
                container={panel}
                className="w-full"
                onChange={(to) => (to === "switch" ? setAsking(true) : void choose(to))}
              />
              <ErrorLine error={error} />
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openSettings("usage");
              }}
              className="mt-0.5 flex h-nav-row cursor-pointer items-center justify-between gap-2 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
            >
              <span className="truncate">{USAGE_WORDS.allAccounts}</span>
              <ChevronRight aria-hidden className="size-icon-sm shrink-0" />
            </button>
          </div>
        </PopoverContent>
      </Popover>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        busy={busy}
        title={asking ? SWITCH_ASKS.agentsTitle : null}
        description={SWITCH_ASKS.agents(targets)}
        confirm="Turn on"
        onConfirm={() => {
          setBusy(true);
          void choose("switch").finally(() => (setBusy(false), setAsking(false)));
        }}
      />
    </>
  );
}
