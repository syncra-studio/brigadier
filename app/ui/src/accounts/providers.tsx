import { type MouseEvent, useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog, LONG_CONFIRM } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { RowText, SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Segmented } from "../components/segmented";
import { Skeleton } from "../components/skeleton";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { ChevronRight } from "../icons";
import { stateOf, useAgentSetup } from "../onboarding/agents";
import { type Agent, setEnabled, useAgents } from "../onboarding/api";
import { SettingsPage, SettingsSection } from "../settings/parts";
import { openSettings } from "../settings/shell";
import { AgentPage } from "./agent-page";
import { type Account, type SwitchAgent, accountChats, readAccounts, refreshProviders, removeAccount, setAtLimit, useAccounts, useNow } from "./api";
import { AgentMark, CheckAgainButton, OVERVIEW_ROWS, PlanChip, ROW_TITLE, SetupLine, standing, useFailed } from "./parts";
import { UsageMeter, activeLimits, primaryLimit } from "./usage";
import { AT_LIMIT, type AtLimit, atLimit, SWITCH_ASKS, accountName, activePlan, inUseOf, visibleAccounts } from "../../../shared/accounts";

/** The page's rows, for Settings search: only those drawn on it, not on an agent's own page. */
export const PROVIDERS_ROWS = {
  atLimit: AT_LIMIT,
  agents: { label: "Agents", description: "The coding agents Brigadier runs: how each stands, and its switch" },
  notSetUp: { label: "Not set up", description: `${OVERVIEW_ROWS.notSetUp}, with Set up` },
} as const;

/** What turning a switch on, or removing an account, asks first [D51]. */
type Ask = { kind: "agents" } | { kind: "remove"; agent: SwitchAgent; account: Account; chats?: number | null };

/** An agent's page's route, under Providers. */
export const agentHref = (name: string) => `#settings/providers/${encodeURIComponent(name)}`;

/**
 * Settings › Providers, the old app's [D2053, D2054]: the agents at a glance (Fallback, Agents, Not set up), and a
 * page for each (its accounts, installation and models) that a row opens and Providers goes back from.
 */
