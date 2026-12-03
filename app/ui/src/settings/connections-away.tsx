import { useState } from "react";

import { current, nearly, nearlyLine, pausedLine, REACH_WORDS, type Usage, used } from "../../../shared/away";
import { CONNECTION_WORDS } from "../../../shared/words";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { UsageBar } from "../components/usage-bar";
import { MAC } from "../onboarding/parts";
import { useSave } from "./general";
import type { Remote } from "./connections";

/** `remote status`'s relay: whether it is on, the address the gateway was given, and how its socket is. `closed` is null until it closes once; `usage` until the relay first says it. */
export type Relay = { on: boolean; url: string | null; ready: boolean; room: string | null; seen: number; closed: number | null; usage: Usage | null };

/** `remote status`'s tailscale: whether it is on this computer, and its tailnet address while connected. */
export type Tailscale = { installed: boolean; address: string | null };

/** `remote status`'s push: its own switch, apart from the relay's (relay-wire rev 4). */
export type Push = { on: boolean; knows_away: boolean };

/** Away from home, for Settings search: its switches' names find it. */
export const AWAY_ROW = { label: REACH_WORDS.away, description: `${REACH_WORDS.relay}, ${REACH_WORDS.tailscale}`, section: REACH_WORDS.away } as const;

/** The relay's close codes the computer can do something about; 0 is the gateway's own, for no answer. */
const CLOSED: Record<number, string> = {
  0: "Can't reach the relay",
  4402: "The relay has paused this computer's connections",
  4403: "This relay doesn't admit this computer yet",
  4409: "Another computer used this computer's relay room",
};

/**
 * Settings › Connections › Away from home [D2, D11]: Brigadier relay and Tailscale, each its own switch; both off is the
 * same Wi-Fi only. The relay's row carries this month's use, and from 80% and at the ceiling its notice; Tailscale's its
 * address, or how to get it. `offline`: the daemon's status can't be read now, so the last one isn't shown as current.
 */
export function AwaySection({ relay, tailscale, tailscaleOn, remote, load, offline, off }: { relay: Relay; tailscale: Tailscale; tailscaleOn: boolean; remote: Remote; load: () => Promise<unknown>; offline: boolean; off: boolean }) {
  // A switch shows its new place at once, until the daemon's status has it.
  const [relayWanted, setRelayWanted] = useState<boolean | null>(null);
  const [tailWanted, setTailWanted] = useState<boolean | null>(null);
  const save = useSave();
  const relayOn = relayWanted ?? relay.on;
  const tailOn = tailWanted ?? tailscaleOn;
  const flip = (which: "relay" | "tailscale", next: boolean, set: (v: boolean | null) => void) => {
    set(next);
    save.run(() =>
      remote(which, next ? "on" : "off")
        .then(load)
        .finally(() => set(null)),
    );
  };
  const usage = relay.usage && current(relay.usage);
  const paused = usage?.paused != null;
  const share = usage?.ceiling ? Math.min(100, (usage.used / usage.ceiling) * 100) : 0;
  const notice = usage && (paused ? pausedLine(usage.paused === "budget" ? 0 : usage.until) : nearly(usage) ? nearlyLine(usage) : null);
  const relayLine =
    !relayOn || offline || relayWanted !== null ? (
      REACH_WORDS.relayLine
    ) : !relay.ready && relay.closed !== null ? (
      <span data-slot="relay-state" className="text-warning">
        {CLOSED[relay.closed] ?? `The relay closed the connection (${relay.closed})`}
      </span>
    ) : notice ? (
      <span className={cx(paused && "text-warning")}>{notice}</span>
    ) : relay.ready || usage ? (
      REACH_WORDS.relayLine
    ) : (
      CONNECTION_WORDS.connecting
    );
  const tailLine = tailscale.address ? (
    REACH_WORDS.tailnetAt(tailscale.address)
  ) : tailOn && tailscale.installed ? (
    <span className="text-warning">{REACH_WORDS.tailscaleSignIn}</span>
  ) : tailscale.installed ? (
    REACH_WORDS.tailscaleLine
  ) : (
    REACH_WORDS.noTailscale(MAC)
  );
  return (
    <SettingsCard className={cx(off && "opacity-disabled")}>
      <div>
        <SettingsRow label={REACH_WORDS.relay} description={relayLine} error={save.error}>
          <Switch aria-label={REACH_WORDS.relay} checked={relayOn} disabled={relayWanted !== null || offline || off} onCheckedChange={(next) => flip("relay", next, setRelayWanted)} />
        </SettingsRow>
        {/* This month's use under the relay's row, the designer's meter (D46). */}
        {relayOn && usage && usage.ceiling > 0 && (
          <div className="flex flex-col gap-1.5 px-4 pb-3">
            <UsageBar value={share} fill={paused || share >= 80 ? "bg-warning" : "bg-link"} label={REACH_WORDS.relayUse} className="w-full" />
            <span className="text-xs text-quiet-foreground">{used(usage)}</span>
          </div>
        )}
      </div>
      <SettingsRow label={REACH_WORDS.tailscale} description={tailLine}>
        {tailscale.installed || tailOn ? (
          <Switch aria-label={REACH_WORDS.tailscale} checked={tailOn} disabled={tailWanted !== null || offline || off} onCheckedChange={(next) => flip("tailscale", next, setTailWanted)} />
        ) : (
          <Button size="sm" variant="secondary" nativeButton={false} render={<a href="https://tailscale.com/download" target="_blank" rel="noreferrer" />}>
            {REACH_WORDS.getTailscale}
          </Button>
        )}
      </SettingsRow>
    </SettingsCard>
  );
}
