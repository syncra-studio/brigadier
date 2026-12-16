import { useState } from "react";

import { current, nearly, nearlyLine, pausedLine, REACH_WORDS, type Usage, used } from "../../../shared/away";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Radio, RadioGroup } from "../components/radio";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { StateDot } from "../components/state-dot";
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
export const AWAY_ROW = { label: REACH_WORDS.awayTitle, description: `${REACH_WORDS.relay}, ${REACH_WORDS.tailscale}`, section: REACH_WORDS.awayTitle } as const;

/** The relay's close codes the computer can do something about; 0 is the gateway's own, for no answer. */
const CLOSED: Record<number, string> = {
  0: "Can't reach the relay",
  4402: "The relay has paused this computer's connections",
  4403: "This relay doesn't admit this computer yet",
  4409: "Another computer used this computer's relay room",
};

/** How a phone reaches this computer away from home: one of the two, or neither (only at home). */
export type Way = "relay" | "tailscale";

/** Away on by `way` and the other off, or both off: the existing relay and Tailscale switches, for the card and the pair dialog alike (D57). */
export const goAway = (remote: Remote, way: Way | null) => remote("relay", way === "relay" ? "on" : "off").then(() => remote("tailscale", way === "tailscale" ? "on" : "off"));

/** The two ways as plain choices, the relay marked Recommended; each says how it stands, with its fix. `use`: this month's relay use under it. */
export function AwayChoices({ value, onChange, relay, tailscale, disabled, use = false }: { value: Way; onChange: (way: Way) => void; relay: Relay; tailscale: Tailscale; disabled?: boolean; use?: boolean }) {
  const usage = relay.usage && current(relay.usage);
  const paused = usage?.paused != null;
  const share = usage?.ceiling ? Math.min(100, (usage.used / usage.ceiling) * 100) : 0;
  const notice = usage && (paused ? pausedLine(usage.paused === "budget" ? 0 : usage.until) : nearly(usage) ? nearlyLine(usage) : null);
  const relayOn = value === "relay" && relay.on;
  const relayState = !relayOn ? null : !relay.ready && relay.closed !== null ? (CLOSED[relay.closed] ?? `The relay closed the connection (${relay.closed})`) : notice;
  const tailOn = value === "tailscale";
  const tailState = !tailscale.installed ? REACH_WORDS.tailscaleNotHere(MAC) : tailscale.address ? REACH_WORDS.tailscaleIn(tailscale.address) : tailOn ? REACH_WORDS.tailscaleSignIn : null;
  return (
    <RadioGroup aria-label={REACH_WORDS.awayTitle} value={value} disabled={disabled} onValueChange={(next) => onChange(next as Way)}>
      <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
        <Radio value="relay" className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-2 text-label font-medium">
            {REACH_WORDS.relay}
            <Badge variant="success">{REACH_WORDS.recommended}</Badge>
          </span>
          <span className="text-xs text-quiet-foreground">{REACH_WORDS.relayEasy}</span>
          {relayState && <span className={cx("text-xs", paused || relay.closed !== null ? "text-warning" : "text-quiet-foreground")}>{relayState}</span>}
          {use && relayOn && usage && (usage.ceiling > 0 || usage.paid) && (
            <>
              {usage.ceiling > 0 && <UsageBar value={share} fill={paused || share >= 80 ? "bg-warning" : "bg-link"} label={REACH_WORDS.relayUse} className="w-full" />}
              <span className="text-xs text-quiet-foreground">{used(usage)}</span>
              {!usage.paid && <span className="text-xs text-quiet-foreground">{REACH_WORDS.unlimitedSold}</span>}
            </>
          )}
        </div>
      </label>
      <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
        <Radio value="tailscale" className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-label font-medium">{REACH_WORDS.tailscale}</span>
          <span className="text-xs text-quiet-foreground">{REACH_WORDS.tailscaleOwn}</span>
          {tailState && <span className={cx("text-xs", tailOn && !tailscale.address ? "text-warning" : "text-quiet-foreground")}>{tailState}</span>}
        </div>
        {!tailscale.installed && (
          <Button size="sm" variant="secondary" nativeButton={false} render={<a href="https://tailscale.com/download" target="_blank" rel="noreferrer" />}>
            {REACH_WORDS.getTailscale}
          </Button>
        )}
      </label>
    </RadioGroup>
  );
}

/**
 * Settings › Connections › Use your iPhone away from home [D2, D11, D56, D57]: one switch, then the relay or Tailscale,
 * then in plain words where the phones work now (`works`). `offline`: the daemon's status can't be read now.
 */
export function AwaySection({ relay, tailscale, tailscaleOn, remote, load, offline, off, works }: { relay: Relay; tailscale: Tailscale; tailscaleOn: boolean; remote: Remote; load: () => Promise<unknown>; offline: boolean; off: boolean; works: boolean }) {
  // The pick shows at once, until the daemon's status has it; undefined: none pending.
  const [wanted, setWanted] = useState<Way | null | undefined>(undefined);
  const save = useSave();
  const way = wanted !== undefined ? wanted : relay.on ? "relay" : tailscaleOn ? "tailscale" : null;
  const pick = (next: Way | null) => {
    setWanted(next);
    save.run(() =>
      goAway(remote, next)
        .then(load)
        .finally(() => setWanted(undefined)),
    );
  };
  const busy = wanted !== undefined || offline || off;
  return (
    <SettingsCard className={cx(off && "opacity-disabled")}>
      <SettingsRow label={REACH_WORDS.awayTitle} description={REACH_WORDS.awayWhat(MAC)} error={save.error}>
        <Switch aria-label={REACH_WORDS.awayTitle} checked={way !== null} disabled={busy} onCheckedChange={(on) => pick(on ? "relay" : null)} />
      </SettingsRow>
      {way && <AwayChoices value={way} onChange={pick} relay={relay} tailscale={tailscale} disabled={busy} use />}
      <div data-slot="remote-away" className="flex items-center gap-2 px-4 py-3 text-label">
        <StateDot tone={works ? "ready" : way ? "needs" : "off"} />
        {works ? REACH_WORDS.worksAway : REACH_WORDS.homeOnly}
      </div>
    </SettingsCard>
  );
}
