import { useEffect, useState } from "react";
import type { Agent, SwitchAgent } from "../../../app/shared/accounts";
import { projectAgentChoices } from "../../../app/shared/projects";
import type { Project } from "../../../app/shared/rows";
import type { PermissionLevel } from "../../../app/shared/session/composer";
import { asGroups, choiceOf, type ModelChoice, type ModelGroup, type ModelRow, startModel } from "../../../app/shared/session/model";
import type { Runner } from "../../../app/shared/session/run";
import { pick } from "../ask";

type LevelGroup = ModelGroup & { levels?: PermissionLevel[]; level?: PermissionLevel | null; held?: boolean };
type Override = { provider: string; account: string | null };

export function useProjectAgents(run: Runner, connected: boolean) {
  const [agents, setAgents] = useState<Agent[]>();
  const [accounts, setAccounts] = useState<SwitchAgent[]>([]);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void run(["agents", "--cached"]).then((reply) => {
      if (current && reply.ok) setAgents(reply.agents);
    });
    void run(["accounts", "--cached"]).then((reply) => reply.error === "Not from the phone" ? run(["accounts"]) : reply).then((reply) => {
      if (current && reply.ok) setAccounts(reply.agents);
    });
    return () => { current = false; };
  }, [run, connected]);
  return projectAgentChoices(accounts, agents);
}

export function useStartAgent(run: Runner, connected: boolean, project: Project | undefined, last: ModelRow | undefined) {
  const agentOptions = useProjectAgents(run, connected).filter((each) => !each.disabled);
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const [override, setOverride] = useState<Override | null>(null);
  const [listed, setListed] = useState<{ key: string; groups: LevelGroup[]; fresh: boolean }>();
  const id = project?.id;
  const defaultAgent = project?.default_agent;
  const defaultAccount = defaultAgent ? project?.default_account ?? undefined : undefined;
  const accountArgs = override?.account != null ? ["--accounts", JSON.stringify({ [override.provider]: override.account })] : [];
  const key = JSON.stringify([id, defaultAgent, defaultAccount, accountArgs]);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    let refreshed = false;
    const args = ["models", ...(id ? ["--project", id] : []), "--older", ...accountArgs];
    const land = (reply: Awaited<ReturnType<Runner>>, fresh: boolean) => {
      if (current && reply.ok) setListed({ key, groups: asGroups(reply.groups), fresh });
    };
    void run(args).then((reply) => { if (!refreshed) land(reply, false); });
    if (defaultAgent || override) void run([...args, "--fresh"]).then((reply) => {
      refreshed = reply.ok === true;
      if (refreshed) land(reply, true);
    });
    return () => { current = false; };
  }, [connected, key, run]);
  const groups = listed?.key === key ? listed.groups : null;
  const fresh = listed?.key === key && listed.fresh;
  const lastChoice = last ? choiceOf(last) : null;
  const preferred = picked?.provider ?? override?.provider ?? defaultAgent;
  const sameGroups = preferred ? groups?.filter((each) => each.provider === preferred) : groups;
  // The project's own model and effort, till one is picked here; one no longer listed falls back as before.
  const own = !picked && !override && defaultAgent && project?.default_model ? { provider: defaultAgent, model: project.default_model, effort: project.default_effort ?? null } : null;
  const started = picked
    ? picked
    : startModel(own, preferred && lastChoice?.provider !== preferred ? undefined : last, sameGroups, fresh);
  const found = (each: ModelChoice) => groups?.find((group) => group.provider === each.provider)?.models.find((model) => model.id === each.model);
  // An effort the model no longer has falls back to its default, as the desktop's: the Mac refuses it.
  const listedModel = started ? found(started) : undefined;
  const choice = started && listedModel && started.effort && !listedModel.efforts.includes(started.effort) ? { ...started, effort: listedModel.defaultEffort ?? null } : started;
  const agent = groups?.find((each) => each.provider === (choice?.provider ?? preferred));
  const account = choice?.provider === override?.provider ? override?.account ?? undefined
    : choice?.provider === defaultAgent ? defaultAccount : undefined;
  const options = (groups ?? []).filter((each) => !each.unavailable).flatMap((group) =>
    group.models.filter((model) => !model.legacy || (group.provider === choice?.provider && model.id === choice.model)).map((model) => ({ group, model })));
  const model = choice ? found(choice) : undefined;
  const actual = agent?.provider === override?.provider ? override?.account
    : agent?.provider === defaultAgent ? defaultAccount ?? agent?.account : agent?.account;
  const label = agentOptions.find((each) => each.provider === agent?.provider && each.account === (actual ?? null))?.label;
  const badPick = Boolean(picked && fresh && (!agent || agent.unavailable || !listedModel));
  const blocked = (groups && preferred && !choice) || badPick
    ? "Choose an available agent and account to start this chat." : undefined;
  const pickAgent = () => {
    const labels = agentOptions.map((each) => each.label);
    return pick({ title: "Agent account", options: labels, selected: labels.indexOf(label ?? "") }).then((at) => {
      const each = at === null ? undefined : agentOptions[at];
      if (each) {
        setPicked(null);
        setOverride({ provider: each.provider, account: each.account });
      }
    });
  };
  const pickModel = () =>
    pick({
      title: "Model",
      options: [...options.map(({ group, model }) => `${group.short ?? group.label} · ${model.name}`), ...(agentOptions.length ? ["Choose agent account…"] : [])],
      selected: options.findIndex(({ group, model }) => group.provider === choice?.provider && model.id === choice.model),
    }).then((at) => {
      if (at === null) return;
      if (at === options.length) return pickAgent();
      const was = options[at];
      if (!was) return;
      if (override && was.group.provider !== override.provider) setOverride(null);
      setPicked({ provider: was.group.provider, model: was.model.id, effort: was.model.defaultEffort ?? null });
    });

  return { groups, choice, agent, account, label, model, blocked, pickModel, chooseAgent: agentOptions.length ? pickAgent : pickModel, canPick: options.length + agentOptions.length > 0 };
}