export function ProvidersPage({ detail }: { detail?: string }) {
  const { daemon } = useDaemon();
  const online = Boolean(daemon);
  const { list, checking, error: checkError } = useAgents();
  const accounts = useAccounts();
  const setup = useAgentSetup(list, online);
  const { failed, act } = useFailed();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [rechecking, setRechecking] = useState(false);

  // Recover cleanly if initial launch accounts read missed or failed transiently.
  useEffect(() => {
    if (online && accounts.agents === undefined && !accounts.loading) void readAccounts();
  }, [online, accounts.agents, accounts.loading]);

  // Unified refresh: refreshes cards + active accounts once, probing extra accounts only when >1 exist.
  const checkAgain = async () => {
    setRechecking(true);
    await act("check", () => refreshProviders());
    setRechecking(false);
  };
  // Moving on to another agent asks first [D182].
  const atLimitTo = (to: AtLimit) => (to === "switch" ? setAsk({ kind: "agents" }) : void act("agents", () => setAtLimit(to)));

  const confirm = async () => {
    if (!ask) return;
    setBusy(true);
    const key = ask.kind === "remove" ? `${ask.agent.name}:remove` : "agents";
    await act(key, async () => {
      if (ask.kind === "agents") await setAtLimit("switch");
      else await removeAccount(ask.account.id, ask.agent.name, ask.account.own_login);
    });
    setBusy(false);
    setAsk(null);
  };

  const agent = detail ? list?.find((each) => each.name === detail) : undefined;
  const fallbackMode = atLimit(accounts.switchAgents, accounts.switchAccounts);
  const targets = (list ?? [])
    .filter((each) => {
      if (!each.path || each.enabled === false) return false;
      const acc = accounts.agents?.find((item) => item.name === each.name);
      return each.signed_in === true || visibleAccounts(acc).some((row) => row.check.signed_in === true && row.check.kept_apart !== false);
    })
    .map((each) => each.label);

  return (
    <>
      {detail ? (
        agent ? (
          <AgentPage
            agent={agent}
            accounts={accounts.agents?.find((each) => each.name === agent.name)}
            atLimit={fallbackMode}
            online={online}
            checking={checking.has(agent.name) || checking.has("*") || accounts.loading}
            setup={setup}
            failed={failed}
            act={act}
            onRemove={(owner, account) => {
              setAsk({ kind: "remove", agent: owner, account });
              const told = (chats: number | null) => setAsk((now) => (now?.kind === "remove" && now.account.id === account.id ? { ...now, chats } : now));
              accountChats(account.id, owner.name, account.own_login).then(told, () => told(null));
            }}
          />
        ) : (
          <SettingsPage title={list ? "No such agent" : "Checking…"}>
            <ErrorLine error={checkError} />
          </SettingsPage>
        )
      ) : (
        <SettingsPage
          title="Providers"
          description="The coding agents Brigadier runs, the accounts you use with them, and which models do what."
          actions={<CheckAgainButton busy={checking.has("*") || accounts.loading || rechecking} label="Check the agents and accounts again" onClick={() => void checkAgain()} />}
        >
          {!online && <p className="text-sm text-muted-foreground">Daemon not reachable · reconnecting…</p>}
          <ErrorLine error={failed.check ?? checkError ?? accounts.error} />
          <Overview list={list} online={online} atLimit={fallbackMode} failed={failed} act={act} onAtLimit={atLimitTo} setup={setup} />
        </SettingsPage>
      )}
      <ConfirmDialog
        open={ask !== null}
        onOpenChange={(next) => !next && setAsk(null)}
        busy={busy}
        disabled={ask?.kind === "remove" && ask.chats === undefined}
        frame={LONG_CONFIRM}
        destructive={ask?.kind === "remove"}
        title={
          ask?.kind === "agents" ? SWITCH_ASKS.agentsTitle : ask?.kind === "remove" ? SWITCH_ASKS.removeTitle(accountName(ask.account)) : null
        }
        description={
          ask?.kind === "agents"
            ? SWITCH_ASKS.agents(targets)
            : ask?.kind === "remove"
              ? ask.account.id === ""
                ? SWITCH_ASKS.removeLogin(ask.agent.label, ask.chats)
                : SWITCH_ASKS.remove(
                    ask.agent.label,
                    ask.account.check.kept_apart,
                    ask.chats,
                    ask.account.external,
                    ask.account.own_login || accounts.agents?.find((each) => each.name === ask.agent.name)?.accounts?.login_removed,
                  )
              : ""
        }
        confirm={ask?.kind === "remove" ? "Remove" : "Turn on"}
        onConfirm={() => void confirm()}
      />
    </>
  );
}

type Setup = ReturnType<typeof useAgentSetup>;

