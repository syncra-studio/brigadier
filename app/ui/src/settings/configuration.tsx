import type { ReactNode } from "react";

import { stateOf } from "../../../shared/accounts";
import { AGENT_LINKS, AGENTS_START_LINE, CONFIGURATION_LINE, CONFIGURATION_WORDS, withNotes } from "../../../shared/settings";
import { foundIn } from "../../../shared/settings-search";
import { cx } from "../components/cx";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { ChevronRight } from "../icons";
import { useAgents } from "../onboarding/api";
import { useProjects } from "../projects/projects";
import { ProjectBadge } from "../sidebar/row";
import { setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { AgentTile } from "./plugins-marks";
import { Replies } from "./replies";
import { RulesBox } from "./rules-box";
import { openSettings } from "./shell";

/** How many projects Project rules shows. */
const BADGES = 5;

/** Settings › Behavior (formerly Permissions): the rules every agent reads, how they reply, and what else they start with. */
export function ConfigurationPage() {
  const { value: settings, error } = useSettings();
  const all = useAgents().list ?? [];
  const agents = all.filter((each) => each.enabled && each.memory && stateOf(each) !== "install");
  const projects = useProjects() ?? [];
  const saves = { project_rules: useSave(), memory: useSave(), user_hooks: useSave(), account_connectors: useSave() };
  const marks: Partial<Record<keyof typeof saves, ReactNode>> = {
    project_rules: projects.slice(0, BADGES).map((each) => (
      <span key={each.id} role="img" aria-label={each.name} title={each.name}>
        <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-5 text-badge" />
      </span>
    )),
    memory: agents.map((each) => <AgentTile key={each.name} agent={each.label} mark={each.mark} />),
  };
  return (
    <SettingsPage title="Behavior" description={CONFIGURATION_LINE}>
      {!settings ? (
        <SettingsCard>
          <SettingsRow label="Settings" description={error ? undefined : "Loading…"} error={error} />
        </SettingsCard>
      ) : (
        <>
          <div className="@container">
            <div className="grid gap-4 @card-one-row:settings-pair">
              <RulesBox settings={settings} />
              <Replies settings={settings} />
            </div>
          </div>
          <SettingsSection title="What agents start with" description={AGENTS_START_LINE}>
            <SettingsCard>
              {(Object.keys(saves) as (keyof typeof saves)[]).map((key) => (
                <SwitchRow key={key} row={withNotes(key, CONFIGURATION_WORDS[key], all)} checked={settings[key]} save={saves[key]} onChange={(on) => setSetting(key, on)}>
                  {marks[key] && <span className={cx("me-2 flex gap-1 transition-opacity @max-card-narrow:hidden", !settings[key] && "opacity-disabled")}>{marks[key]}</span>}
                </SwitchRow>
              ))}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={AGENT_LINKS.title}>
            <SettingsCard>
              {AGENT_LINKS.rows.map(({ page, label, row }) => (
                <SettingsRow key={row.label} label={row.label} description={foundIn(label, row)} className="relative transition-colors hover:bg-fill-subtle">
                  <button type="button" aria-label={`${row.label}: open it in ${label}`} onClick={() => openSettings(page, row.label)} className="absolute inset-0 cursor-pointer focus-visible:focus-ring" />
                  <ChevronRight aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
                </SettingsRow>
              ))}
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </SettingsPage>
  );
}
