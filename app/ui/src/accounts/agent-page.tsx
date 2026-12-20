import { useEffect, useRef, useState } from "react";

import { Badge } from "../components/badge";
import { cx } from "../components/cx";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { showToast } from "../components/toast";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { ChevronRight, Spinner } from "../icons";
import { runFailure, stateOf, type useAgentSetup } from "../onboarding/agents";
import { type Agent, changeAgentPath, setApps, setEnabled, setModelOn } from "../onboarding/api";
import { SettingsPage, SettingsSection } from "../settings/parts";
import { AccountRows } from "./account-rows";
import { type Account, type SwitchAgent, refreshProviders } from "./api";
import { AgentMark, CheckAgainButton, PlanChip, ROW_LINE, ROW_TITLE, SetupLine, standing, versionText } from "./parts";
import { type AtLimit, accountAppsRow, activePlan, nowOn } from "../../../shared/accounts";

/**
 * An agent's page under Providers, the old app's [D2053]: Providers to go back, its mark, name and how it stands,
 * Enabled and Check again; then its accounts (primary), where its CLI is installed, and, while it's on, its models.
 */
export function AgentPage({
  agent,
  accounts,
  atLimit,
  online,
  checking,
  setup,
  failed,
  act,
  onRemove,
}: {
  agent: Agent;
  accounts: SwitchAgent | undefined;
  atLimit: AtLimit;
  online: boolean;
  checking: boolean;
  setup: ReturnType<typeof useAgentSetup>;
  failed: Record<string, string>;
  act: (key: string, work: () => Promise<unknown>) => Promise<void>;
  onRemove: (agent: SwitchAgent, account: Account) => void;
}) {
  const [rechecking, setRechecking] = useState(false);
  const state = stateOf(agent);
  const { tone, line } = standing(agent, accounts, true);
  const plan = activePlan(agent, accounts);
  const on = agent.enabled !== false;
  const key = `check:${agent.name}`;
  const enabledKey = `${agent.name}:enabled`;
  const appsKey = `${agent.name}:apps`;
  const apps = agent.apps && accountAppsRow(agent, agent.apps.adds);
  const rerouted = Boolean(accounts?.accounts && accounts.accounts.use !== nowOn(accounts));
  const accountsAside = !accounts?.accounts
    ? undefined
    : rerouted || atLimit !== "wait"
      ? `Auto-switch: ${atLimit === "switch" ? "other accounts, then next agent" : atLimit === "accounts" ? "other accounts" : "waiting for reset"}`
      : "New chats start on the account marked In use";
  const checkAgain = async () => {
    setRechecking(true);
    await act(key, () => refreshProviders(agent.name));
    setRechecking(false);
  };
  return (
    <SettingsPage
      mark={<AgentMark agent={agent} size="lg" idle={state === "install"} dim={!on} />}
      title={
        <span className="flex items-center gap-2.5">
          {agent.label}
          {plan && <PlanChip plan={plan} large />}
        </span>
      }
      description={
        <span className="flex flex-col gap-1">
          <span className="flex min-w-0 items-center gap-1.75">
            <StateDot tone={tone} />
            <span className={cx("truncate", tone === "needs" && "text-warning")}>{line}</span>
          </span>
          <ErrorLine error={failed[enabledKey] ?? failed[key]} />
        </span>
      }
      actions={
        <>
          <span className="flex items-center gap-2.5 text-label text-quiet-foreground">
            Enabled
            <Switch checked={on} disabled={!online} aria-label={`Use ${agent.label}`} onCheckedChange={(next) => void act(enabledKey, () => setEnabled(agent.name, next))} />
          </span>
          <CheckAgainButton
            busy={checking || rechecking}
            label={`Check ${agent.label} and its accounts again`}
            onClick={() => void checkAgain()}
          />
        </>
      }
    >
      <div className={cx("flex flex-col gap-10", !online && "opacity-disabled")}>
        <SettingsSection title="Accounts" setting="Accounts" aside={accountsAside}>
          <SettingsCard className="settings-rows-flush">
            <AccountRows agent={agent} accounts={accounts} atLimit={atLimit} online={online} setup={setup} onRemove={(account) => accounts && onRemove(accounts, account)} />
          </SettingsCard>
          <ErrorLine error={failed[`${agent.name}:remove`]} className="px-1" />
          {agent.apps && apps && (
            <SettingsCard>
              <SettingsRow {...apps} error={failed[appsKey]}>
                <Switch checked={agent.apps.on} disabled={!online} aria-label={apps.label} onCheckedChange={(next) => void act(appsKey, () => setApps(agent.name, next))} />
              </SettingsRow>
            </SettingsCard>
          )}
        </SettingsSection>
        <SettingsSection title="Installation" setting="Installation">
          <Installation agent={agent} online={online} setup={setup} failed={failed} act={act} />
        </SettingsSection>
        {on && <Models agent={agent} online={online} failed={failed} act={act} />}
      </div>
    </SettingsPage>
  );
}