/** The first page: the fallback switch, installed agents (a row opens each), and Not set up only while uninstalled agents exist. */
function Overview({
  list,
  online,
  atLimit: value,
  failed,
  act,
  onAtLimit,
  setup,
}: {
  list: Agent[] | undefined;
  online: boolean;
  atLimit: AtLimit;
  failed: Record<string, string>;
  act: (key: string, work: () => Promise<unknown>) => Promise<void>;
  onAtLimit: (to: AtLimit) => void;
  setup: Setup;
}) {
  const accounts = useAccounts().agents;
  // Keep an agent without a binary in "Not set up" even while installing so its inline SetupLine never disappears mid-install.
  const isMissing = (agent: Agent) => {
    const st = stateOf(agent);
    return st === "install" || (st === "running" && !agent.path);
  };
  const installed = (list ?? []).filter((agent) => !isMissing(agent));
  const missing = (list ?? []).filter(isMissing);
  const settingUp = (agent: Agent) => Boolean(setup.starting[agent.name]) || Boolean(agent.setup?.running);
  return (
    <div className={cx("flex flex-col gap-10", !online && "opacity-disabled")}>
      <SettingsSection title="Fallback" setting="Fallback">
        <SettingsCard>
          <SettingsRow
            label="Auto-continue at limit"
            description={value === "wait" ? "Pause and wait for the limit to reset." : "Keep working automatically when an account runs out."}
            error={failed.agents}
          >
            <Switch
              checked={value !== "wait"}
              disabled={!online}
              aria-label="Auto-continue at limit"
              onCheckedChange={(on) => onAtLimit(on ? "accounts" : "wait")}
            />
          </SettingsRow>
          {value !== "wait" && (
            <SettingsRow
              label="Continue using"
              description={
                value === "switch"
                  ? "Try other accounts first, then move to the next agent in Routing."
                  : "Use another signed-in account for the same agent."
              }
            >
              <Segmented
                label="Continue using"
                value={value === "switch" ? "switch" : "accounts"}
                disabled={!online}
                fill
                className="w-auto"
                options={[
                  { value: "accounts", label: "Same agent" },
                  { value: "switch", label: "Any agent" },
                ]}
                onChange={(next) => onAtLimit(next)}
              />
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agents" setting="Agents">
        <SettingsCard className="settings-rows-flush">
          {list === undefined ? (
            [0, 1, 2].map((n) => (
              <div key={n} className="flex items-center gap-3.5 px-4 py-3">
                <Skeleton className="size-8.5 rounded-nav" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))
          ) : installed.length === 0 ? (
            <p className="px-4 py-3 text-sm text-quiet-foreground">No agent is installed yet.</p>
          ) : (
            installed.map((agent) => (
              <AgentRow
                key={agent.name}
                agent={agent}
                accounts={accounts?.find((each) => each.name === agent.name)}
                online={online}
                error={failed[`${agent.name}:enabled`]}
                onEnable={(on) => void act(`${agent.name}:enabled`, () => setEnabled(agent.name, on))}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>

      {missing.length > 0 && (
        <SettingsSection title="Not set up" setting="Not set up" aside={OVERVIEW_ROWS.notSetUp}>
          <SettingsCard>
            {missing.map((agent) => (
              <div key={agent.name} className="flex flex-col">
                <div className="flex items-center gap-3.5 px-4 py-3">
                  <AgentMark agent={agent} idle />
                  <RowText title={agent.label} line={settingUp(agent) ? "Installing…" : "Not installed"} />
                  {!settingUp(agent) && (
                    <Button size="sm" aria-label={`Set up ${agent.label}`} disabled={!online || !agent.install} onClick={() => void setup.begin(agent, "install")}>
                      Set up
                    </Button>
                  )}
                </div>
                <SetupLine
                  agent={agent}
                  failed={setup.failed[agent.name]}
                  onRetry={() => void setup.begin(agent, "install")}
                  onCancel={() => void setup.close(agent.name)}
                  className="px-4 pb-3"
                />
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}

/** One agent: its mark and name, active account's plan & usage meter, how it stands, its switch and ›. A press opens its page. */
function AgentRow({
  agent,
  accounts,
  online,
  error,
  onEnable,
}: {
  agent: Agent;
  accounts: SwitchAgent | undefined;
  online: boolean;
  error: string | undefined;
  onEnable: (on: boolean) => void;
}) {
  const now = useNow();
  const { tone, line } = standing(agent, accounts);
  const on = agent.enabled !== false;
  const inUse = inUseOf(accounts);
  const plan = activePlan(agent, accounts);
  const rawUsage = inUse?.check.signed_in ? inUse.check.usage : accounts?.usage;
  const live = activeLimits(rawUsage, now);
  const main = primaryLimit(live, now);
  const limited = Boolean(inUse?.limited_until && now < inUse.limited_until && !main);
  const open = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('[data-slot="switch"]')) return;
    openSettings("providers", undefined, agent.name);
  };
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the button over it is the keyboard's and a screen reader's
    <div data-setting={agent.label} onClick={open} className="relative flex cursor-pointer items-center gap-3.5 px-4 py-3 transition-colors hover:bg-fill-subtle">
      <a href={agentHref(agent.name)} aria-label={`${agent.label}: open its accounts and models`} className="pointer-events-none absolute inset-0 focus-visible:focus-ring" />
      <AgentMark agent={agent} dim={!on} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cx(ROW_TITLE, !on && "text-quiet-foreground")}>{agent.label}</span>
          {plan && <PlanChip plan={plan} />}
        </span>
        <span className="flex min-w-0 items-center gap-1.75">
          <StateDot tone={tone} />
          <span className={cx("truncate text-xs", tone === "needs" ? "text-warning" : "text-quiet-foreground")}>{line}</span>
        </span>
        <ErrorLine error={error} />
      </div>
      <div className="flex w-52 shrink-0 items-center justify-end">
        {main ? (
          <UsageMeter limit={main} limits={live} now={now} dim={!on} />
        ) : limited ? (
          <Badge variant="warning" className={cx(!on && "opacity-disabled")}>At limit</Badge>
        ) : null}
      </div>
      <span aria-hidden className="w-2 shrink-0" />
      <Switch checked={on} disabled={!online} aria-label={`Use ${agent.label}`} onCheckedChange={onEnable} />
      <ChevronRight aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
    </div>
  );
}
