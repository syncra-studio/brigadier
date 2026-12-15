import { useEffect, useState } from "react";

import { AT_LIMIT, type AtLimit, SWITCH_ASKS, USAGE_WORDS, activePlan, atLimit, planName, usageEntries, visibleAccounts } from "../../../shared/accounts";
import { readAccounts, refreshProviders, setAtLimit, useAccounts, useNow } from "../accounts/api";
import { resetsWords, tone } from "../accounts/usage";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog, LONG_CONFIRM } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { UsageBar } from "../components/usage-bar";
import { ChevronRight } from "../icons";
import { Reload } from "../icons/review";
import { errorText, readAgents, useAgents } from "../onboarding/api";
import { SettingsPage, SettingsSection } from "../settings/parts";
import { openSettings } from "../settings/shell";

const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/**
 * Usage (Settings › Usage) [D41]: what happens at a usage limit, then each agent's account in use, its plan, and every limit with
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
    <SettingsPage
      title={USAGE_WORDS.title}
      description={USAGE_WORDS.description}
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
      <SettingsSection>
        <SettingsCard>
          <SettingsRow label={AT_LIMIT.label} description={AT_LIMIT.description} error={error}>
            <Select
              label={AT_LIMIT.label}
              value={mode}
              options={AT_LIMIT_OPTIONS}
              align="end"
              onChange={(to) => (to === "switch" ? setAsking(true) : void choose(to))}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Agents">
        {accounts.agents === undefined ? (
          <SettingsCard>
            <SettingsRow label="Usage" description="Loading usage…" />
          </SettingsCard>
        ) : entries.length === 0 ? (
          <SettingsCard>
            <SettingsRow label="No usage reported" description="No agent has reported usage yet." />
          </SettingsCard>
        ) : (
          <div className="flex flex-col gap-3">
            {entries.map(({ name, label, account, limits = [], status, limitedUntil }) => {
              const agent = agents?.find((each) => each.name === name);
              const plan = activePlan(agent, accounts.agents?.find((each) => each.name === name));
              const go = () => openSettings("providers", undefined, name);
              const meta = [account, plan && `${planName(plan)} subscription`].filter(Boolean).join(" · ");
              return (
                <SettingsCard key={name} split={false} className="gap-3 p-4">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{label}</span>
                    {meta && <span className="truncate text-xs text-muted-foreground">{meta}</span>}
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
                    <div className="flex flex-col gap-3">
                      {limits.map((limit) => (
                        <div key={limit.name} className="flex flex-col gap-1.5">
                          <span className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
                            <span className="truncate">{limit.name}</span>
                            <span className={cx("text-xs font-medium", tone(limit.used).text)}>{limit.used}%</span>
                          </span>
                          <UsageBar value={limit.used} fill={tone(limit.used).fill} label={limit.name} className="w-full" />
                          {limit.resets !== null && <span className="text-xs text-muted-foreground">{resetsWords(limit.resets, now)}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </SettingsCard>
              );
            })}
          </div>
        )}
      </SettingsSection>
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
    </SettingsPage>
  );
}
