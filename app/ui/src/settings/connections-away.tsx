import { useState } from "react";

import { current, nearly, nearlyLine, pausedLine, REACH_WORDS, type Usage, used } from "../../../shared/away";
import { CONNECTION_WORDS } from "../../../shared/words";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Select, type SelectOption } from "../components/select";
import { SettingsRow } from "../components/settings-row";
import { UsageBar } from "../components/usage-bar";
import { run } from "../onboarding/api";
import { MAC } from "../onboarding/parts";
import { useSave } from "./general";

/** `remote status`'s relay: what is chosen, the address the gateway was given, and how its socket is. `closed` is null until it closes once; `usage` until the relay first says it. */
export type Relay = { mode: Mode; url: string | null; ready: boolean; room: string | null; seen: number; closed: number | null; usage: Usage | null };

export type Mode = "off" | "hosted" | "tailscale";

/** `remote status`'s tailscale: whether it is on this computer, and its tailnet address while connected. */
export type Tailscale = { installed: boolean; address: string | null };

/** `remote status`'s push: its own switch, apart from the relay's (relay-wire rev 4). */
export type Push = { on: boolean; knows_away: boolean };

/** The route choice, for Settings search: its options' names find it. */
export const ROUTE_ROW = { label: REACH_WORDS.route, description: Object.values(REACH_WORDS.routes).map((route) => route.label).join(", ") } as const;

const MODES: readonly SelectOption<Mode>[] = (["hosted", "tailscale", "off"] as const).map((value) => ({ value, ...REACH_WORDS.routes[value] }));

/** The relay's close codes the computer can do something about; 0 is the gateway's own, for no answer. */
const CLOSED: Record<number, string> = {
  0: "Can't reach the relay",
  4402: "The relay has paused this computer's connections",
  4403: "This relay doesn't admit this computer yet",
  4409: "Another computer used this computer's relay room",
};

/** This month's relayed bytes against the ceiling, and the notice from 80% and at the ceiling (or a spent budget). */
export function UsageRow({ usage: last }: { usage: Usage }) {
  const usage = current(last);
  const paused = usage.paused !== null;
  const share = usage.ceiling ? Math.min(100, (usage.used / usage.ceiling) * 100) : 0;
  const notice = paused ? pausedLine(usage.paused === "budget" ? 0 : usage.until) : nearly(usage) ? nearlyLine(usage) : null;
  return (
    <SettingsRow label={REACH_WORDS.relayUse} description={notice ? <span className={cx(paused && "text-warning")}>{notice}</span> : used(usage)}>
      {usage.ceiling > 0 && <UsageBar value={share} fill={paused || share >= 80 ? "bg-warning" : "bg-foreground"} label="Used this month" className="w-40" />}
    </SettingsRow>
  );
}

/** Settings › Connections › Reach: anywhere through Brigadier's relay, anywhere on Tailscale, or this Wi-Fi only; how its socket is. `offline`: the daemon's status can't be read now, so the last one isn't shown as current. */
export function ReachRow({ relay, tailscale, load, offline }: { relay: Relay; tailscale: Tailscale; load: () => Promise<unknown>; offline: boolean }) {
  // A choice shown before the daemon has it.
  const [picked, setPicked] = useState<Mode | null>(null);
  const save = useSave();
  const busy = picked !== null;
  const mode = picked ?? relay.mode;
  const choose = (next: Mode) => {
    if (next === relay.mode) return;
    setPicked(next);
    save.run(() =>
      run(["remote", "relay", next])
        .then(load)
        .finally(() => setPicked(null)),
    );
  };
  const relayState = busy ? CONNECTION_WORDS.connecting : relay.ready ? REACH_WORDS.routes.hosted.hint : relay.closed === null ? CONNECTION_WORDS.connecting : (CLOSED[relay.closed] ?? `The relay closed the connection (${relay.closed})`);
  const description =
    offline || busy ? (
      REACH_WORDS.routes[mode].hint
    ) : mode === "tailscale" ? (
      tailscale.address ? (
        REACH_WORDS.tailnetAt(tailscale.address)
      ) : (
        <span className="text-warning">
          {tailscale.installed ? REACH_WORDS.tailscaleSignIn : REACH_WORDS.noTailscale(MAC)}
          {!tailscale.installed && (
            <>
              {" "}
              <Button variant="link-blue" size="inline" nativeButton={false} render={<a href="https://tailscale.com/download" target="_blank" rel="noreferrer" />}>
                {REACH_WORDS.getTailscale}
              </Button>
            </>
          )}
        </span>
      )
    ) : mode === "hosted" ? (
      <span data-slot="relay-state" className={cx(!relay.ready && relay.closed !== null && "text-warning")}>
        {relayState}
      </span>
    ) : (
      REACH_WORDS.offLine(MAC)
    );
  return (
    <SettingsRow label={REACH_WORDS.route} description={description} error={save.error}>
      <Select label={REACH_WORDS.route} value={mode} options={MODES} disabled={busy || offline} onChange={choose} />
    </SettingsRow>
  );
}
