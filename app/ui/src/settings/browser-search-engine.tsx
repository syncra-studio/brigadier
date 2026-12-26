import { useState } from "react";

import { useDefaultProfile, useProfiles } from "../browser/profiles";
import { pickSearchEngine, useSearchEngines } from "../browser/search-engines";
import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Skeleton } from "../components/skeleton";
import { BROWSER_ROWS } from "../../../shared/settings";
import { ProfilePicker } from "./browser-clear";
import { SettingsSection } from "./parts";

const { label: TITLE, description: DESCRIPTION } = BROWSER_ROWS.searchEngine;

/** What the address bar searches with: in `profile`, else in the profile picked here. */
export function SearchEngineSection({ profile }: { profile?: string }) {
  const profiles = useProfiles();
  const fallback = useDefaultProfile();
  const [picked, setPicked] = useState<string | null>(null);
  const shown = profile ?? profiles.find((each) => each.id === picked)?.id ?? fallback.id;
  const { default: chosen, engines, error, retry } = useSearchEngines(shown);
  return (
    <SettingsSection title={TITLE} setting={TITLE} description={DESCRIPTION}>
      {!profile && profiles.length > 1 && <ProfilePicker value={shown} onChange={setPicked} />}
      <SettingsCard>
        {error ? (
          <div className="px-4 py-3">
            <ErrorLine error={error} actions={<Button variant="soft" size="sm" onClick={retry}>Try again</Button>} />
          </div>
        ) : (
          <SettingsRow label="Search with">
            {engines.length === 0 ? (
              <Skeleton className="h-4 w-24" />
            ) : (
              <Select
                label={TITLE}
                value={chosen.id}
                options={engines.map(({ id, name, shortcuts }) => ({ value: id, label: name, hint: shortcuts.join(", ") || undefined }))}
                onChange={(next) => pickSearchEngine(shown, engines.find(({ id }) => id === next)!)}
              />
            )}
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
