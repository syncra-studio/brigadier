import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { ChevronRight, Phone } from "../icons";
import { errorText, run } from "../onboarding/api";
import { HERE } from "../onboarding/parts";
import { ago, clock } from "../panel/words";
import { REACH_WORDS, type Via } from "../../../shared/away";
import { useSave } from "./general";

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
const POWERS: readonly { power: Power; label: string; description: string }[] = [
  { power: "shell", label: "Shell", description: `Runs any command on ${HERE} as you.` },
  { power: "level", label: "Permission level", description: "Can set a session to Full access, so its agent then acts without asking." },
  { power: "overnight", label: "Overnight", description: "Can hand a session to its agent to run alone until someone turns it off." },
  { power: "settings", label: "Settings and accounts", description: "Can change which program Brigadier runs for an agent, or which account it uses." },
  { power: "paths", label: "Paths outside projects", description: `Can hand any file you can read on ${HERE} to an agent.` },
  // [D16, w08]: a session's tabs on the computer, live on the phone; after Take over it clicks and types there as you.
  { power: "site", label: "Live tabs", description: "Watches a session's tabs live on the phone, which can take one over to click and type there as you." },
];

const LABEL: Record<string, string> = { ...Object.fromEntries(POWERS.map((each) => [each.power, each.label])), git: "Git and pull requests" };

type Entry = { at: number; power: string; argv: string[] };

/** Heard from within this long: shown as connected now. */
const LIVE_MS = 60_000;

/** Signed in on a way now (a phone idle on a page asks nothing), or heard from lately. */
export const liveNow = (device: Device, now = Date.now()) => !!device.via || (device.seen !== null && now - device.seen < LIVE_MS);

/** "Connected on Wi-Fi" (how, when the computer knows) or "Last connected 2 h ago". */
const seenWords = (device: Device) =>
  liveNow(device) ? (device.via ? REACH_WORDS.via(device.via) : REACH_WORDS.connectedNow) : `Last connected ${ago(device.seen ?? device.paired, Date.now())}`;

/** One device as a row: its name, how it is connected or when it last was, and its model; it opens the device's dialog. `off`: the gateway is off. */
export function DeviceRow({ device, off, onOpen }: { device: Device; off: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-slot="remote-device"
      onClick={onOpen}
      className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-start hover:bg-fill-subtle focus-visible:focus-ring"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle">
        <Phone className="size-icon-sm" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-label font-medium">{device.name}</span>
        <span className="flex items-center gap-1.5 text-xs text-quiet-foreground">
          {liveNow(device) && !off && <StateDot tone="ready" />}
          {`${seenWords(device)} · ${device.model}`}
        </span>
        {!device.learned && <span className="text-xs text-warning">{REACH_WORDS.notLearned(device.name)}</span>}
      </span>
      <ChevronRight aria-hidden className="size-icon-xs shrink-0 text-quiet-foreground" />
    </button>
  );
}

/** A device opened: what it is, the powers it may also use and their Activity, Remove. */
export function DeviceDialog({ device, onClose, revoke, load }: { device: Device | null; onClose: () => void; revoke: (id: string) => void; load: () => Promise<unknown> }) {
  return (
    <Dialog open={device !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-dialog="remote-device" frame="max-w-project-dialog gap-4 p-5">
        {device && (
          <>
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-control bg-fill-subtle">
                <Phone className="size-icon-md" />
              </span>
              <div className="flex flex-col gap-0.5">
                <DialogTitle className="text-base">{device.name}</DialogTitle>
                <DialogDescription className="text-xs">{`${device.os} ${device.model} · ${seenWords(device)}`}</DialogDescription>
              </div>
            </div>
            {device.powers && <Powers device={device} powers={device.powers} load={load} />}
            <div className="flex justify-between">
              <Button variant="soft-destructive" size="sm" onClick={() => (revoke(device.id), onClose())}>
                {REACH_WORDS.remove}
              </Button>
              <Button size="sm" onClick={onClose}>
                Done
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Powers({ device, powers, load }: { device: Device; powers: Record<Power, boolean>; load: () => Promise<unknown> }) {
  const [wanted, setWanted] = useState<Partial<Record<Power, boolean>>>({});
  const [log, setLog] = useState<{ entries?: Entry[]; error?: string }>({});
  const save = useSave();
  // Read again each second while open, as the page reads its status.
  useEffect(() => {
    const read = () =>
      run(["remote", "log", device.id]).then(
        (reply) => setLog({ entries: reply.entries as Entry[] }),
        (cause: unknown) => setLog((last) => ({ ...last, error: errorText(cause) })),
      );
    void read();
    const timer = window.setInterval(() => void read(), 1000);
    return () => clearInterval(timer);
  }, [device.id]);
  const turn = (power: Power, next: boolean) => {
    setWanted((last) => ({ ...last, [power]: next }));
    save.run(() =>
      run(["remote", "device", device.id, "power", power, next ? "on" : "off"])
        .then(load)
        .finally(() => setWanted(({ [power]: _, ...rest }) => rest)),
    );
  };
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="text-label font-medium">{REACH_WORDS.powers}</div>
        <ErrorLine error={save.error} />
        <SettingsCard>
          {POWERS.map(({ power, label, description }) => (
            <SettingsRow key={power} label={label} description={description}>
              <Switch aria-label={`${label} from ${device.name}`} checked={wanted[power] ?? powers[power]} disabled={power in wanted} onCheckedChange={(next) => turn(power, next)} />
            </SettingsRow>
          ))}
        </SettingsCard>
      </div>
      <div data-slot="remote-activity" className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
        <div className="text-label font-medium">Activity</div>
        <ErrorLine error={log.error} />
        {log.entries?.length === 0 && <p className="text-xs text-quiet-foreground">Nothing yet. Signed Git actions and each use of a power from this device show here.</p>}
        {log.entries?.map((entry, index) => (
          <div key={`${entry.at}-${index}`} className="flex min-w-0 items-baseline gap-3 text-xs">
            <span className="shrink-0 text-quiet-foreground tabular-nums">
              {new Date(entry.at).toLocaleDateString([], { month: "short", day: "numeric" })} {clock(entry.at)}
            </span>
            <span className="shrink-0 text-quiet-foreground">{LABEL[entry.power] ?? "File"}</span>
            {/* Whole and unshortened, as the phone signed it. */}
            <code className="min-w-0 font-mono break-all whitespace-pre-wrap">{entry.argv.map((arg) => (/^[\w@%+=:,./!-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}</code>
          </div>
        ))}
      </div>
    </>
  );
}
