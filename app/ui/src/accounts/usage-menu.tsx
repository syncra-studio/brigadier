import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

import { AT_LIMIT, AT_LIMIT_OPTIONS, type AtLimit, SWITCH_ASKS, USAGE_WORDS, accountChoices, accountName, activeLimits, atLimit, cantRun, effectiveAccount, inUseOf, type Limit, limitsOf, type SwitchAgent, tightest, visibleAccounts } from "../../../shared/accounts";
import { CANT_RUN } from "../../../shared/words";
import { ConfirmDialog, LONG_CONFIRM } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { itemBase } from "../components/menu";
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
/**
 * The account list, where an agent has logins to pick from: `value` the picked one. `automatic` (Home) adds the
 * Automatic row, `value` undefined, naming the account it starts on now; a session runs on one login and has none.
 */
export type RingAccounts = { value?: string; automatic?: string; onPick: (account: string | undefined) => void; disabled?: boolean };
/** What the model picker's foot shows for an agent: the account picked, else the one it starts on, and the list to pick from. */
export type PickerUsage = { account?: string; accounts?: RingAccounts };

/** An agent's account picked, else the one `model` starts on, its live limits and the tightest of them; none while it can't run. */
export function usageOf(agents: readonly SwitchAgent[] | undefined, provider: string, model: string | null | undefined, account: string | undefined, now: number, allowSwitch = false) {
  const agent = agents?.find((each) => each.name === provider);
  const picked = agent?.accounts ? (agent.accounts.list.find((each) => each.id === (account ?? effectiveAccount(agent, model, now, allowSwitch))) ?? inUseOf(agent, model)) : undefined;
  const limits = cantRun(picked, now) ? [] : activeLimits(agent?.accounts ? limitsOf(picked) : agent?.usage, now);
  return { agent, picked, limits, top: tightest(limits, now) };
}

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
      data-stop=""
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
 * The model picker's foot row for the agent browsed: its account (Automatic on Home, with the one it starts on), its
 * tightest limit as a ring and share, and a chevron. It opens the account menu beside the picker: each account with its
 * own usage to pick from, else the meters; then the at-a-limit choice and a link to Settings › Providers. A pick closes
 * only this menu. ← or Esc go back to the row, as `back` takes the focus again.
 */
