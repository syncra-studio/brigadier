import { useEffect, useState, useSyncExternalStore } from "react";
import { accountId, type Agent, effectiveAccount, hasRoom, providerHasRoom, type SwitchAgent } from "../../../app/shared/accounts";
import { projectAgentChoices } from "../../../app/shared/projects";
import type { Project } from "../../../app/shared/rows";
import type { PermissionLevel } from "../../../app/shared/session/composer";
import { asGroups, choiceOf, type ModelChoice, type ModelGroup, type ModelRow, pickArgs, reconcileEffort, samePick, startModel } from "../../../app/shared/session/model";
import type { Runner } from "../../../app/shared/session/run";
import { cached } from "../cache";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { computers, showPick } from "../mac/mac";

type LevelGroup = ModelGroup & { levels?: PermissionLevel[]; level?: PermissionLevel | null; held?: boolean };
type Override = { provider: string; account: string | null };

export function useProjectAgents(run: Runner, connected: boolean) {
  const [agents, setAgents] = useState<Agent[]>();
  const [accounts, setAccounts] = useState<SwitchAgent[]>([]);
  const [switchAccounts, setSwitchAccounts] = useState<boolean>(true);
  const [switchAgents, setSwitchAgents] = useState<boolean>(false);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void run(["agents", "--cached"]).then((reply) => {
      if (current && reply.ok) setAgents(reply.agents);
    });
    void run(["accounts", "--cached"]).then((reply) => reply.error === "Not from the phone" ? run(["accounts"]) : reply).then((reply) => {
      if (!current || !reply.ok) return;
      setAccounts(reply.agents ?? []);
      setSwitchAccounts(reply.switch_accounts !== false);
      setSwitchAgents(reply.switch_agents === true);
    });
    return () => { current = false; };
  }, [run, connected]);
  return { choices: projectAgentChoices(accounts, agents), accounts, switchAccounts, switchAgents };
}

