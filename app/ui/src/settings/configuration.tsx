import { LEVELS, PermissionPicker } from "../components/composer/pickers";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { AGENTS_START_LINE, CONFIGURATION_LINE, CONFIGURATION_WORDS } from "../../../shared/settings";
import { type Settings, setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";

/** The Permissions page's rows, for the page and for Settings search. */
export const CONFIGURATION_ROWS = {
  permission: CONFIGURATION_WORDS.permission,
  ...Object.fromEntries(LEVELS.map(({ level, label, detail }) => [level, { label, description: detail, section: "Default permission level" }])),
  account_connectors: CONFIGURATION_WORDS.account_connectors,
  global_rules: CONFIGURATION_WORDS.global_rules,
  project_rules: CONFIGURATION_WORDS.project_rules,
  memory: CONFIGURATION_WORDS.memory,
  user_hooks: CONFIGURATION_WORDS.user_hooks,
} as const;

/**
 * Settings › Permissions (formerly Configuration): default permission level and what agents start with
 * (rules, memory, hooks).
 */
export function ConfigurationPage() {
  const { value: settings, error } = useSettings();
  const save = useSave();
  const connectors = useSave();
  const saves = { global_rules: useSave(), project_rules: useSave(), memory: useSave(), user_hooks: useSave() };
  const pick = (level: Settings["default_level"]) => save.run(() => setSetting("default_level", level));
  return (
    <SettingsPage title="Permissions" description={CONFIGURATION_LINE}>
      <SettingsCard>
        <SettingsRow label={CONFIGURATION_ROWS.permission.label} description={settings ? CONFIGURATION_ROWS.permission.description : error ? undefined : "Loading…"} error={save.error ?? error}>
          {settings && <PermissionPicker select={CONFIGURATION_ROWS.permission.label} value={settings.default_level} onChange={pick} />}
        </SettingsRow>
        {settings && <SwitchRow row={CONFIGURATION_ROWS.account_connectors} checked={settings.account_connectors} save={connectors} onChange={(on) => setSetting("account_connectors", on)} />}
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
    </SettingsPage>
  );
}