type Act = (key: string, work: () => Promise<unknown>) => Promise<void>;

/**
 * The Installation card: the CLI's version and install/update action (sign-in lives in Accounts so there is one clear
 * auth path), plus where it runs from with Change [D2082].
 */
function Installation({
  agent,
  online,
  setup,
  failed,
  act,
}: {
  agent: Agent;
  online: boolean;
  setup: ReturnType<typeof useAgentSetup>;
  failed: Record<string, string>;
  act: Act;
}) {
  const [choosing, setChoosing] = useState(false);
  const state = stateOf(agent);
  const updating = useRef(false);
  useEffect(() => {
    const run = agent.setup;
    if (run?.action !== "update") return;
    if (run.running) updating.current = true;
    else if (updating.current && run.code !== null) {
      updating.current = false;
      if (run.code === 0) showToast(run.reason ?? `${agent.label} updated`);
    }
  }, [agent.setup, agent.label]);
  const missing = state === "install" || (state === "running" && !agent.path);
  const busy = !online || Boolean(setup.starting[agent.name]) || Boolean(agent.setup?.running);
  const updatingNow = agent.setup?.action === "update" && agent.setup.running;
  // Only claim "up to date" when `latest` actually resolved; otherwise show just the installed version.
  const news = updatingNow
    ? agent.latest && `updating to v${agent.latest}…`
    : agent.outdated && agent.latest
      ? `v${agent.latest} is out`
      : agent.latest
        ? "up to date"
        : null;
  const version = state === "checking" ? "Checking…" : missing ? "Not installed" : [versionText(agent) ?? "Version unknown", agent.version && news].filter(Boolean).join(" · ");
  // A failed update's line under it offers Try again and Close, so Update steps aside.
  const updateFailed = agent.setup?.action === "update" && runFailure(agent.setup, agent.label) !== null;
  const action =
    state === "checking" || updateFailed ? null : missing ? (
      <Button variant="default" size="sm" disabled={busy || !agent.install} onClick={() => void setup.begin(agent, "install")}>
        Install
      </Button>
    ) : updatingNow ? (
      <span className="flex items-center gap-2">
        <Button variant="soft" size="sm" disabled>
          <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />
          Updating…
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void setup.close(agent.name)}>
          Cancel
        </Button>
      </span>
    ) : (
      <Button
        variant={agent.outdated ? "default" : "soft"}
        size="sm"
        disabled={busy || !agent.update || (Boolean(agent.latest) && !agent.outdated)}
        title={agent.outdated || !agent.latest ? (agent.update ?? undefined) : `${agent.label} is up to date`}
        onClick={() => void setup.begin(agent, "update")}
      >
        Update
      </Button>
    );
  const pathKey = `${agent.name}:path`;
  const change = async () => {
    setChoosing(true);
    await act(pathKey, () => changeAgentPath(agent));
    setChoosing(false);
  };
  return (
    <SettingsCard>
      <div className="flex flex-col px-4 py-3">
        <div className="flex items-center gap-6">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={ROW_TITLE}>{agent.label}</span>
            <span className={ROW_LINE}>{version}</span>
          </div>
          {action}
        </div>
        {agent.setup?.action !== "sign-in" && !updatingNow && (
          <SetupLine
            agent={agent}
            failed={setup.failed[agent.name]}
            onRetry={() => void setup.begin(agent, agent.setup?.action ?? "install")}
            onCancel={() => void setup.close(agent.name)}
            className="pt-3"
          />
        )}
      </div>
      {!missing && (
        <div className="flex items-center gap-6 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={ROW_TITLE}>Location</span>
            <span className={cx(ROW_LINE, "truncate font-mono")} title={agent.path ?? undefined}>
              {agent.path ?? "Checking…"}
            </span>
            <ErrorLine error={failed[pathKey]} />
          </div>
          <Button variant="soft" size="sm" disabled={!online || choosing} onClick={() => void change()}>
            Change
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}

/**
 * The Models section: a row each, with its switch; one off is left out of new sessions' pickers [D2082]. Older models
 * fold under Older models, as the old app's.
 */
function Models({ agent, online, failed, act }: { agent: Agent; online: boolean; failed: Record<string, string>; act: Act }) {
  const state = stateOf(agent);
  const models = agent.models ?? [];
  const current = models.filter((model) => !model.legacy).toSorted((a, b) => Number(Boolean(b.default)) - Number(Boolean(a.default)));
  const older = models.filter((model) => model.legacy);
  const onCount = models.filter((model) => !agent.models_off.includes(model.id)).length;
  const aside = models.length > 0 ? [`${onCount} of ${models.length} on`, older.length > 0 && `${older.length} older`].filter(Boolean).join(" · ") : undefined;
  const row = (model: (typeof models)[number]) => {
    const key = `${agent.name}:model:${model.id}`;
    return (
      <div key={model.id} className="flex items-center gap-6 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={ROW_TITLE}>{model.name ?? model.id}</span>
            {model.name && model.name !== model.id && <span className="font-mono text-xs whitespace-pre text-quiet-foreground">{model.id}</span>}
            {model.default && <Badge variant="success" className="text-2xs">Default</Badge>}
            {model.local && <Badge variant="outline" className="text-2xs font-normal text-muted-foreground">Local</Badge>}
            {model.fast && <Badge variant="outline" className="text-2xs font-normal text-muted-foreground" title={model.fast}>Fast</Badge>}
            {model.retiring && <Badge variant="warning" className="text-2xs">Retiring</Badge>}
          </span>
          <ErrorLine error={failed[key]} />
        </div>
        <Switch
          checked={!agent.models_off.includes(model.id)}
          disabled={!online}
          aria-label={`Use ${model.name ?? model.id}`}
          onCheckedChange={(next) => void act(key, () => setModelOn(agent.name, model.id, next))}
        />
      </div>
    );
  };
  return (
    <SettingsSection title="Models" setting="Models" aside={aside}>
      <SettingsCard>
        {models.length === 0 ? (
          <p className="px-4 py-3 text-sm text-quiet-foreground">
            {state === "checking"
              ? "Checking…"
              : state === "install"
                ? `Install ${agent.label} to see its models.`
                : state === "signIn"
                  ? `Sign in to ${agent.label} to see its models.`
                  : "No model available."}
          </p>
        ) : (
          current.map(row)
        )}
        {older.length > 0 && (
          <Collapsible className="settings-rows flex flex-col">
            <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2.5 px-4 py-3 text-label text-quiet-foreground outline-none hover:text-foreground focus-visible:focus-ring">
              <ChevronRight aria-hidden className="size-icon-sm transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" />
              Older models · {older.length}
            </CollapsibleTrigger>
            <CollapsibleContent className="settings-rows flex flex-col">{older.map(row)}</CollapsibleContent>
          </Collapsible>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
