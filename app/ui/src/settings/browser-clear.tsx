import { type ReactNode, useEffect, useState } from "react";

import { profileCounts, reloadProfileTabs, useDefaultProfile, useProfiles } from "../browser/profiles";
import { clearSitePermissions } from "../browser/site-permissions";
import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { showToast } from "../components/toast";
import { Trash } from "../icons";
import { Camera, Images } from "../icons/browser";
import { History } from "../icons/note";
import { errorText, run } from "../onboarding/api";

/** Which profile's data a Settings page shows: clearing is each profile's own. */
export function ProfilePicker({ value, onChange }: { value: string; onChange: (profile: string) => void }) {
  const profiles = useProfiles();
  return (
    <SettingsCard>
      <SettingsRow label="Profile">
        <Select label="Profile" value={value} onChange={onChange} options={profiles.map((each) => ({ value: each.id, label: each.name }))} />
      </SettingsRow>
    </SettingsCard>
  );
}

type ClearRange = "hour" | "day" | "week" | "month" | "all";
const RANGES = [
  { value: "hour", label: "1 hour" },
  { value: "day", label: "24 hours" },
  { value: "week", label: "7 days" },
  { value: "month", label: "4 weeks" },
  { value: "all", label: "All time" },
] as const satisfies readonly { value: ClearRange; label: string }[];

const HOUR = 60 * 60 * 1000;
const SINCE: Record<ClearRange, number | null> = { hour: HOUR, day: 24 * HOUR, week: 7 * 24 * HOUR, month: 28 * 24 * HOUR, all: null };

type Kind = "history" | "cookies" | "cache" | "permissions";
type ClearRequest = { sinceMs: number | null } & Record<Kind, boolean>;

/** Picked when the dialog opens: everything but the answers the user gave sites, which have no dates to clear by. */
const PICKED: Record<Kind, boolean> = { history: true, cookies: true, cache: true, permissions: false };

/** Rust clears what it keeps; main clears Chromium's, with Rust's dates for a range (main's browser/browserClearData.ts). */
async function clearBrowsingData(profile: string, clear: ClearRequest): Promise<void> {
  const data = (args: string[]) => run(["browser", "-", ...args, "--profile", profile]);
  if (clear.history) {
    await data(["history", "clear", ...(clear.sinceMs !== null ? ["--since", String(clear.sinceMs)] : [])]);
  }
  // Local sites opened anyway ask again (main's browser/localCerts.ts forgets its copy with the cookies).
  if (clear.cookies) await data(["certs", "clear"]);
  if (clear.permissions) await clearSitePermissions(profile);
  if (!clear.cookies && !clear.cache) return;
  const dated = clear.cookies && clear.sinceMs !== null ? await data(["dates", "since", String(clear.sinceMs)]) : null;
  await window.brigadierShell.profiles("clear", { profile, clear: { sinceMs: clear.sinceMs, cookies: clear.cookies, cache: clear.cache, dated } });
  if (clear.cookies && clear.sinceMs === null) await data(["dates", "clear"]);
}

function sitesLine(count: number | null | undefined): string {
  if (count === undefined || count === null) return "Signs you out of most sites.";
  if (count === 0) return "No site keeps any now.";
  return `Kept for ${count} ${count === 1 ? "site" : "sites"} now. Signs you out of most of them.`;
}

/** Clear browsing data: a time range and what to remove from Brigadier's browser, starting on `profile`. */
export function ClearBrowsingDataDialog({ profile, open, onOpenChange, onCleared }: { profile?: string; open: boolean; onOpenChange: (open: boolean) => void; onCleared?: () => void }) {
  const fallback = useDefaultProfile();
  const [clearing, setClearing] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !clearing && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Clear browsing data</DialogTitle>
          <DialogDescription className="sr-only">Choose a time range and what to remove from Brigadier's browser.</DialogDescription>
        </DialogHeader>
        {/* Made each time it opens, so it starts from the usual picks. */}
        {open && (
          <ClearForm
            opened={profile ?? fallback.id}
            clearing={clearing}
            setClearing={setClearing}
            onDone={() => {
              onCleared?.();
              onOpenChange(false);
            }}
            onCancel={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ClearForm({ opened, clearing, setClearing, onDone, onCancel }: { opened: string; clearing: boolean; setClearing: (on: boolean) => void; onDone: () => void; onCancel: () => void }) {
  const [profile, setProfile] = useState(opened);
  const [range, setRange] = useState<ClearRange>("hour");
  const [picked, setPicked] = useState(PICKED);
  const [sites, setSites] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSites(undefined);
    profileCounts(profile).then(
      ({ signIns }) => live && setSites(signIns),
      () => live && setSites(null),
    );
    return () => {
      live = false;
    };
  }, [profile]);
  const kinds: { kind: Kind; icon: ReactNode; label: string; detail: string }[] = [
    { kind: "history", icon: <History />, label: "Browsing history", detail: "Clears visited pages and recent sites for the chosen time range. Bookmarks stay." },
    { kind: "cookies", icon: <Trash />, label: "Cookies and site data", detail: sitesLine(sites) },
    { kind: "cache", icon: <Images />, label: "Cached images and files", detail: "All of it, whatever the time range. Pages may load more slowly the next time." },
    { kind: "permissions", icon: <Camera />, label: "Site permissions", detail: "All of them, whatever the time range. Sites ask again for your camera, microphone and location." },
  ];
  const clear = () => {
    const since = SINCE[range];
    const request: ClearRequest = { sinceMs: since === null ? null : Date.now() - since, ...picked };
    setClearing(true);
    setError(null);
    clearBrowsingData(profile, request).then(
      () => {
        if (request.cookies) reloadProfileTabs(profile);
        setClearing(false);
        showToast("Browsing data deleted", { tone: "success" });
        onDone();
      },
      (cause: unknown) => {
        setClearing(false);
        setError(errorText(cause));
      },
    );
  };
  return (
    <>
      <ProfilePicker value={profile} onChange={setProfile} />
      <Segmented label="Time range" value={range} options={RANGES} onChange={setRange} />
      <SettingsCard inset>
        {kinds.map(({ kind, icon, label, detail }) => (
          <label key={kind} className="flex min-h-14 cursor-pointer items-center gap-3 py-2">
            <span aria-hidden className="flex shrink-0 text-muted-foreground svg:size-icon-md">
              {icon}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-label">{label}</span>
              <span className="text-xs text-muted-foreground">{detail}</span>
            </span>
            <Checkbox checked={picked[kind]} onCheckedChange={(checked) => setPicked((shown) => ({ ...shown, [kind]: checked }))} />
          </label>
        ))}
      </SettingsCard>
      <p className="text-xs text-muted-foreground">Other profiles aren't touched.</p>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="ghost" disabled={clearing} onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={clearing || !Object.values(picked).some(Boolean)} onClick={clear}>
          {clearing ? "Deleting…" : "Delete data"}
        </Button>
      </DialogFooter>
    </>
  );
}
