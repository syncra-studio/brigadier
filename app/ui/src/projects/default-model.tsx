import { useEffect, useState } from "react";

import { type ModelChoice, type ModelGroup, ModelPicker, type PickerProps } from "../components/composer/model-picker";
import { TooltipIconButton } from "../components/icon-button";
import { Select, SelectTrigger } from "../components/select";
import { useAccounts } from "../accounts/api";
import { useDaemon } from "../daemon";
import { X } from "../icons";
import { run } from "../onboarding/api";
import { asGroups } from "../session/model";
import { accountChoices, accountId } from "../../../shared/accounts";
import { AUTOMATIC_AGENT, PROJECT_WORDS } from "../../../shared/projects";
import type { Project } from "./projects";

/**
 * A project's default model, the composer's own picker in the row's Select look [D89]: a pick saves its agent, the account
 * it's on, its model and effort, which new chats here start on. With none saved it's Automatic, the project's last model;
 * the ✕ goes back to it.
 */
export function DefaultModel({ project, onSave }: { project: Project; onSave: (change: Partial<Project>, args: string[]) => void }) {
  const online = Boolean(useDaemon().daemon);
  const agents = useAccounts().agents;
  // The account picked here for an agent, its models listed for it till one of them is picked.
  const [picks, setPicks] = useState<Record<string, string>>({});
  // Each list with the account picks it was asked for.
  const [listed, setListed] = useState<{ asked: string; groups: ModelGroup[] } | null>(null);
  const asked = JSON.stringify(picks);
  useEffect(() => {
    if (!online) return;
    let live = true;
    const args = ["models", "--project", project.id, ...(asked === "{}" ? [] : ["--accounts", asked])];
    run(args).then((reply) => live && setListed({ asked, groups: asGroups(reply.groups) }), () => live && setListed({ asked, groups: [] }));
    return () => {
      live = false;
    };
  }, [online, project.id, project.default_agent, project.default_account, asked]);
  const groups = listed?.groups ?? null;
  // An agent whose account was picked since its list was asked offers none of the old account's models till its own list lands.
  const was: Record<string, string> = listed ? JSON.parse(listed.asked) : {};
  const shown = groups?.map((group) => (was[group.provider] === picks[group.provider] ? group : { ...group, models: [], loading: true }));
  const usable = shown?.filter((group) => !group.unavailable && (group.models.length > 0 || group.loading)) ?? [];
  const saved: ModelChoice | null = project.default_agent ? { provider: project.default_agent, model: project.default_model ?? "", effort: project.default_effort ?? null } : null;
  // An agent with accounts goes with one: picked here, else the project's, else the one its models were listed for.
  const settingsOf = (provider: string) => agents?.find((each) => each.name === provider && each.accounts);
  const accountOf = (provider: string) => {
    const settings = settingsOf(provider);
    if (!settings) return null;
    const own = project.default_agent === provider ? project.default_account : null;
    const picked = picks[provider] ?? own ?? usable.find((group) => group.provider === provider)?.account ?? settings.accounts?.use ?? null;
    return picked !== null ? accountId(settings, picked) : null;
  };
  const save = (choice: ModelChoice, account = accountOf(choice.provider)) =>
    onSave(
      { default_agent: choice.provider, default_account: account, default_model: choice.model, default_effort: choice.effort },
      ["--default-agent", JSON.stringify([choice.provider, account]), "--default-model", JSON.stringify([choice.model, choice.effort])],
    );
  const accountPicker: NonNullable<PickerProps["accountPicker"]> = (group, container) => {
    const settings = settingsOf(group.provider);
    const options = settings ? accountChoices(settings) : [];
    if (options.length < 2) return null;
    return (
      <Select
        label={`${group.label} account`}
        value={accountOf(group.provider) ?? ""}
        className="max-w-36"
        placeholder="Account unavailable"
        container={container}
        options={options}
        onChange={(account) => {
          setPicks({ ...picks, [group.provider]: account });
          // The saved model's agent keeps its model on the account picked.
          if (saved?.model && saved.provider === group.provider) save(saved, account);
        }}
      />
    );
  };
  const label = PROJECT_WORDS.defaultModel.label;
  // An agent saved without a model (the phone's pick) starts on its last one.
  const unnamed = saved ? (groups?.find((group) => group.provider === saved.provider)?.label ?? saved.provider) : AUTOMATIC_AGENT.label;
  return (
    <>
      {usable.length > 0 ? (
        <ModelPicker
          groups={usable}
          value={saved ?? { provider: "", model: "", effort: null }}
          onChange={(choice) => save(choice)}
          asksSwitch={false}
          accountPicker={accountPicker}
          align="end"
          trigger={({ children, ...props }) => (
            <SelectTrigger {...props} label={label} className="flex-1">
              {saved?.model ? children : unnamed}
            </SelectTrigger>
          )}
        />
      ) : (
        <SelectTrigger label={label} disabled className="flex-1">
          {groups ? "No models yet" : "Reading models…"}
        </SelectTrigger>
      )}
      {saved && (
        <TooltipIconButton tooltip={AUTOMATIC_AGENT.hint} size="icon-sm" onClick={() => onSave({ default_agent: null, default_account: null, default_model: null, default_effort: null }, ["--default-agent", "null"])}>
          <X />
        </TooltipIconButton>
      )}
    </>
  );
}
