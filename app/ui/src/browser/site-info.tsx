import { useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Select } from "../components/select";
import { Info, Warning } from "../icons";
import { Lock } from "../icons/browser";
import { siteSecurity } from "./address";
import { setSitePermissions, SITE_ANSWERS, SITE_DEVICES, type SiteDevice, useSitePermissions } from "./site-permissions";

/** What the site information popover says of each kind of page. */
const SECURITY = {
  secure: {
    label: "View site information",
    Icon: Lock,
    title: "Connection is secure",
    detail: "Passwords, card numbers and anything else you send this site stay private on the way there.",
  },
  insecure: {
    label: "Not secure, view site information",
    Icon: Warning,
    title: "Connection is not secure",
    detail: "Don't enter passwords, card numbers or other private information here: others on the network could read them.",
  },
  local: {
    label: "View site information",
    Icon: Info,
    title: "Local development server",
    detail: "This page comes from your own computer, so what you send it doesn't travel over the network.",
  },
} as const;

/**
 * The address field's start: a lock for https, "Not secure" for http, nothing on the New tab page.
 * It opens what is known of the connection, and the site's remembered answers in `profile` (none in a temporary one).
 */
export function SiteInfo({ url, profile }: { url: string; profile: string | undefined }) {
  const security = siteSecurity(url);
  if (!security) return null;
  const { label, Icon, title, detail } = SECURITY[security];
  let host = url;
  let origin = "";
  try {
    ({ host, origin } = new URL(url));
  } catch {
    // siteSecurity read it already.
  }
  return (
    <Popover>
      <PopoverTrigger
        render={
          <TooltipIconButton
            tooltip={label}
            size="icon-md"
            data-slot="browser-site-info"
            data-security={security}
            className={cx(
              "shrink-0 rounded-capsule",
              security === "insecure" && "w-auto gap-1 px-2 text-xs text-destructive",
            )}
          />
        }
      >
        <Icon />
        {security === "insecure" && <span aria-hidden>Not secure</span>}
      </PopoverTrigger>
      {/* What is known of the page's connection: its host and whether it is secure, then what the site may use. */}
      <PopoverContent align="start" aria-label="Site information" padded={false} className="w-browser-site-info p-3">
        <p className="truncate text-label font-medium">{host}</p>
        <div className="mt-3 flex items-start gap-2">
          <Icon aria-hidden className={cx("mt-0.5 size-icon-md shrink-0", security === "insecure" && "text-destructive")} />
          <div className="min-w-0">
            <p className="text-label">{title}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
          </div>
        </div>
        {profile && origin && <SiteAnswersList key={`${profile} ${origin}`} profile={profile} origin={origin} />}
      </PopoverContent>
    </Popover>
  );
}

/** The site's remembered answers, each to change; one just set to Ask stays till the popover closes. */
function SiteAnswersList({ profile, origin }: { profile: string; origin: string }) {
  const { sites, error } = useSitePermissions(profile);
  const [changed, setChanged] = useState<SiteDevice[]>([]);
  const answers = sites?.[origin] ?? {};
  const shown = SITE_DEVICES.filter(({ device }) => answers[device] || changed.includes(device));
  if (error) return <ErrorLine error={error} className="mt-3" />;
  if (shown.length === 0) return null;
  return (
    <>
      <ul className="mt-3 flex flex-col gap-1.5">
        {shown.map(({ device, label, Icon }) => (
          <li key={device} className="flex items-center gap-2 text-label">
            <Icon aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">{label}</span>
            <Select
              label={label}
              value={answers[device] ?? "ask"}
              options={SITE_ANSWERS}
              onChange={(answer) => {
                setChanged((before) => [...before, device]);
                setSitePermissions(profile, [{ origin, device, answer }]);
              }}
            />
          </li>
        ))}
      </ul>
      {changed.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Reload the page to apply the change.</p>}
    </>
  );
}
