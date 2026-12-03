import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { current, REACH_WORDS } from "../../../shared/away";
import { checkWords, codeWords, CONNECTION_WORDS } from "../../../shared/words";
import { CheckCircle, ChevronRight, Globe, Moon, Phone, Plus, Reload } from "../icons";
import { Camera, Lock } from "../icons/browser";
import { errorText, run } from "../onboarding/api";
import { useSave } from "./general";
import { AWAY_ROW, AwaySection, type Push, type Relay, type Tailscale } from "./connections-away";
import { type Device, DeviceDialog, DeviceRow, liveNow } from "./connections-device";
import { HERE, MAC } from "../onboarding/parts";
import { SettingsPage, SettingsSection } from "./parts";

/** The Connections page's rows, for the page and for Settings search (the reference's words, design §1) [D45]. */
export const CONNECTIONS_ROWS = {
  allow: { label: REACH_WORDS.allow, description: REACH_WORDS.emptyTitle(MAC) },
  away: AWAY_ROW,
  devices: { label: REACH_WORDS.phones, description: REACH_WORDS.add, section: REACH_WORDS.phones },
  notifications: { label: REACH_WORDS.pushLabel, description: REACH_WORDS.notificationsLine, section: REACH_WORDS.onThis(MAC) },
  awake: { label: `Keep ${HERE} awake`, description: "While it's plugged in, so your phone can always reach it", section: REACH_WORDS.onThis(MAC) },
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
  /** Tailscale's own switch, apart from the relay's [D11]. */
  tailscale_on: boolean;
  /** Windows: whether Windows Firewall lets phones in to the gateway; null elsewhere, or before it first starts. */
  firewall: boolean | null;
  /** Why the gateway last failed to start, in the daemon's words. */
  unable: string | null;
  /** Whether this network is told of the computer while the gateway runs (Linux without Avahi: no). */
  announced: boolean;
};

/** Where the pair card is: the QR, then "connected" with the phone's name. The check is the daemon's `pending`. `page`: paired from the card on the page, which keeps it until it's dismissed. */
type Step = { at: "qr" } | { at: "connected"; phone: string; ask?: boolean; page?: boolean };

const STATUS_MS = 1000;
// A fresh offer this long before the shown one expires.
const REFRESH_MS = 60_000;
const AUTO_MS = 10_000;
const FIRST_MS = 50;
// A warning or a failed read shows once it has held this long: a state that flips back sooner never flickers the page.
const HOLD_MS = 3000;

/** `value`, but while `hold` only once it has stayed the same (by `key`) for HOLD_MS; the last one shown until then. */
function useSteady<T>(value: T, hold: boolean, key = String(value)): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!hold) return setShown(value);
    const timer = window.setTimeout(() => setShown(value), HOLD_MS);
    return () => clearTimeout(timer);
  }, [key, hold]);
  return hold ? shown : value;
}

const remote = (...args: string[]) => run(["remote", ...args]);

/** Whether a phone can reach this computer now, and if not why (the status card's headline while on). */
function reach({ on, port, addresses, relay, tailscale, tailscale_on, unable, firewall }: Status): [tone: "ready" | "needs" | "off", line: string] {
  if (!on) return ["off", REACH_WORDS.offTitle];
  // Off macOS (D131): why the gateway can't start there, e.g. an older Linux.
  if (port === null && unable && !MAC) return ["needs", unable];
  // On, but the gateway isn't listening yet (or failed to start): nothing can reach it.
  if (port === null) return ["needs", CONNECTION_WORDS.connecting];
  // Windows without its firewall rule (D132): this Wi-Fi and the tailnet are kept out, the relay isn't.
  if (firewall === false) {
    // Still connecting counts as up, as below: the line doesn't flip on each relay try.
    const relayUp = relay.on && (relay.ready || relay.closed === null) && !(relay.usage && current(relay.usage).paused !== null);
    return relayUp ? ["ready", REACH_WORDS.relayOnly] : ["needs", REACH_WORDS.firewallBlocked];
  }
  // No address to be found at, and no relay carrying it: no phone can reach it.
  if (addresses.length === 0 && !(relay.on && relay.ready)) return ["needs", REACH_WORDS.noNetwork(MAC)];
  // Tailscale connected is a way from anywhere even while the relay is paused or down.
  if (tailscale_on && tailscale.address) return ["ready", REACH_WORDS.reachable(true, MAC)];
  if (relay.on) {
    if (relay.usage && current(relay.usage).paused !== null) return ["needs", REACH_WORDS.relayPaused];
    return relay.ready || relay.closed === null ? ["ready", REACH_WORDS.reachable(true, MAC)] : ["needs", REACH_WORDS.relayDown];
  }
  if (tailscale_on) return ["needs", tailscale.installed ? REACH_WORDS.tailscaleOff : REACH_WORDS.tailscaleMissing(MAC)];
  return ["ready", REACH_WORDS.reachable(false, MAC)];
}

