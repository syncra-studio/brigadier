import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { current, REACH_WORDS } from "../../../shared/away";
import { checkWords, codeWords, CONNECTION_WORDS } from "../../../shared/words";
import { CheckCircle, ChevronRight, Phone, Plus, Reload } from "../icons";
import { errorText, run } from "../onboarding/api";
import { useSave } from "./general";
import { type Push, type Relay, ReachRow, ROUTE_ROW, type Tailscale, UsageRow } from "./connections-away";
import { type Device, DeviceDialog, DeviceTile, liveNow } from "./connections-device";
import { HERE, MAC } from "../onboarding/parts";
import { SettingsPage, SettingsSection } from "./parts";

/** The Connections page's rows, for the page and for Settings search (the reference's words, design §1) [D45]. */
export const CONNECTIONS_ROWS = {
  allow: { label: REACH_WORDS.allow, description: REACH_WORDS.emptyTitle(MAC) },
  route: ROUTE_ROW,
  devices: { label: REACH_WORDS.phones, description: REACH_WORDS.connect, section: REACH_WORDS.phones },
  notifications: { label: "Notifications", description: REACH_WORDS.notificationsLine, section: "More" },
  awake: { label: `Keep ${HERE} awake`, description: "While it's plugged in, so your phone can always reach it", section: "More" },
} as const;

/** `brigadier remote status`, as the daemon says it (lane A's M2a). */
type Status = {
  on: boolean;
  port: number | null;
  /** Where a phone finds this computer: its local-network addresses, and its tailnet one while Tailscale is the way. */
  addresses: string[];
  name: string;
  offer: { url: string; code: string | null; svg: string; expires: number } | null;
  pending: { device: string; check: string } | null;
  warning: "reused" | null;
  devices: Device[];
  /** null until the daemon can hold the Mac awake for the phone (M5): the toggle hides. */
  awake: boolean | null;
  relay: Relay;
  push: Push;
  tailscale: Tailscale;
  /** Windows: whether Windows Firewall lets phones in to the gateway; null elsewhere, or before it first starts. */
  firewall: boolean | null;
  /** Why the gateway last failed to start, in the daemon's words. */
  unable: string | null;
  /** Whether this network is told of the computer while the gateway runs (Linux without Avahi: no). */
  announced: boolean;
};

/** Where Connect a phone is: the QR, then "connected" with the phone's name. The check is the daemon's `pending`. */
type Step = { at: "qr" } | { at: "connected"; phone: string };

const STATUS_MS = 1000;
// A fresh offer this long before the shown one expires.
const REFRESH_MS = 60_000;
const AUTO_MS = 10_000;

const remote = (...args: string[]) => run(["remote", ...args]);

/** Whether a phone can reach this computer now, and if not why (the status card's headline while on). */
function reach({ on, port, addresses, relay, tailscale, unable, firewall }: Status): [tone: "ready" | "needs" | "off", line: string] {
  if (!on) return ["off", REACH_WORDS.offTitle];
  // Off macOS (D131): why the gateway can't start there, e.g. an older Linux.
  if (port === null && unable && !MAC) return ["needs", unable];
  // On, but the gateway isn't listening yet (or failed to start): nothing can reach it.
  if (port === null) return ["needs", CONNECTION_WORDS.connecting];
  // Windows without its firewall rule (D132): this Wi-Fi and the tailnet are kept out, the relay isn't.
  if (firewall === false) {
    const relayUp = relay.mode === "hosted" && relay.ready && !(relay.usage && current(relay.usage).paused !== null);
    return relayUp ? ["ready", REACH_WORDS.relayOnly] : ["needs", REACH_WORDS.firewallBlocked];
  }
  // No address to be found at, and no relay carrying it: no phone can reach it.
  if (addresses.length === 0 && !(relay.mode === "hosted" && relay.ready)) return ["needs", REACH_WORDS.noNetwork(MAC)];
  if (relay.mode === "hosted") {
    if (relay.usage && current(relay.usage).paused !== null) return ["needs", REACH_WORDS.relayPaused];
    return relay.ready || relay.closed === null ? ["ready", REACH_WORDS.reachable("hosted", MAC)] : ["needs", REACH_WORDS.relayDown];
  }
  if (relay.mode === "tailscale") return tailscale.address ? ["ready", REACH_WORDS.reachable("tailscale", MAC)] : ["needs", tailscale.installed ? REACH_WORDS.tailscaleOff : REACH_WORDS.tailscaleMissing(MAC)];
  return ["ready", REACH_WORDS.reachable("off", MAC)];
}

