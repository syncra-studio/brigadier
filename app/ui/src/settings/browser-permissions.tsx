import { useState } from "react";

import { useDefaultProfile, useProfiles } from "../browser/profiles";
import { setSitePermissions, SITE_ANSWERS, SITE_DEVICES, type SiteAnswers, useSitePermissions } from "../browser/site-permissions";
import { TooltipIconButton } from "../components/icon-button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Button } from "../components/button";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Skeleton } from "../components/skeleton";
import { Trash } from "../icons";
import { BROWSER_ROWS } from "../../../shared/settings";
import { ProfilePicker } from "./browser-clear";
import { SettingsSection } from "./parts";

const { label: TITLE, description: DESCRIPTION } = BROWSER_ROWS.sitePermissions;

/** The sites with a remembered camera, microphone or location answer: `profile`'s, else those of the profile picked here. */
export function SitePermissionsSection({ profile }: { profile?: string }) {
  const profiles = useProfiles();
  const fallback = useDefaultProfile();
  const [picked, setPicked] = useState<string | null>(null);
  const shown = profile ?? profiles.find((each) => each.id === picked)?.id ?? fallback.id;
  return (
    <SettingsSection title={TITLE} setting={TITLE} description={DESCRIPTION}>
      {!profile && profiles.length > 1 && <ProfilePicker value={shown} onChange={setPicked} />}
      <SettingsCard>
        <Sites key={shown} profile={shown} />
      </SettingsCard>
    </SettingsSection>
  );
}

function Sites({ profile }: { profile: string }) {
  const { sites, error, retry } = useSitePermissions(profile);
  if (error) {
    return (
      <div className="px-4 py-3">
        <ErrorLine error={error} actions={<Button variant="soft" size="sm" onClick={retry}>Try again</Button>} />
      </div>
    );
  }
  if (!sites) {
    return (
      <div className="px-4 py-3">
        <Skeleton className="h-4 w-48" />
      </div>
    );
  }
  const rows = Object.entries(sites).sort(([a], [b]) => nameOf(a).localeCompare(nameOf(b)));
  if (rows.length === 0) return <EmptyState variant="card" title="No site has an answer yet. One you allow or refuse while browsing shows here." />;
  return rows.map(([origin, answers]) => <SiteRow key={origin} profile={profile} origin={origin} answers={answers} />);
}

/** An https site by its host; any other keeps its scheme, which tells it apart. */
const nameOf = (origin: string): string => origin.replace(/^https:\/\//, "");

function SiteRow({ profile, origin, answers }: { profile: string; origin: string; answers: SiteAnswers }) {
  const site = nameOf(origin);
  const answered = SITE_DEVICES.filter(({ device }) => answers[device]);
  return (
    <SettingsRow label={site}>
      <div className="flex flex-wrap justify-end gap-2">
        {answered.map(({ device, label, Icon }) => (
          <Select
            key={device}
            label={`${label} for ${site}`}
            icon={<Icon className="size-icon-sm shrink-0 text-muted-foreground" />}
            value={answers[device]!}
            options={SITE_ANSWERS}
            onChange={(answer) => setSitePermissions(profile, [{ origin, device, answer }])}
          />
        ))}
      </div>
      <TooltipIconButton
        tooltip={`Remove ${site}`}
        size="icon-sm"
        className="text-muted-foreground"
        onClick={() => setSitePermissions(profile, answered.map(({ device }) => ({ origin, device, answer: "ask" })))}
      >
        <Trash />
      </TooltipIconButton>
    </SettingsRow>
  );
}
