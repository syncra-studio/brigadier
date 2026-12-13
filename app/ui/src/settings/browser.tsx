import { useEffect } from "react";

import { Button } from "../components/button";
import { Select } from "../components/select";
import { ClearBrowsingDataDialog } from "./browser-clear";
import { BrowserImportPickerDialog } from "./browser-import";
import { openBrowserSettings, setClearingBrowsingData as setClearing, setImportingBrowserData as setImporting, useClearingBrowsingData, useImportingBrowserData } from "./browser-parts";
import { ProfileDetailPage } from "./browser-profile";
import { ProfilesSection } from "./browser-profiles";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { type Settings, setSetting, useSettings } from "./api";
import { useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { AGENT_TAB_CLEANUP, BROWSER_ROWS, LINK_TARGETS as TARGETS } from "../../../shared/settings";

export { BROWSER_ROWS };

const PAGE_DESCRIPTION = "The built-in browser, where links open, and what it keeps.";

/** Where a kind of link opens: Brigadier's browser or the default one. */
function LinkRow({ setting, row }: { setting: "web_links_in" | "local_links_in"; row: { label: string; description: string } }) {
  const value = useSettings().value?.[setting];
  const save = useSave();
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      {value && <Select<Settings[typeof setting]> label={row.label} value={value} options={TARGETS} onChange={(next) => save.run(() => setSetting(setting, next))} />}
    </SettingsRow>
  );
}

function CleanupRow() {
  const value = useSettings().value?.agent_tab_cleanup_mins ?? "15";
  const save = useSave();
  return (
    <SettingsRow label={BROWSER_ROWS.agentTabCleanup.label} description={BROWSER_ROWS.agentTabCleanup.description} error={save.error}>
      <Select<Settings["agent_tab_cleanup_mins"]>
        label={BROWSER_ROWS.agentTabCleanup.label}
        value={value}
        options={AGENT_TAB_CLEANUP}
        onChange={(next) => save.run(() => setSetting("agent_tab_cleanup_mins", next))}
      />
    </SettingsRow>
  );
}

/** Settings › Browser, the old app's page [D507, D516], a profile's page at `profile/<id>`, and Import from another browser at `import`. */
export function BrowserPage({ detail = "" }: { detail?: string }) {
  const view = detail.split("/")[0];
  const profileId = detail.slice(view.length + 1) || undefined;
  const clearing = useClearingBrowsingData();
  const importing = useImportingBrowserData();
  useEffect(() => void (view === "import" && openBrowserSettings("import")), [view]);
  if (view === "profile" && profileId) return <ProfileDetailPage id={profileId} />;
  return (
    <SettingsPage title="Browser" description={PAGE_DESCRIPTION}>
      <ProfilesSection />
      <SettingsSection title="General">
        <SettingsCard>
          <LinkRow setting="web_links_in" row={BROWSER_ROWS.webLinks} />
          <LinkRow setting="local_links_in" row={BROWSER_ROWS.localLinks} />
          <CleanupRow />
          <SettingsRow label={BROWSER_ROWS.data.label} description={BROWSER_ROWS.data.description}>
            <Button variant="soft" size="sm" onClick={() => setClearing(true)}>
              Clear browsing data
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <ClearBrowsingDataDialog open={clearing} onOpenChange={setClearing} />
      <BrowserImportPickerDialog open={importing} onOpenChange={setImporting} />
    </SettingsPage>
  );
}