export function UsageFoot({ id, provider, model, usage, login, container, back, highlighted, onHover }: {
  id: string;
  provider: string;
  model?: string | null;
  usage: PickerUsage;
  /** The login's name as the chat's CLI reports it, while no account list names it. */
  login?: string;
  container: RefObject<HTMLElement | null>;
  back: RefObject<HTMLElement | null>;
  highlighted: boolean;
  onHover: () => void;
}) {
  const accounts = useAccounts();
  const agents = useAgents().list;
  const now = useNow();
  const [open, setShown] = useState(false);
  // Closed, the keys go back to the picker's search; its own focus return lands on the picker's glass instead.
  const setOpen = (next: boolean) => {
    setShown(next);
    if (!next) requestAnimationFrame(() => back.current?.focus());
  };
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) void readAgents();
  }, [open]);

  const list = usage.accounts;
  const { agent, picked, limits, top } = usageOf(accounts.agents, provider, model, usage.account, now, accounts.switchAccounts !== false || accounts.switchAgents === true);
  // With accounts to pick it shows with no usage too, an empty track, else an API-key login couldn't be switched.
  const choices = list && agent?.accounts ? accountChoices(agent) : null;
  const automatic = list?.automatic !== undefined && list.value === undefined;
  const name = automatic ? USAGE_WORDS.automatic : picked && (picked.check.signed_in === true || choices) ? accountName(picked) : (login ?? (limits.length ? agent?.label : undefined));
  if (!name && !top && !choices) return null;

  const cant = cantRun(picked, now);
  const tip = cant ?? (top ? USAGE_WORDS.ringTip(top.used, top.name) : USAGE_WORDS.ringAccounts);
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
    .filter((each) => each.name !== provider && each.path && each.enabled !== false && (each.signed_in === true || visibleAccounts(accounts.agents?.find((item) => item.name === each.name)).some((row) => row.check.signed_in === true && row.check.kept_apart !== false)))
    .map((each) => each.label);
  /** ↑ ↓ between the accounts and the link; ← back to the row. */
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") setOpen(false);
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && event.target instanceof HTMLElement && event.target.matches("[data-stop]")) {
      const stops = [...(panel.current?.querySelectorAll<HTMLElement>("[data-stop]:not([aria-disabled])") ?? [])];
      stops[Math.min(stops.length - 1, Math.max(0, stops.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
    } else return;
    event.preventDefault();
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          if (details.reason === "focus-out") return;
          setOpen(next);
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              id={id}
              data-part="foot"
              data-highlighted={highlighted || undefined}
              aria-label={`${name ?? USAGE_WORDS.accounts}: ${tip}`}
              onMouseMove={() => !highlighted && onHover()}
              className={cx(itemBase, "mt-1 w-full shrink-0 gap-2 pe-2 text-start text-muted-foreground aria-expanded:bg-fill")}
            />
          }
        >
          <span className="min-w-0 truncate text-foreground">{name ?? USAGE_WORDS.accounts}</span>
          {automatic && <span className="min-w-0 truncate text-xs">{list?.automatic}</span>}
          <span className="flex-1" />
          {cant ? <span className="shrink-0 text-xs text-destructive">{CANT_RUN.short}</span> : <Ring used={top?.used ?? null} className="size-3.5" />}
          {top && !cant && <span className={cx("shrink-0 text-xs tabular-nums", top.used >= 80 ? tone(top.used).text : "")}>{top.used}%</span>}
          <ChevronRight aria-hidden className="size-icon-sm" />
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="end"
          // By the picker's own edge, its foot level with the picker's, as a submenu.
          anchor={() => container.current?.querySelector("[data-slot=model-popover]") ?? null}
          padded={false}
          container={container}
          finalFocus={false}
          initialFocus={() => panel.current?.querySelector<HTMLElement>("[data-stop][aria-checked=true], [data-stop]:not([aria-disabled])") ?? true}
          className={cx(choices ? "w-75" : "w-68", "p-1.5")}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- arrows between its own buttons */}
          <div ref={panel} onKeyDown={keys} className="flex flex-col">
            {choices ? (
              <div role="menu" aria-label={USAGE_WORDS.accounts} className="flex flex-col">
                {list?.automatic !== undefined && (
                  <AccountRow checked={list.value === undefined} name={USAGE_WORDS.automatic} line={USAGE_WORDS.automaticLine(list.automatic)} disabled={list.disabled} onPick={() => pick(undefined)} />
                )}
                {choices.map((choice) => {
                  const each = agent?.accounts?.list.find((item) => item.id === choice.value);
                  const own = activeLimits(each?.check.usage, now);
                  const cannot = cantRun(each, now);
                  const until = each?.limited_until != null && each.limited_until > now ? each.limited_until : null;
                  return (
                    <AccountRow
                      key={choice.value}
                      checked={list?.value === choice.value}
                      name={choice.label}
                      line={choice.hint ?? cannot ?? limitsLine(own)}
                      disabled={choice.disabled || list?.disabled}
                      onPick={() => pick(choice.value)}
                      end={cannot ? undefined : until !== null ? <span className="shrink-0 text-2xs text-destructive">{resetsWords(until, now)}</span> : <Ring used={tightest(own, now)?.used ?? null} className="size-4" />}
                      tip={!cannot && own.length > 0 && (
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
                {cant && <span className="text-xs text-destructive">{cant}</span>}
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
                // Out of this menu's glass, by it, so the list blurs the page as both menus do.
                container={container}
                className="w-full"
                onChange={(to) => (to === "switch" ? setAsking(true) : void choose(to))}
              />
              <ErrorLine error={error} />
            </div>
            <button
              type="button"
              data-stop=""
              onClick={() => {
                setOpen(false);
                openSettings("providers");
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
        frame={LONG_CONFIRM}
        confirm="Turn on"
        onConfirm={() => {
          setBusy(true);
          void choose("switch").finally(() => (setBusy(false), setAsking(false)));
        }}
      />
    </>
  );
}
