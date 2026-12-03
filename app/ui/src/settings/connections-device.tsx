import { type ComponentType, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { ChevronRight, FolderOpen, Phone, SettingsCog, ShieldExclamation, Trash } from "../icons";
import { Moon } from "../icons/composer";
import { History } from "../icons/note";
import { Grid, House } from "../icons/tab";
import { Terminal } from "../icons/thread";
import { errorText } from "../onboarding/api";
import { HERE, MAC } from "../onboarding/parts";
import { ago, clock } from "../panel/words";
import { REACH_WORDS, type Via } from "../../../shared/away";
import { useSave } from "./general";
import { HREF, type Remote } from "./connections";
import { SettingsPage, SettingsSection } from "./parts";

/** A paired device, as `remote status` lists it. `powers` is null until the daemon checks them (M3). */
export type Device = {
  id: string;
  /** How it is connected now (`remote status`), null with no stream signed in [D11]. */
  via?: Via | null;
  name: string;
  model: string;
  os: string;
  paired: number;
  /** Its last sign-in, or its signed-in session's last message. */
  seen: number | null;
  powers: Record<Power, boolean> | null;
  /** False while this phone would have no way in from away: no pass to the relay carrying this computer, or never told its tailnet address while Tailscale is the way. */
  learned: boolean;
};

type Power = "shell" | "level" | "overnight" | "settings" | "paths" | "site";

/** The powers a phone may use, each act signed by its key with no prompt, switched per device on this Mac only, and what each risks (design §4.7) [D57, phone-polish D20]. */
const POWERS: readonly { power: Power; label: string; description: string; icon: ComponentType<{ className?: string }> }[] = [
  { power: "shell", label: "Shell", description: `Runs any command on ${HERE} as you.`, icon: Terminal },
  { power: "level", label: "Permission level", description: "Can set a session to Full access, so its agent then acts without asking.", icon: ShieldExclamation },
  { power: "overnight", label: "Overnight", description: "Can hand a session to its agent to run alone until someone turns it off.", icon: Moon },
  { power: "settings", label: "Settings and accounts", description: "Can change which program Brigadier runs for an agent, or which account it uses.", icon: SettingsCog },
  { power: "paths", label: "Paths outside projects", description: `Can hand any file you can read on ${HERE} to an agent.`, icon: FolderOpen },
  // [D16, w08]: a session's tabs on the computer, live on the phone; after Take over it clicks and types there as you.
  { power: "site", label: "Live tabs", description: "Watches a session's tabs live on the phone, which can take one over to click and type there as you.", icon: Grid },
];

const LABEL: Record<string, string> = { ...Object.fromEntries(POWERS.map((each) => [each.power, each.label])), git: "Git and pull requests" };

type Entry = { at: number; power: string; argv: string[] };

/** Heard from within this long: shown as connected now. */
const LIVE_MS = 60_000;

/** Signed in on a way now (a phone idle on a page asks nothing), or heard from lately. */
export const liveNow = (device: Device, now = Date.now()) => !!device.via || (device.seen !== null && now - device.seen < LIVE_MS);

const lastSeen = (device: Device) => `Last connected ${ago(device.seen ?? device.paired, Date.now())}`;

/** One device as a row: its name and model, how it is connected or when it last was; it opens the device's page. `off`: connections are off. */
export function DeviceRow({ device, off }: { device: Device; off: boolean }) {
  const live = liveNow(device) && !off;
  return (
    <a data-slot="remote-device" href={`${HREF}/${encodeURIComponent(device.id)}`} className="flex w-full items-center gap-3 px-4 py-3 hover:bg-fill-subtle focus-visible:focus-ring">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle">
        <Phone className="size-icon-sm" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-label font-medium">{device.name}</span>
        <span className="truncate text-xs text-quiet-foreground">{device.model}</span>
        {!device.learned && <span className="text-xs text-warning">{REACH_WORDS.notLearnedTitle}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-quiet-foreground">
        {live && <StateDot tone="ready" />}
        {live ? (device.via ? REACH_WORDS.routeNames[device.via] : REACH_WORDS.connectedNow) : lastSeen(device)}
      </span>
      <ChevronRight aria-hidden className="size-icon-xs shrink-0 text-quiet-foreground" />
    </a>
  );
}

/** A phone's page under Connections: how it is connected, its permissions or its activity log, and Remove phone. */
export function DevicePage({ device, off, remote, load }: { device: Device; off: boolean; remote: Remote; load: () => Promise<unknown> }) {
  const [tab, setTab] = useState<"powers" | "log">("powers");
  const [removing, setRemoving] = useState(false);
  // Back to the list only once it's gone: the list is another page, so a failure is told here, under Remove.
  const removal = useSave();
  const live = liveNow(device) && !off;
  return (
    <SettingsPage
      mark={
        <span className="flex size-12 items-center justify-center rounded-surface border border-divider bg-card text-link">
          <Phone className="size-icon-lg" />
        </span>
      }
      title={device.name}
      description={`${device.os} · ${device.model}`}
      actions={
        <span data-slot="remote-device-state" className="flex items-center gap-2 text-label">
          <StateDot tone={live ? "ready" : "off"} />
          {live ? (device.via ? REACH_WORDS.via(device.via) : REACH_WORDS.connectedNow) : lastSeen(device)}
        </span>
      }
    >
      {!device.learned && (
        <SettingsCard>
          <div className="flex items-center gap-3 px-4 py-3">
            <House aria-hidden className="size-icon-md shrink-0 text-warning" />
            <div className="flex flex-col gap-0.5">
              <div className="text-label font-medium">{REACH_WORDS.notLearnedTitle}</div>
              <div className="text-xs text-quiet-foreground">{REACH_WORDS.notLearned(device.name)}</div>
            </div>
          </div>
        </SettingsCard>
      )}
      <Segmented
        label={device.name}
        value={tab}
        onChange={setTab}
        options={[
          { value: "powers", label: REACH_WORDS.permissions },
          { value: "log", label: REACH_WORDS.activity },
        ]}
      />
      {tab === "powers" ? device.powers && <Powers device={device} powers={device.powers} remote={remote} load={load} /> : <Activity device={device} remote={remote} />}
      <SettingsCard>
        <SettingsRow label={REACH_WORDS.remove} description={REACH_WORDS.removeLine(device.name)} error={removal.error}>
          <Button variant="soft-destructive" size="sm" onClick={() => setRemoving(true)}>
            <Trash aria-hidden />
            {REACH_WORDS.remove}
          </Button>
        </SettingsRow>
      </SettingsCard>
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={REACH_WORDS.removeAsk(device.name)} description={REACH_WORDS.removeLine(device.name)} confirm={REACH_WORDS.remove} destructive onConfirm={() => removal.run(() => remote("revoke", device.id).then(() => void (window.location.hash = HREF)))} />
    </SettingsPage>
  );
}

function Powers({ device, powers, remote, load }: { device: Device; powers: Record<Power, boolean>; remote: Remote; load: () => Promise<unknown> }) {
  const [wanted, setWanted] = useState<Partial<Record<Power, boolean>>>({});
  const save = useSave();
  const turn = (power: Power, next: boolean) => {
    setWanted((last) => ({ ...last, [power]: next }));
    save.run(() =>
      remote("device", device.id, "power", power, next ? "on" : "off")
        .then(load)
        .finally(() => setWanted(({ [power]: _, ...rest }) => rest)),
    );
  };
  return (
    <SettingsSection title={REACH_WORDS.permissions} description={REACH_WORDS.powersLine(MAC)}>
      <ErrorLine error={save.error} />
      <SettingsCard split={false} className="grid grid-cols-2 gap-px bg-divider">
        {POWERS.map(({ power, label, description, icon: Icon }) => (
          <SettingsRow
            key={power}
            className="items-start bg-card"
            label={
              <span className="flex items-center gap-2">
                <Icon aria-hidden className="size-icon-sm shrink-0 text-quiet-foreground" />
                {label}
              </span>
            }
            description={description}
          >
            <Switch aria-label={`${label} from ${device.name}`} checked={wanted[power] ?? powers[power]} disabled={power in wanted} onCheckedChange={(next) => turn(power, next)} />
          </SettingsRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

/** What the phone did here, read again each second while shown, as the page reads its status. */
function Activity({ device, remote }: { device: Device; remote: Remote }) {
  const [log, setLog] = useState<{ entries?: Entry[]; error?: string }>({});
  useEffect(() => {
    const read = () =>
      remote("log", device.id).then(
        (reply) => setLog({ entries: reply.entries as Entry[] }),
        (cause: unknown) => setLog((last) => ({ ...last, error: errorText(cause) })),
      );
    void read();
    const timer = window.setInterval(() => void read(), 1000);
    return () => clearInterval(timer);
  }, [device.id]);
  return (
    <SettingsSection title={REACH_WORDS.activity}>
      <ErrorLine error={log.error} />
      <SettingsCard data-slot="remote-activity">
        {log.entries?.length === 0 && <EmptyState variant="card" title={REACH_WORDS.activityEmpty} />}
        {log.entries?.map((entry, index) => (
          <div key={`${entry.at}-${index}`} className="flex min-w-0 items-baseline gap-4 px-4 py-3 text-xs">
            <span className="w-28 shrink-0 font-mono text-quiet-foreground tabular-nums">
              {new Date(entry.at).toLocaleDateString([], { month: "short", day: "numeric" })} {clock(entry.at)}
            </span>
            {/* Whole and unshortened, as the phone signed it. */}
            <code className="min-w-0 flex-1 font-mono break-all whitespace-pre-wrap text-foreground">{entry.argv.map((arg) => (/^[\w@%+=:,./!-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}</code>
            <span className="shrink-0 text-quiet-foreground">{LABEL[entry.power] ?? "File"}</span>
          </div>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
