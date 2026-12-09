import { LEVELS, PermissionPicker } from "../components/composer/pickers";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { AGENTS_START_LINE, CONFIGURATION_LINE, CONFIGURATION_WORDS, GIT_ROWS } from "../../../shared/settings";
import { type Settings, setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { GitSections } from "./git";
import { SettingsPage, SettingsSection } from "./parts";

/** The Configuration page's rows, for the page and for Settings search. */
export const CONFIGURATION_ROWS = {
  permission: CONFIGURATION_WORDS.permission,
  ...Object.fromEntries(LEVELS.map(({ level, label, detail }) => [level, { label, description: detail, section: "Default permission level" }])),
  global_rules: CONFIGURATION_WORDS.global_rules,
  project_rules: CONFIGURATION_WORDS.project_rules,
  commit_rules: CONFIGURATION_WORDS.commit_rules,
  memory: CONFIGURATION_WORDS.memory,
  user_hooks: CONFIGURATION_WORDS.user_hooks,
  ...GIT_ROWS,
} as const;

/**
 * Configuration, the old app's page cut to its one row we have [D187, D2022]: the level a new session starts on in
 * a trusted project. An untrusted project's still start on Ask, and an agent with no such level on its own most
 * restrictive; Rust decides both [D201]. The composer's own picker, Full access confirmed first [D325].
 */
export function ConfigurationPage() {
  const { value: settings, error } = useSettings();
  const save = useSave();
  const saves = { global_rules: useSave(), project_rules: useSave(), commit_rules: useSave(), memory: useSave(), user_hooks: useSave() };
  const pick = (level: Settings["default_level"]) => save.run(() => setSetting("default_level", level));
  return (
    <SettingsPage title="Configuration" description={CONFIGURATION_LINE}>
      <SettingsCard>
        <SettingsRow label={CONFIGURATION_ROWS.permission.label} description={settings ? CONFIGURATION_ROWS.permission.description : error ? undefined : "Loading…"} error={save.error ?? error}>
          {settings && <PermissionPicker select={CONFIGURATION_ROWS.permission.label} value={settings.default_level} onChange={pick} />}
        </SettingsRow>
      </SettingsCard>
      {settings && (
        <SettingsSection title="What agents start with" description={AGENTS_START_LINE}>
          <SettingsCard>
            {(Object.keys(saves) as (keyof typeof saves)[]).map((key) => (
              <SwitchRow key={key} row={CONFIGURATION_ROWS[key]} checked={settings[key]} save={saves[key]} onChange={(on) => setSetting(key, on)} />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      <GitSections />
    </SettingsPage>
  );
}