const TILE = { ready: "bg-success-wash text-success", needs: "bg-warning-wash text-warning", off: "bg-fill-subtle text-quiet-foreground" } as const;

/**
 * Settings › Connections [D45, beat-competitors D128]: one card saying whether a phone can reach this computer, its on/off
 * and how (Reach); the paired phones as tiles beside Connect a phone; Notifications and Keep awake under More. Connect a
 * phone turns it on and shows the QR, then the check both screens show, then "connected". The daemon's status, read
 * every second while the page shows; it pushes nothing.
 */
export function ConnectionsPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // Revoked here, hidden until the daemon's list drops them.
  const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set());
  const save = useSave();
  const awakeSave = useSave();
  const firewallSave = useSave();
  const pushSave = useSave();
  // The switch shows its new place at once, until the daemon's status has it.
  const [pushing, setPushing] = useState<boolean | null>(null);
  // Windows' prompt is up until it is answered: one at a time.
  const [asking, setAsking] = useState(false);
  const allowFirewall = () => {
    setAsking(true);
    firewallSave.run(() => remote("firewall").then(load).finally(() => setAsking(false)));
  };
  // Polls, refreshes and reloads overlap: a reply older than one already shown is dropped.
  const asked = useRef(0);
  const shown = useRef(0);
  const fresh = (n: number) => n > shown.current && ((shown.current = n), true);
  const load = () => {
    const n = ++asked.current;
    return remote("status").then(
      (reply) => {
        if (!fresh(n)) return;
        const next = reply as Status;
        setStatus(next);
        setError(null);
        // Once the daemon's list drops a revoked device, stop hiding its id: the same phone may pair again.
        setRevoked((last) => (last.size ? new Set([...last].filter((id) => next.devices.some((device) => device.id === id))) : last));
      },
      (cause: unknown) => fresh(n) && setError(errorText(cause)),
    );
  };
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), STATUS_MS);
    return () => clearInterval(timer);
  }, []);
  const on = wanted ?? status?.on ?? false;
  const devices = (status?.devices ?? []).filter((device) => !revoked.has(device.id));
  const none = devices.length === 0;
  const allow = (next: boolean) => {
    setWanted(next);
    save.run(() => remote(next ? "on" : "off").then(load).finally(() => setWanted(null)));
  };
  const revoke = (id: string) => {
    setRevoked((last) => new Set(last).add(id));
    save.run(() =>
      remote("revoke", id)
        .then(load)
        .catch((cause: unknown) => {
          setRevoked((last) => new Set([...last].filter((each) => each !== id)));
          throw cause;
        }),
    );
  };
  // Asking to connect a phone is the allow: it turns connections on, then shows the QR.
  const connect = () => {
    setStep({ at: "qr" });
    if (!on) allow(true);
  };
  const togglePush = (next: boolean) => {
    setPushing(next);
    pushSave.run(() => remote("push", next ? "on" : "off").then(load).finally(() => setPushing(null)));
  };
  // While status can't be read the last glance would be stale: the error line says what is wrong instead.
  const glance = status && !error ? reach(status) : null;
  const tone = glance && on ? glance[0] : "off";
  const live = devices.filter((device) => liveNow(device)).length;
  const offline = error !== null;
  return (
    <SettingsPage title="Connections">
      <SettingsSection setting={CONNECTIONS_ROWS.allow.label}>
        <ErrorLine error={error} />
        {status && (
          <SettingsCard>
            <div data-slot="remote-reach" className="flex items-center gap-4 p-4">
              <span className={cx("flex size-11 shrink-0 items-center justify-center rounded-surface", TILE[tone])}>
                <Phone className="size-icon-lg" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="text-base font-medium">{none && (!on || tone === "ready") ? REACH_WORDS.emptyTitle(MAC) : on ? (glance?.[1] ?? REACH_WORDS.emptyTitle(MAC)) : REACH_WORDS.offTitle}</div>
                <div className="text-label text-quiet-foreground">
                  {none ? REACH_WORDS.emptyLine : on ? REACH_WORDS.counted(live, devices.length) : REACH_WORDS.offHint}
                  {on && status.port !== null && status.announced === false && <span className="block">{REACH_WORDS.unannounced}</span>}
                </div>
                <ErrorLine error={save.error} />
              </div>
              {(!none || on) && <Switch aria-label={CONNECTIONS_ROWS.allow.label} checked={on} disabled={wanted !== null} onCheckedChange={allow} />}
            </div>
            {status.firewall === false && (
              <SettingsRow label={REACH_WORDS.firewall} description={REACH_WORDS.firewallLine} error={firewallSave.error}>
                <Button size="sm" variant="secondary" disabled={asking} onClick={allowFirewall}>
                  {REACH_WORDS.firewallAllow}
                </Button>
              </SettingsRow>
            )}
            {on && <ReachRow relay={status.relay} tailscale={status.tailscale} load={load} offline={offline} />}
          </SettingsCard>
        )}
      </SettingsSection>
      {status && (
        <SettingsSection title={none ? undefined : CONNECTIONS_ROWS.devices.label} setting={CONNECTIONS_ROWS.devices.label}>
          <div className={cx("grid gap-3", none ? "grid-cols-1" : "grid-cols-3", !on && !none && "opacity-disabled")}>
            {devices.map((device) => (
              <DeviceTile key={device.id} device={device} off={!on} onOpen={() => setOpened(device.id)} />
            ))}
            <button
              type="button"
              autoFocus={none}
              onClick={connect}
              className={cx(
                "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-settings border border-dashed border-border p-4 text-label text-quiet-foreground hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring",
                none && "py-10 text-foreground",
              )}
            >
              <Plus className="size-icon-md" />
              {REACH_WORDS.connect}
            </button>
          </div>
        </SettingsSection>
      )}
      {status && !none && (
        <Collapsible open={more} onOpenChange={setMore} data-setting="More" className="flex flex-col gap-1.5">
          <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 self-start rounded-control text-sm font-medium focus-visible:focus-ring">
            More
            <ChevronRight aria-hidden className={cx("size-icon-sm text-quiet-foreground transition-transform", more && "rotate-90")} />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SettingsCard>
              <SettingsRow
                label={CONNECTIONS_ROWS.notifications.label}
                description={
                  <>
                    {CONNECTIONS_ROWS.notifications.description}
                    {status.push.knows_away === false && <span className="block">{REACH_WORDS.pushAlways}</span>}
                  </>
                }
                error={pushSave.error}
              >
                <Switch aria-label={CONNECTIONS_ROWS.notifications.label} checked={pushing ?? status.push.on} disabled={offline} onCheckedChange={togglePush} />
              </SettingsRow>
              {status.awake !== null && (
                <SettingsRow label={CONNECTIONS_ROWS.awake.label} description={CONNECTIONS_ROWS.awake.description} error={awakeSave.error}>
                  <Switch aria-label={CONNECTIONS_ROWS.awake.label} checked={status.awake} onCheckedChange={(next) => awakeSave.run(() => remote("awake", next ? "on" : "off").then(load))} />
                </SettingsRow>
              )}
              {on && status.relay.mode === "hosted" && status.relay.usage && !offline && <UsageRow usage={status.relay.usage} />}
            </SettingsCard>
          </CollapsibleContent>
        </Collapsible>
      )}
      {status && <AddDialog status={status} step={step} setStep={setStep} load={load} error={error} />}
      <DeviceDialog device={devices.find((device) => device.id === opened) ?? null} onClose={() => setOpened(null)} revoke={revoke} load={load} />
    </SettingsPage>
  );
}

