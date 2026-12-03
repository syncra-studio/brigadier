import { useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ErrorLine } from "../components/error-line";
import { StateDot } from "../components/state-dot";
import { Phone } from "../icons";
import { ago } from "../panel/words";
import { REACH_WORDS, type Via } from "../../../shared/away";
import { useSave } from "./general";
import type { Remote } from "./connections";

/** A paired device, as `remote status` lists it. */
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
  /** False while this phone would have no way in from away: no pass to the relay carrying this computer, or never told its tailnet address while Tailscale is the way. */
  learned: boolean;
};

/** Heard from within this long: shown as connected now. */
const LIVE_MS = 60_000;

/** Signed in on a way now (a phone idle on a page asks nothing), or heard from lately. */
export const liveNow = (device: Device, now = Date.now()) => !!device.via || (device.seen !== null && now - device.seen < LIVE_MS);

const lastSeen = (device: Device) => `Last connected ${ago(device.seen ?? device.paired, Date.now())}`;

/**
 * One device as a row, as plain as the page (D53): its name, how it is connected or when it last was and where it works now (`away`: a way from away is up; D57), and Revoke access
 * after a short confirm. Nothing else: every paired phone has every power (D55). `off`: connections are off.
 */
export function DeviceRow({ device, off, away, remote, load }: { device: Device; off: boolean; away: boolean; remote: Remote; load: () => Promise<unknown> }) {
  const live = liveNow(device) && !off;
  const [asking, setAsking] = useState(false);
  const revoke = useSave();
  return (
    <div data-slot="remote-device" className="flex flex-col gap-1 px-4 py-3">
      <div className="flex items-center gap-3">
        <Phone aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-label font-medium">{device.name}</span>
          <span className="flex items-center gap-1.5 text-xs text-quiet-foreground">
            {live && <StateDot tone="ready" />}
            {live ? (device.via ? REACH_WORDS.via(device.via) : REACH_WORDS.connectedNow) : `Last connected ${ago(device.seen ?? device.paired, Date.now())}`}
            {` · ${away && device.learned ? REACH_WORDS.rowAway : REACH_WORDS.rowHome}`}
          </span>
          {!device.learned && <span className="text-xs text-warning">{REACH_WORDS.notLearnedTitle}</span>}
        </div>
        <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
          {REACH_WORDS.revoke}
        </Button>
      </div>
      {/* A failed revoke is told in the confirm while it's open, and under the row after. */}
      {!asking && <ErrorLine error={revoke.error} />}
      <ConfirmDialog open={asking} onOpenChange={setAsking} title={REACH_WORDS.revokeAsk(device.name)} description={REACH_WORDS.revokeLine(device.name)} confirm={REACH_WORDS.revoke} destructive onConfirm={() => revoke.run(() => remote("revoke", device.id).then(load))}>
        <ErrorLine error={revoke.error} />
      </ConfirmDialog>
    </div>
  );
}