export function useStartAgent(run: Runner, connected: boolean, project: Project | undefined, last: ModelRow | undefined) {
  const { choices, accounts, switchAccounts, switchAgents } = useProjectAgents(run, connected);
  const allowAccountSwitch = switchAccounts || switchAgents;
  const now = Date.now();
  const agentOptions = choices.filter((each) => !each.disabled);
  const [override, setOverride] = useState<Override | null>(null);
  const id = project?.id;
  // A project with a model of its own keeps a pick for this chat; else it's the computer's, the next chat there starting on it too.
  const keepsLocal = Boolean(project?.default_model);
  const [ownPick, setOwnPick] = useState<{ project: string | undefined; pick: ModelChoice | null }>({ project: id, pick: null });
  const saved = useSyncExternalStore(computers.subscribe, () => computers.get()[macNow()]?.picks?.[id ?? ""]);
  // One clicked here stays as clicked while the computer still keeps it, past auto-switching, as a pinned one does.
  const picked = ownPick.project === id && (keepsLocal || samePick(ownPick.pick, saved)) ? ownPick.pick : null;
  const setPicked = (next: ModelChoice | null) => {
    setOwnPick({ project: id, pick: next });
    if (keepsLocal || !next) return;
    const pk = macNow();
    showPick(pk, id ?? "", next);
    void run(pickArgs(id, next)).then((reply) => reply.ok || showPick(pk, id ?? ""));
  };
  const availableProvider = switchAgents && accounts.length > 0
    ? (provider: string) => providerHasRoom(accounts.find((each) => each.name === provider), now)
    : undefined;
  const rawDefaultAgent = project?.default_agent;
  const defaultAgent = rawDefaultAgent && (!availableProvider || availableProvider(rawDefaultAgent)) ? rawDefaultAgent : undefined;
  const rawDefaultAccount = defaultAgent ? project?.default_account ?? undefined : undefined;
  const defaultAccount = (() => {
    if (rawDefaultAccount === undefined || !allowAccountSwitch || !defaultAgent) return rawDefaultAccount;
    const own = accounts.find((each) => each.name === defaultAgent);
    const matched = own?.accounts?.list.find((each) => each.id === accountId(own, rawDefaultAccount));
    return matched && !hasRoom(matched, now) ? undefined : rawDefaultAccount;
  })();
  const accountArgs = override?.account != null ? ["--accounts", JSON.stringify({ [override.provider]: override.account })] : [];
  const key = JSON.stringify([id, defaultAgent, defaultAccount, accountArgs]);
  // Warm from cached model list immediately so New chat renders the model pill on frame 0 without waiting for RPC.
  const [listed, setListed] = useState<{ key: string; groups: LevelGroup[]; fresh: boolean } | undefined>(() => {
    const warm = (forMac().models.last() ?? cached<ModelGroup[]>(macNow(), "models")) as LevelGroup[] | null;
    return warm?.length ? { key, groups: warm, fresh: false } : undefined;
  });
  useEffect(() => {
    if (!connected) return;
    let current = true;
    let refreshed = false;
    const args = ["models", ...(id ? ["--project", id] : []), "--older", ...accountArgs];
    const land = (reply: Awaited<ReturnType<Runner>>, fresh: boolean) => {
      if (current && reply.ok) setListed({ key, groups: asGroups(reply.groups), fresh });
    };
    void run(args).then((reply) => { if (!refreshed) land(reply, false); });
    void run([...args, "--fresh"]).then((reply) => {
      refreshed = reply.ok === true;
      if (refreshed) land(reply, true);
    });
    return () => { current = false; };
  }, [connected, key, run]);
  const groups = listed?.key === key ? listed.groups : (listed?.groups ?? null);
  const fresh = listed?.key === key && listed.fresh;
  const lastChoice = last ? choiceOf(last) : null;
  // A saved pick is a wish, not a lock: one gone or out of room falls back to another agent, as on the desktop.
  const fromSaved = !keepsLocal && saved ? saved : null;
  const preferred = picked?.provider ?? override?.provider ?? (fromSaved ? undefined : defaultAgent);
  const sameGroups = preferred ? groups?.filter((each) => each.provider === preferred) : groups;
  // The project's own model and effort, till one is picked here; one no longer listed falls back as before.
  const own = !picked && !override && defaultAgent && project?.default_model ? { provider: defaultAgent, model: project.default_model, effort: project.default_effort ?? null } : null;
  const wish = own ?? (fromSaved && (!preferred || fromSaved.provider === preferred) ? fromSaved : null);
  const started = picked
    ? picked
    : startModel(wish, preferred && lastChoice?.provider !== preferred ? undefined : last, sameGroups, fresh, undefined, availableProvider);
  const found = (each: ModelChoice) => groups?.find((group) => group.provider === each.provider)?.models.find((model) => model.id === each.model);
  // An effort the model doesn't have takes its nearest, as the desktop's, once the list is fresh: the Mac refuses it.
  const listedModel = started ? found(started) : undefined;
  const choice = reconcileEffort(started, groups, () => fresh);
  const agent = groups?.find((each) => each.provider === (choice?.provider ?? preferred));
  const account = choice?.provider === override?.provider ? override?.account ?? undefined
    : choice?.provider === defaultAgent ? defaultAccount : undefined;
  const model = choice ? found(choice) : undefined;
  const healthyFor = (provider: string) => {
    const sw = accounts.find((each) => each.name === provider);
    const routed = effectiveAccount(sw, provider === choice?.provider ? choice.model : undefined, now, allowAccountSwitch);
    return routed !== undefined ? accountId(sw, routed) : undefined;
  };
  const actual = agent?.provider === override?.provider ? override?.account
    : agent?.provider === defaultAgent && defaultAccount !== undefined ? defaultAccount
    : (agent ? healthyFor(agent.provider) ?? agent.account : undefined);
  const label = agentOptions.find((each) => each.provider === agent?.provider && each.account === (actual ?? null))?.label;
  const badPick = Boolean(picked && fresh && (!agent || agent.unavailable || !listedModel));
  const blocked = (groups && preferred && !choice) || badPick
    ? "Choose an available agent and account to start this chat." : undefined;
  /** A model, a level or Fast from the sheet; another agent's drops the login picked for the last. */
  const pick = (next: ModelChoice) => {
    if (override && next.provider !== override.provider) setOverride(null);
    setPicked(next);
  };
  /** An agent's logins to start on, named without the agent; "" the computer's own. */
  const logins = (provider: string) => agentOptions.filter((each) => each.provider === provider).map((each) => ({ value: each.account ?? "", label: each.label.split(" · ").slice(1).join(" · ") || each.label, hint: each.hint }));
  const login = (provider: string, account: string, next?: ModelChoice) => {
    setPicked(next ?? null);
    setOverride({ provider, account: agentOptions.find((each) => each.provider === provider && (each.account ?? "") === account)?.account ?? null });
  };
  const on = (provider: string) => {
    const sw = accounts.find((each) => each.name === provider);
    if (provider === override?.provider && override.account !== null) return accountId(sw, override.account);
    if (provider === defaultAgent && defaultAccount !== undefined) return accountId(sw, defaultAccount);
    return healthyFor(provider) ?? (provider === agent?.provider ? accountId(sw, agent.account ?? "") : undefined);
  };

  return { groups, choice, agent, account, label, model, blocked, accounts, pick, logins, login, on, canPick: Boolean(groups?.some((each) => !each.unavailable)) };
}
