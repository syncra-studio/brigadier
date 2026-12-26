import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { Select } from "../components/select";
import { ClearBrowsingDataDialog } from "./browser-clear";
import { BrowserImportPickerDialog } from "./browser-import";
import { setClearingBrowsingData as setClearing, setImportingBrowserData as setImporting, useClearingBrowsingData, useImportingBrowserData } from "./browser-parts";
import { SitePermissionsSection } from "./browser-permissions";
import { ProfileDetailPage } from "./browser-profile";
import { ProfilesSection } from "./browser-profiles";
import { SearchEngineSection } from "./browser-search-engine";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { type Settings, setSetting, useSettings } from "./api";
import { useSave } from "./general";
import { SettingsPage, SettingsSection } from "./parts";
import { AGENT_TAB_CLEANUP, BROWSER_ROWS as ROWS, LINK_TARGETS as TARGETS } from "../../../shared/settings";

const MAC = window.brigadier?.platform === "darwin";
const RECHECK_MS = 2000;
const DEFAULT_ROW = { label: "Default browser", description: "Links you click in other apps open in Brigadier", section: "General" };
/** The page's rows, for the page and for Settings search. */
export const BROWSER_ROWS = { ...ROWS, ...(MAC && { defaultBrowser: DEFAULT_ROW }) };

const PAGE_DESCRIPTION = "The built-in browser, where links open, and what it keeps.";

/** Where a kind of link opens: Brigadier's browser or the default one. */
function LinkRow({ setting, row }: { setting: "web_links_in" | "local_links_in" | "agent_browser"; row: { label: string; description: string } }) {
  const value = useSettings().value?.[setting];
  const save = useSave();
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      {value && <Select<Settings[typeof setting]> label={row.label} value={value} options={TARGETS} onChange={(next) => save.run(() => setSetting(setting, next))} />}
    </SettingsRow>
  );
}

/** Whether Brigadier is the Mac's default browser, and the button that asks macOS for it. macOS asks the user and says nothing
 *  back, and System Settings can change it too, so it's read again while the page is open. */
function DefaultBrowserRow() {
  const [isDefault, setDefault] = useState<boolean | null>(null);
  const save = useSave();
  useEffect(() => {
    const load = () => void window.brigadier?.defaultBrowser().then(setDefault, (cause: unknown) => console.error(cause));
    load();
    const timer = window.setInterval(load, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const make = () =>
    save.run(async () => {
      if (!(await window.brigadier?.makeDefaultBrowser())) throw new Error("macOS didn't change it. Pick Brigadier in System Settings › Desktop & Dock › Default web browser");
    });
  return (
    <SettingsRow label={DEFAULT_ROW.label} description={isDefault ? "Brigadier is your default browser" : DEFAULT_ROW.description} error={isDefault ? null : save.error}>
      {isDefault === false && (
        <Button variant="soft" size="sm" disabled={save.busy} onClick={make}>
          Make default
        </Button>
      )}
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

/** Settings › Browser, the old app's page [D507, D516], and a profile's page at `profile/<id>`. */
export function BrowserPage({ detail = "" }: { detail?: string }) {
  const view = detail.split("/")[0];
  const profileId = detail.slice(view.length + 1) || undefined;
  const clearing = useClearingBrowsingData();
  const importing = useImportingBrowserData();
  if (view === "profile" && profileId) return <ProfileDetailPage id={profileId} />;
  return (
    <SettingsPage title="Browser" description={PAGE_DESCRIPTION}>
      <ProfilesSection />
      <SettingsSection title="General">
        <SettingsCard>
          {MAC && <DefaultBrowserRow />}
          <LinkRow setting="web_links_in" row={BROWSER_ROWS.webLinks} />
          <LinkRow setting="local_links_in" row={BROWSER_ROWS.localLinks} />
          <LinkRow setting="agent_browser" row={BROWSER_ROWS.agentBrowser} />
          <CleanupRow />
          <SettingsRow label={BROWSER_ROWS.data.label} description={BROWSER_ROWS.data.description}>
            <Button variant="soft" size="sm" onClick={() => setClearing(true)}>
              Clear browsing data
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SearchEngineSection />
      <SitePermissionsSection />
      <ClearBrowsingDataDialog open={clearing} onOpenChange={setClearing} />
      <BrowserImportPickerDialog open={importing} onOpenChange={setImporting} />
    </SettingsPage>
  );
}
