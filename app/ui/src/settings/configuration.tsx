import { LEVELS, PermissionPicker } from "../components/composer/pickers";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Select } from "../components/select";
import { CONFIGURATION_LINE, CONFIGURATION_WORDS, GIT_ROWS, WORKER_COUNTS } from "../../../shared/settings";
import { type Settings, setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { GitSections } from "./git";
import { SettingsPage, SettingsSection } from "./parts";

/** The Configuration page's rows, for the page and for Settings search. */
export const CONFIGURATION_ROWS = {
  permission: CONFIGURATION_WORDS.permission,
  ...Object.fromEntries(LEVELS.map(({ level, label, detail }) => [level, { label, description: detail, section: "Default permission level" }])),
  workers: CONFIGURATION_WORDS.workers,
  memory: CONFIGURATION_WORDS.memory,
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
  const memory = useSave();
  const pick = (level: Settings["default_level"]) => save.run(() => setSetting("default_level", level));
  return (
    <SettingsPage title="Configuration" description={CONFIGURATION_LINE}>
      <SettingsCard>
        <SettingsRow label={CONFIGURATION_ROWS.permission.label} description={settings ? CONFIGURATION_ROWS.permission.description : error ? undefined : "Loading…"} error={save.error ?? error}>
          {settings && <PermissionPicker select={CONFIGURATION_ROWS.permission.label} value={settings.default_level} onChange={pick} />}
        </SettingsRow>
      </SettingsCard>
      {settings && (
        <SettingsSection title="Workers">
          <SettingsCard>
            <SettingsRow label={CONFIGURATION_ROWS.workers.label} description={CONFIGURATION_ROWS.workers.description}>
              <Select
                label={CONFIGURATION_ROWS.workers.label}
                value={settings.workers}
                options={WORKER_COUNTS}
                onChange={(count) => save.run(() => setSetting("workers", count))}
              />
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
      {settings && (
        <SettingsSection title="Agents">
          <SettingsCard>
            <SwitchRow row={CONFIGURATION_ROWS.memory} checked={settings.memory} save={memory} onChange={(on) => setSetting("memory", on)} />
          </SettingsCard>
        </SettingsSection>
      )}
      <GitSections />
    </SettingsPage>
  );
}