/** Connect a phone as one dialog: scan, check the code, connected. The daemon's pending check opens it wherever it was left. */
function AddDialog({ status, step, setStep, load, error }: { status: Status; step: Step | null; setStep: (step: Step | null) => void; load: () => Promise<unknown>; error: string | null }) {
  const act = useSave();
  // A check from before the daemon stopped answering can't be answered: let it close.
  const pending = error ? null : status.pending;
  const close = () => setStep(null);
  return (
    <Dialog open={pending !== null || step !== null} onOpenChange={(open) => !open && !pending && close()}>
      <DialogContent data-dialog="remote-add" showCloseButton={!pending} frame="max-w-dialog gap-5 p-6 text-center">
        {pending ? (
          <>
            <div className="flex flex-col gap-1">
              <DialogTitle className="text-base">{`Allow “${pending.device}”?`}</DialogTitle>
              <DialogDescription className="text-label">Check your phone shows the same code.</DialogDescription>
            </div>
            <p data-slot="remote-check" className="font-mono text-page-title tracking-widest">
              {checkWords(pending.check)}
            </p>
            <ErrorLine error={act.error} />
            <div className="flex justify-center gap-2">
              <Button variant="secondary" onClick={() => act.run(() => remote("deny").then(load).then(close))}>
                Deny
              </Button>
              <Button onClick={() => act.run(() => remote("allow").then(load).then(() => setStep({ at: "connected", phone: pending.device })))}>Allow</Button>
            </div>
          </>
        ) : step?.at === "connected" ? (
          <>
            <CheckCircle aria-hidden className="mx-auto size-icon-lg text-success" />
            <div className="flex flex-col gap-1.5">
              <DialogTitle className="text-lg">{REACH_WORDS.isConnected(step.phone)}</DialogTitle>
              <DialogDescription>{REACH_WORDS.connectedLine}</DialogDescription>
            </div>
            <div className="flex justify-center">
              <Button onClick={close}>{CONNECTION_WORDS.done}</Button>
            </div>
          </>
        ) : (
          step && <Offer status={status} load={load} error={error} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The QR the daemon drew, a fresh one 60 s before it expires, on refresh, and after a reused one; its typed code below. */
function Offer({ status, load, error }: { status: Status; load: () => Promise<unknown>; error: string | null }) {
  const [typed, setTyped] = useState(false);
  const fresh = useSave();
  // Kept while the dialog stays open: the fresh offer clears the daemon's warning at once.
  const [reused, setReused] = useState(false);
  const asking = useRef(false);
  // When it last asked by itself: at most once per AUTO_MS, whatever the daemon's offers say.
  const renewed = useRef(0);
  const shownOne = useRef(false);
  const renew = () => {
    if (asking.current) return;
    asking.current = true;
    renewed.current = Date.now();
    fresh.run(() => remote("offer").then(load).finally(() => (asking.current = false)));
  };
  const offer = status.offer;
  // Each status tick: none yet, or about to expire; and when the daemon says the shown one was used again.
  useEffect(() => {
    if (status.warning === "reused") setReused(true);
    // A shown offer gone means a phone took it: wait for its check, so the same QR scanned again reads as reused.
    if (offer) shownOne.current = true;
    else if (shownOne.current) [shownOne.current, renewed.current] = [false, Date.now()];
    // No port yet, or still off: the gateway is still starting and refuses offers.
    const due = status.on && status.port !== null && (!offer || offer.expires - Date.now() < REFRESH_MS || status.warning === "reused");
    if (due && Date.now() - renewed.current > AUTO_MS) renew();
  });
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <DialogTitle className="text-lg">{REACH_WORDS.scan}</DialogTitle>
        <DialogDescription>{REACH_WORDS.scanLine}</DialogDescription>
      </div>
      {reused && <p className="text-label text-warning">This code was already used, so a new one was made. Scan the new one.</p>}
      <div className="flex flex-col items-center gap-2">
        {/* While polls fail the shown offer may be gone (a restart drops it): no QR to scan. */}
        {offer && !error ? (
          // The daemon's SVG as an image, never as markup.
          <img data-slot="remote-qr" alt="Pairing QR code" className="size-48 rounded-settings" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(offer.svg)}`} />
        ) : (
          <div className="size-48" />
        )}
        <div className="flex items-center gap-1">
          {offer?.code &&
            (typed ? (
              <span data-slot="remote-code" className="font-mono text-sm tracking-wider select-all">
                {codeWords(offer.code)}
              </span>
            ) : (
              <Button variant="link-blue" size="inline" onClick={() => setTyped(true)}>
                {CONNECTION_WORDS.enterCode}
              </Button>
            ))}
          <Button variant="ghost" size="icon-sm" aria-label="New code" onClick={renew}>
            <Reload aria-hidden />
          </Button>
        </div>
      </div>
      <ErrorLine error={error ?? fresh.error} />
    </>
  );
}
