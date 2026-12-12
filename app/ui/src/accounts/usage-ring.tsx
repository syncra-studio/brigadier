import { useEffect, useRef, useState } from "react";

import { AT_LIMIT, type AtLimit, SWITCH_ASKS, USAGE_WORDS, activeLimits, atLimit, inUseOf, nowOn, tightest, visibleAccounts } from "../../../shared/accounts";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Select } from "../components/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { UsageBar } from "../components/usage-bar";
import { ChevronRight } from "../icons";
import { errorText, readAgents, useAgents } from "../onboarding/api";
import { openSettings } from "../settings/shell";
import { setAtLimit, useAccounts, useNow } from "./api";
import { resetsWords, tone } from "./usage";

const RADIUS = 5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/**
 * Small ring beside the model name in the composer: shows the highest used share of the picked account's active limits
 * and opens a popover with the meters, the at-a-limit choice and a link to Settings › Usage.
 */
export function UsageRing({ provider, model, account }: { provider?: string; model?: string | null; account?: string }) {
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
  if (!top) return null;

  const filled = (Math.max(0, Math.min(100, top.used)) / 100) * CIRCUMFERENCE;
  const tip = USAGE_WORDS.ringTip(top.used, top.name);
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
                      tone(top.used).text,
                    )}
                  />
                }
              >
                <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className="size-3.5 shrink-0">
                  <circle cx="7" cy="7" r={RADIUS} fill="none" strokeWidth="2" className="usage-ring-track" />
                  <circle
                    cx="7"
                    cy="7"
                    r={RADIUS}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={`${filled.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`}
                    transform="rotate(-90 7 7)"
                  />
                </svg>
              </PopoverTrigger>
            }
          />
          <TooltipContent side="top">{tip}</TooltipContent>
        </Tooltip>
        <PopoverContent side="top" align="end" padded={false} className="w-68 p-1.5">
          <div ref={panel} className="flex flex-col">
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