const TILE = { ready: "bg-success-wash text-success", needs: "bg-warning-wash text-warning", off: "bg-fill-subtle text-quiet-foreground" } as const;

/**
 * Settings › Connections [D45, beat-competitors D128, phone-polish D105]: before any phone, the pair card with its code
 * already up (opening the page turns connections on, D111); after, one row saying whether a phone can reach this
 * computer, the phones as rows with Add phone, Away from home, On this computer and If something's off. The check
 * and "connected" show in the card that showed the code. The daemon's status, read every second while the page shows;
 * it pushes nothing.
 */
export function ConnectionsPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setError] = useState<string | null>(null);
  // A read that fails once (the daemon busy a moment) keeps the last status; one failing for HOLD_MS says so.
  const error = useSteady(failed, failed !== null, failed === null ? "" : "failed");
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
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
  // No phone yet: opening the page is asking for the code [D111], decided at the first status of the visit only, so a
  // switch turned off stays off (even once its last phone is removed).
  const opening = useRef(false);
  useEffect(() => {
    if (!status || failed || opening.current) return;
    opening.current = true;
    if (none && !status.on) allow(true);
  });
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
  // Add phone is the allow too: it turns connections on, then shows the QR.
  const connect = () => {
    setStep({ at: "qr" });
    if (!on) allow(true);
  };
  const togglePush = (next: boolean) => {
    setPushing(next);
    pushSave.run(() => remote("push", next ? "on" : "off").then(load).finally(() => setPushing(null)));
  };
  // While status can't be read the last glance would be stale: the error line says what is wrong instead.
  const read = status && !error ? reach(status) : null;
  const glance = useSteady(read, read?.[0] === "needs", read?.join());
  const tone = glance && on ? glance[0] : "off";
  const unannounced = useSteady(on && status?.port != null && status.announced === false, true);
  const live = devices.filter((device) => liveNow(device)).length;
  const offline = error !== null;
  // The card stays on the page from the first code until its "connected" is dismissed.
  const page = none || (step?.at === "connected" && step.page === true);
  const firewall = status?.firewall === false && (
    <SettingsRow label={REACH_WORDS.firewall} description={REACH_WORDS.firewallLine} error={firewallSave.error}>
      <Button size="sm" variant="secondary" disabled={asking} onClick={allowFirewall}>
        {REACH_WORDS.firewallAllow}
      </Button>
    </SettingsRow>
  );
  return (
    <SettingsPage title="Connections">
      <SettingsSection setting={CONNECTIONS_ROWS.allow.label}>
        {/* Before any phone the pair card says it, once. */}
        {!(status && page) && <ErrorLine error={error} />}
        {status && page && (
          <SettingsCard>
            <PairCard status={on ? status : { ...status, offer: null }} step={step} setStep={setStep} load={load} error={error ?? save.error} page />
            {/* Why no phone can reach it yet (the gateway starting, no network, a Linux reason), under the code. */}
            {tone === "needs" && glance && <p className="px-5 pb-4 text-label text-warning">{glance[1]}</p>}
            {/* No Bonjour here (Linux without Avahi): a typed code can't find it, so the QR or the relay must. */}
            {unannounced && <p className="px-5 pb-4 text-label text-warning">{REACH_WORDS.unannounced}</p>}
            {/* Turning on failed: the switch isn't on this card, so its own Try again. */}
            {!on && save.error && (
              <div className="px-5 pb-4">
                <Button size="sm" variant="secondary" onClick={() => allow(true)}>
                  {REACH_WORDS.retry}
                </Button>
              </div>
            )}
            {firewall}
          </SettingsCard>
        )}
        {status && !page && (
          <SettingsCard>
            <div data-slot="remote-reach" className="flex items-center gap-4 p-4">
              <span className={cx("flex size-11 shrink-0 items-center justify-center rounded-surface", TILE[tone])}>
                <Phone className="size-icon-lg" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="text-base font-medium">{on ? (glance?.[1] ?? REACH_WORDS.emptyTitle(MAC)) : REACH_WORDS.offTitle}</div>
                <div className="text-label text-quiet-foreground">
                  {!on ? REACH_WORDS.offHint : status.relay.on || status.tailscale_on ? REACH_WORDS.awayLine : REACH_WORDS.counted(live, devices.length)}
                  {unannounced && <span className="block">{REACH_WORDS.unannounced}</span>}
                </div>
                <ErrorLine error={save.error} />
              </div>
              <Switch aria-label={CONNECTIONS_ROWS.allow.label} checked={on} disabled={wanted !== null} onCheckedChange={allow} />
            </div>
            {firewall}
          </SettingsCard>
        )}
      </SettingsSection>
      {status && !none && (
        <SettingsSection
          title={CONNECTIONS_ROWS.devices.label}
          setting={CONNECTIONS_ROWS.devices.label}
          actions={
            <Button size="sm" variant="secondary" onClick={connect}>
              <Plus aria-hidden />
              {REACH_WORDS.add}
            </Button>
          }
        >
          <SettingsCard className={cx(!on && "opacity-disabled")}>
            {devices.map((device) => (
              <DeviceRow key={device.id} device={device} off={!on} onOpen={() => setOpened(device.id)} />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      {status && (
        <SettingsSection title={AWAY_ROW.label} setting={AWAY_ROW.label}>
          <AwaySection relay={status.relay} tailscale={status.tailscale} tailscaleOn={status.tailscale_on} load={load} offline={offline} off={!on} />
        </SettingsSection>
      )}
      {status && none && (
        <SettingsSection title={REACH_WORDS.know}>
          <SettingsCard split={false} className="grid grid-cols-3 divide-x divide-divider">
            {REACH_WORDS.knowRows(MAC).map(({ title, line }, at) => {
              const Icon = [Globe, Lock, Moon][at]!;
              return (
                <div key={title} className="flex gap-2.5 p-4">
                  <Icon aria-hidden className="mt-0.5 size-icon-sm shrink-0" />
                  <div className="flex flex-col gap-0.5">
                    <div className="text-label font-medium">{title}</div>
                    <div className="text-xs text-quiet-foreground">{line}</div>
                  </div>
                </div>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      )}
      {status && !none && (
        <SettingsSection title={CONNECTIONS_ROWS.notifications.section} setting={CONNECTIONS_ROWS.notifications.section}>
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
          </SettingsCard>
        </SettingsSection>
      )}
      {status && !none && (
        <SettingsSection title={REACH_WORDS.trouble}>
          <SettingsCard>
            {REACH_WORDS.troubleRows(MAC).map(({ title, line }, at) => {
              const Icon = [Phone, Camera, Globe][at]!;
              return (
                <Collapsible key={title}>
                  <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-start text-label font-medium focus-visible:focus-ring">
                    <Icon aria-hidden className="size-icon-sm shrink-0" />
                    <span className="flex-1">{title}</span>
                    <ChevronRight aria-hidden className="size-icon-xs shrink-0 text-quiet-foreground transition-transform group-data-panel-open:rotate-90" />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <p className="px-4 pb-3 ps-11 text-xs text-quiet-foreground">{line}</p>
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      )}
      {status && !page && <AddDialog status={status} step={step} setStep={setStep} load={load} error={error} />}
      <DeviceDialog device={devices.find((device) => device.id === opened) ?? null} onClose={() => setOpened(null)} revoke={revoke} load={load} />
    </SettingsPage>
  );
}

/** Add phone, once a phone is paired: the pair card in a dialog. The daemon's pending check opens it wherever it was left. */
function AddDialog({ status, step, setStep, load, error }: { status: Status; step: Step | null; setStep: (step: Step | null) => void; load: () => Promise<unknown>; error: string | null }) {
  const pending = error ? null : status.pending;
  return (
    <Dialog open={pending !== null || step !== null} onOpenChange={(open) => !open && !pending && setStep(null)}>
      <DialogContent data-dialog="remote-add" showCloseButton={!pending} frame="max-w-import-dialog p-0">
        <PairCard status={status} step={step ?? { at: "qr" }} setStep={setStep} load={load} error={error} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The pair card, Nimvo's setup page as one card [D105]: a square at the start (the QR, the phone asking, or the check
 * mark) beside its words; it moves from the code to the check both screens show, to "connected", in place. `page`: on
 * the page before any phone, rather than in Add phone's dialog.
 */
function PairCard({ status, step, setStep, load, error, page }: { status: Status; step: Step | null; setStep: (step: Step | null) => void; load: () => Promise<unknown>; error: string | null; page?: boolean }) {
  const act = useSave();
  // A check from before the daemon stopped answering can't be answered.
  const pending = error ? null : status.pending;
  const close = () => setStep(null);
  const Title = page ? "h2" : DialogTitle;
  const Line = page ? "p" : DialogDescription;
  const square = "flex size-48 shrink-0 items-center justify-center rounded-settings";
  const words = (title: string, line: string) => (
    <div className="flex flex-col gap-1.5">
      <Title className="text-lg font-semibold">{title}</Title>
      <Line className="text-label text-quiet-foreground">{line}</Line>
    </div>
  );
  return (
    <div data-slot="remote-pair" className="flex items-center gap-7 p-5">
      {pending ? (
        <>
          <span className={cx(square, "bg-fill-subtle")}>
            <Phone aria-hidden className="size-24" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {words(REACH_WORDS.allowTitle(pending.device), REACH_WORDS.allowLine)}
            <p data-slot="remote-check" className="font-mono text-page-title tracking-widest">
              {checkWords(pending.check)}
            </p>
            <ErrorLine error={act.error} />
            <div className="flex gap-2">
              <Button autoFocus onClick={() => act.run(() => remote("allow").then(load).then(() => setStep({ at: "connected", phone: pending.device, ask: !status.relay.on && !status.tailscale_on, page })))}>
                Allow
              </Button>
              <Button variant="secondary" onClick={() => act.run(() => remote("deny").then(load).then(close))}>
                Deny
              </Button>
            </div>
          </div>
        </>
      ) : step?.at === "connected" ? (
        <>
          <span className={cx(square, "bg-success-wash text-success")}>
            <CheckCircle aria-hidden className="size-20" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {words(REACH_WORDS.isConnected(step.phone), step.ask ? REACH_WORDS.awayAskFull(MAC) : REACH_WORDS.connectedLine)}
            <ErrorLine error={act.error} />
            {step.ask ? (
              <>
                <div className="flex gap-2">
                  <Button autoFocus onClick={() => act.run(() => remote("relay", "on").then(load).then(close))}>
                    {REACH_WORDS.awayOn}
                  </Button>
                  <Button variant="secondary" onClick={close}>
                    {REACH_WORDS.onlyHome}
                  </Button>
                </div>
                <p className="text-xs text-quiet-foreground">{page ? REACH_WORDS.changeBelow : REACH_WORDS.changeLater}</p>
              </>
            ) : (
              <div>
                <Button autoFocus onClick={close}>
                  {CONNECTION_WORDS.done}
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <Offer status={status} load={load} error={error}>
          {words(page ? REACH_WORDS.pairTitle : REACH_WORDS.addTitle, REACH_WORDS.pairLine(MAC))}
          <ol className="flex flex-col gap-2.5">
            {(page ? REACH_WORDS.pairSteps : REACH_WORDS.addSteps).map((line, at) => (
              <li key={line} className="flex items-center gap-3 text-label">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-fill-subtle text-xs">{at + 1}</span>
                {line}
              </li>
            ))}
          </ol>
        </Offer>
      )}
    </div>
  );
}

/** The QR the daemon drew, a fresh one 60 s before it expires, on refresh, and after a reused one; its typed code on asking. */
function Offer({ status, load, error, children }: { status: Status; load: () => Promise<unknown>; error: string | null; children: ReactNode }) {
  const [typed, setTyped] = useState(false);
  const fresh = useSave();
  // Kept while the card shows: the fresh offer clears the daemon's warning at once.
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
  // No QR yet (connections just turned on, the gateway starting): read status at once, not at the next second.
  useEffect(() => {
    if (offer || error || !status.on || status.unable) return;
    const timer = window.setTimeout(() => void load(), FIRST_MS);
    return () => clearTimeout(timer);
  });
  return (
    <>
      {/* While polls fail the shown offer may be gone (a restart drops it): no QR to scan. */}
      {offer && !error ? (
        // The daemon's SVG as an image, never as markup.
        <img data-slot="remote-qr" alt="Pairing QR code" className="size-48 shrink-0 rounded-settings" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(offer.svg)}`} />
      ) : (
        <Skeleton className="size-48 shrink-0 rounded-settings" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {children}
        {reused && <p className="text-label text-warning">This code was already used, so a new one was made. Scan the new one.</p>}
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-quiet-foreground">
          {offer?.code &&
            (typed ? (
              <span data-slot="remote-code" className="font-mono text-sm tracking-wider text-foreground select-all">
                {codeWords(offer.code)}
              </span>
            ) : (
              <span>
                {REACH_WORDS.cantScan}{" "}
                <Button variant="link-blue" size="inline" onClick={() => setTyped(true)}>
                  {REACH_WORDS.showText}
                </Button>
              </span>
            ))}
          <span>· {REACH_WORDS.renews}</span>
          <Button variant="ghost" size="icon-sm" aria-label="New code" onClick={renew}>
            <Reload aria-hidden />
          </Button>
        </div>
        <ErrorLine error={error ?? fresh.error} />
      </div>
    </>
  );
}
