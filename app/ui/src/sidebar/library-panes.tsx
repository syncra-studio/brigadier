import { useEffect, useId, useRef, useState } from "react";

import { AT_LIMIT, type AtLimit, SWITCH_ASKS, activePlan, atLimit, planName, usageEntries, visibleAccounts } from "../../../shared/accounts";
import { readAccounts, refreshProviders, setAtLimit, useAccounts, useNow } from "../accounts/api";
import { agentHref } from "../accounts/providers";
import { resetsWords, tone } from "../accounts/usage";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Radio, RadioGroup } from "../components/radio";
import { Select } from "../components/select";
import { Switch } from "../components/switch";
import { UsageBar } from "../components/usage-bar";
import { useDaemon } from "../daemon";
import { ChevronRight, Desktop } from "../icons";
import { Reload } from "../icons/review";
import { errorText, readAgents, useAgents } from "../onboarding/api";
import { lidHint, lidShown, loadLid, seenSlept, setLid, setSetting, useLid, useSettings } from "../settings/api";
import { KEEP_AWAKE } from "../settings/general";
import { openSettings } from "../settings/shell";
import { hhmm } from "../thread/words";
import { PaneBody } from "./library";

/** Keep awake (NSGYI): how it stands, when to keep the computer awake, and with the lid closed too [D333]. */
export function AwakePane() {
  const { rows, lid: hold } = useDaemon();
  const slept = hold?.slept;
  // The same values as Settings › General's rows [D2016].
  const settings = useSettings().value;
  const mode = settings?.awake;
  const lid = useLid();
  const lidId = useId();
  const [error, setError] = useState<string | null>(null);
  // Seen once the pane goes.
  const seen = useRef(slept?.at);
  seen.current = slept?.at;
  useEffect(() => {
    loadLid();
    return () => void (seen.current && seenSlept(seen.current));
  }, []);
  const working = rows?.filter((row) => row.works).length ?? 0;
  // A night holds it whatever the setting, as the daemon does.
  const night = Boolean(rows?.some((row) => row.overnight?.state === "night"));
  const on = night || mode === "always" || (mode !== "off" && working > 0);
  const computer = window.brigadier?.platform === "darwin" ? "Mac" : "computer";
  const line = night
    ? "An overnight run is going, so it stays awake until morning."
    : mode === "always"
      ? "It stays awake until you turn this off."
      : mode === "off"
        ? "It sleeps as it normally would."
        : working > 0
          ? `${working === 1 ? "1 agent is" : `${working} agents are`} working. When they finish, your ${computer} can sleep again.`
          : "No agent is working.";
  return (
    <PaneBody title="Keep awake">
      <div className="hide-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
        <div className="flex flex-col gap-1">
          <span className="text-base font-semibold">This {computer} {on ? "stays awake" : "can sleep"}</span>
          <span className="text-xs text-muted-foreground">{line}</span>
          {slept && <span className="text-xs text-muted-foreground">Slept at {hhmm(slept.at)}, battery at {slept.percent}%, lid closed</span>}
        </div>
        <div className="flex flex-col gap-1.5">
          <span id={`${lidId}-when`} className="text-xs text-muted-foreground">When to keep the computer awake</span>
          <RadioGroup
            aria-labelledby={`${lidId}-when`}
            value={mode ?? "work"}
            disabled={!mode}
            onValueChange={(value) => {
              setError(null);
              setSetting("awake", value as typeof KEEP_AWAKE[number]["value"]).catch((cause: unknown) => setError(errorText(cause)));
            }}
            className="-mx-2 flex flex-col gap-0.5"
          >
            {KEEP_AWAKE.map((option) => (
              <label key={option.value} className="flex cursor-pointer items-start gap-2.5 rounded-row px-2 py-2 has-data-checked:bg-fill">
                <Radio value={option.value} className="mt-px" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm">{option.label}</span>
                  <span className="text-xs text-muted-foreground">{option.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </div>
        {settings && lidShown(lid.state) && (
          <div className="flex items-start gap-2.5">
            <Desktop aria-hidden className="mt-0.5 size-icon-sm shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span id={`${lidId}-label`} className="text-sm">Keep going with the lid closed</span>
              <span id={`${lidId}-hint`} className="text-xs text-muted-foreground">{lidHint(settings, lid)}</span>
            </span>
            <Switch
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
      </div>
    </PaneBody>
  );
}

const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/**
 * Usage (U9KT59) [D41]: what happens at a usage limit, then each agent's account in use, its plan, and every limit with
 * its bar and reset; one at its limit is marked, one signed out asks to sign in.
 */
export function UsagePane() {
  const [refreshing, setRefreshing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accounts = useAccounts();
  const agents = useAgents().list;
  const now = useNow();
  const entries = usageEntries(accounts.agents ?? [], agents ?? [], now);
  const mode = atLimit(accounts.switchAgents, accounts.switchAccounts);
  useEffect(() => {
    void readAccounts();
    void readAgents();
  }, []);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await refreshProviders().finally(() => setRefreshing(false));
  };
  const choose = (to: AtLimit) => {
    setError(null);
    return setAtLimit(to).catch((cause: unknown) => setError(errorText(cause)));
  };
  // Who a conversation could move on to, as Settings › Providers asks [D182].
  const targets = (agents ?? [])
    .filter((each) => each.path && each.enabled !== false && (each.signed_in === true || visibleAccounts(accounts.agents?.find((item) => item.name === each.name)).some((row) => row.check.signed_in === true && row.check.kept_apart !== false)))
    .map((each) => each.label);
  const spinning = refreshing || accounts.loading;
  return (
    <PaneBody
      title="Usage"
      actions={
        <>
          <Button variant="ghost" size="icon-sm" aria-label="Refresh usage" disabled={spinning} onClick={() => void refresh()} className="text-muted-foreground">
            <Reload aria-hidden className={cx(spinning && "animate-spin motion-reduce:animate-none")} />
          </Button>
          <Button variant="outline" size="sm" onClick={() => openSettings("providers")}>
            Providers
            <ChevronRight aria-hidden />
          </Button>
        </>
      }
    >
      <div className="hide-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{AT_LIMIT.label}</span>
          <Select
            label={AT_LIMIT.label}
            value={mode}
            options={AT_LIMIT_OPTIONS}
            align="start"
            className="w-full"
            onChange={(to) => (to === "switch" ? setAsking(true) : void choose(to))}
          />
          <span className="text-xs text-muted-foreground">{AT_LIMIT.description}</span>
          <ErrorLine error={error} />
        </div>
        {accounts.agents === undefined ? (
          <p className="text-xs text-muted-foreground">Loading usage…</p>
        ) : entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">No agent has reported usage yet.</p>
        ) : (
          entries.map(({ name, label, limits = [], status, limitedUntil }) => {
            const agent = agents?.find((each) => each.name === name);
            const plan = activePlan(agent, accounts.agents?.find((each) => each.name === name));
            const go = () => (window.location.hash = agentHref(name));
            return (
              <section key={name} className="flex flex-col gap-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-medium">{label}</span>
                  {plan && <span className="text-xs text-muted-foreground">{planName(plan)} subscription</span>}
                  <span className="flex-1" />
                  {(status === "limited" || limits.some((limit) => limit.used >= 100)) && <Badge variant="warning">At limit</Badge>}
                </div>
                {status === "signIn" || status === "unavailable" ? (
                  <div className="flex items-center gap-2">
                    <span className="flex-1 text-xs text-muted-foreground">{status === "signIn" ? "Sign in to see what's left" : "Folder unavailable"}</span>
                    <Button variant="outline" size="sm" onClick={go}>
                      {status === "signIn" ? "Sign in" : "Open"}
                    </Button>
                  </div>
                ) : status === "limited" ? (
                  limitedUntil && <span className="text-xs text-muted-foreground">{resetsWords(limitedUntil, now)}</span>
                ) : (
                  limits.map((limit) => (
                    <div key={limit.name} className="flex flex-col gap-1.5">
                      <span className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
                        <span className="truncate">{limit.name}</span>
                        <span className={cx("text-xs", tone(limit.used).text)}>{limit.used}%</span>
                      </span>
                      <UsageBar value={limit.used} fill={tone(limit.used).fill} label={limit.name} className="w-full" />
                      {limit.resets !== null && <span className="text-xs text-muted-foreground">{resetsWords(limit.resets, now)}</span>}
                    </div>
                  ))
                )}
              </section>
            );
          })
        )}
      </div>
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
    </PaneBody>
  );
}
