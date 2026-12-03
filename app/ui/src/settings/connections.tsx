import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { current, REACH_WORDS } from "../../../shared/away";
import { Desktop, Globe, Phone, Plug, Plus, Spinner, Warning } from "../icons";
import { House } from "../icons/tab";
import { errorText, run } from "../onboarding/api";
import { useSave } from "./general";
import { AWAY_ROW, AwaySection, type Push, type Relay, type Tailscale } from "./connections-away";
import { type Device, DevicePage, DeviceRow, liveNow } from "./connections-device";
import { PairDialog } from "./connections-pair";
import { HERE, MAC } from "../onboarding/parts";
import { SettingsPage, SettingsSection } from "./parts";

/** The Connections page's rows, for the page and for Settings search [D45]. */
export const CONNECTIONS_ROWS = {
  allow: { label: REACH_WORDS.allow, description: REACH_WORDS.lead },
  devices: { label: REACH_WORDS.phones, description: REACH_WORDS.add, section: REACH_WORDS.phones },
  away: AWAY_ROW,
  notifications: { label: REACH_WORDS.pushLabel, description: REACH_WORDS.notificationsLine, section: REACH_WORDS.prefs },
  awake: { label: `Keep ${HERE} awake`, description: REACH_WORDS.awakeLine, section: REACH_WORDS.prefs },
} as const;

/** `brigadier remote status`, as the daemon says it (lane A's M2a). */
export type Status = {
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

/** The daemon's `remote` commands; the state gallery passes a fake one. */
export type Remote = (...args: string[]) => Promise<Record<string, any>>;
const daemon: Remote = (...args) => run(["remote", ...args]);

export const HREF = "#settings/connections";
const LINUX = navigator.userAgent.includes("Linux");
const RELEASES = "https://github.com/syncra-studio/brigadier/releases/latest";
const TAILSCALE = "https://tailscale.com/download";

const STATUS_MS = 1000;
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

export type Fix = "retry" | "reinstall" | "firewall" | "tailscale";
/** Where phone access stands: its tone and line, the way the card draws, the fixes for what's wrong, and the system's own reason. */
export type Glance = { tone: "ready" | "needs" | "off"; line: string; route: keyof typeof REACH_WORDS.route; fixes: Fix[]; raw?: string; stopsPairing?: boolean };

/** Whether a phone can reach this computer now, and if not why and what fixes it, in the order it matters. */
function glanceOf(s: Status, on: boolean, error: string | null): Glance {
  if (error) return { tone: "needs", line: REACH_WORDS.noAnswer, route: "unavailable", fixes: ["retry"], raw: error, stopsPairing: true };
  if (!on) return { tone: "off", line: REACH_WORDS.offTitle, route: "offline", fixes: [], stopsPairing: true };
  // Why the gateway can't start, on every system: on macOS too, where D131 once left a blank code forever (D42, D46).
  if (s.port === null && s.unable) return { tone: "needs", line: REACH_WORDS.unable(MAC), route: "unavailable", fixes: LINUX ? ["retry"] : ["retry", "reinstall"], raw: s.unable, stopsPairing: true };
  if (s.port === null) return { tone: "needs", line: REACH_WORDS.starting, route: "starting", fixes: [] };
  const { relay, tailscale } = s;
  const paused = !!relay.usage && current(relay.usage).paused !== null;
  // Still connecting counts as up: the line doesn't flip on each relay try.
  const relayUp = relay.on && (relay.ready || relay.closed === null) && !paused;
  // Windows without its firewall rule (D132): this Wi-Fi and the tailnet are kept out, the relay isn't.
  if (s.firewall === false) return relayUp ? { tone: "ready", line: REACH_WORDS.relayOnly, route: "internet", fixes: ["firewall"] } : { tone: "needs", line: REACH_WORDS.firewallBlocked, route: "unavailable", fixes: ["firewall"] };
  if (s.addresses.length === 0 && !(relay.on && relay.ready)) return { tone: "needs", line: REACH_WORDS.noNetwork(MAC), route: "unavailable", fixes: [] };
  // Tailscale connected is a way from anywhere even while the relay is paused or down.
  if ((s.tailscale_on && tailscale.address) || relayUp) return { tone: "ready", line: REACH_WORDS.reachable(true, MAC), route: "internet", fixes: [] };
  if (relay.on) return { tone: "needs", line: paused ? REACH_WORDS.relayPaused : REACH_WORDS.relayDown, route: "home", fixes: s.tailscale_on ? [] : ["tailscale"] };
  if (s.tailscale_on) return { tone: "needs", line: tailscale.installed ? REACH_WORDS.tailscaleOff : REACH_WORDS.tailscaleMissing(MAC), route: "home", fixes: tailscale.installed ? [] : ["tailscale"] };
  return { tone: "ready", line: REACH_WORDS.reachable(false, MAC), route: "home", fixes: [] };
}

/** Where the pair dialog is past the code: the phone just allowed, and whether to offer away from home. */
export type Done = { phone: string; ask: boolean };

/**
 * Settings › Connections, the designer's page (D46) in the kit: Allow phone connections with where it stands and the
 * way between this computer and a phone; the phones beside Away from home; Preferences. Connect iPhone opens the pair
 * dialog: the code, the six digits, connected. Before any phone, opening the page turns connections on and opens it,
 * code already up [D111]. A phone's row opens its page (`detail`): its permissions, activity log and Remove. The
 * daemon's status, read every second while the page shows; it pushes nothing.
 */
export function ConnectionsPage({ detail, remote = daemon }: { detail?: string; remote?: Remote }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setError] = useState<string | null>(null);
  // A read that fails once (the daemon busy a moment) keeps the last status; one failing for HOLD_MS says so.
  const error = useSteady(failed, failed !== null, failed === null ? "" : "failed");
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [pairing, setPairing] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  // Revoked here, hidden until the daemon's list drops them.
  const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set());
  const save = useSave();
  const awakeSave = useSave();
  const fixSave = useSave();
  const pushSave = useSave();
  // The switch shows its new place at once, until the daemon's status has it.
  const [pushing, setPushing] = useState<boolean | null>(null);
  // Windows' prompt is up until it is answered: one at a time.
  const [asking, setAsking] = useState(false);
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
    save.run(() =>
      remote(next ? "on" : "off")
        .then(load)
        .finally(() => setWanted(null)),
    );
  };
  // Connect iPhone is the allow too: it turns connections on, then shows the code.
  const connect = () => {
    setPairing(true);
    if (!on) allow(true);
  };
  // No phone yet: opening the page is asking for the code [D111], decided at the first status of the visit only, so a
  // switch turned off stays off (even once its last phone is removed).
  const opening = useRef(false);
  useEffect(() => {
    if (!status || failed || opening.current || detail) return;
    opening.current = true;
    if (none && !status.on) connect();
  });
  const revoke = (id: string) => {
    setRevoked((last) => new Set(last).add(id));
    window.location.hash = HREF;
    save.run(() =>
      remote("revoke", id)
        .then(load)
        .catch((cause: unknown) => {
          setRevoked((last) => new Set([...last].filter((each) => each !== id)));
          throw cause;
        }),
    );
  };
  const togglePush = (next: boolean) => {
    setPushing(next);
    pushSave.run(() =>
      remote("push", next ? "on" : "off")
        .then(load)
        .finally(() => setPushing(null)),
    );
  };
  const read = status ? glanceOf(status, on, error) : null;
  // Only a fine line turning into a warning waits (a phone pairing on Windows flickered it); off or starting into a
  // problem shows at once, and the daemon not answering has waited already.
  const lastTone = useRef<Glance["tone"]>(undefined);
  const glance = useSteady(read, read?.tone === "needs" && lastTone.current === "ready" && !error, read?.line) ?? read;
  lastTone.current = glance?.tone;
  const unannounced = useSteady(on && status?.port != null && status.announced === false, true);
  const offline = error !== null;

  const device = detail ? devices.find((each) => each.id === detail) : undefined;
  // A phone gone (removed, or from an old link): back to the page.
  useEffect(() => {
    if (detail && status && !device) window.location.hash = HREF;
  });
  if (detail && device) return <DevicePage device={device} off={!on} remote={remote} load={load} revoke={revoke} />;

  /** A problem's fix as a button, the first one filled. */
  const fixButton = (fix: Fix, first: boolean) => {
    const variant = first ? "default" : "secondary";
    if (fix === "reinstall" || (fix === "tailscale" && !status?.tailscale.installed))
      return (
        <Button key={fix} size="sm" variant={variant} nativeButton={false} render={<a href={fix === "reinstall" ? RELEASES : TAILSCALE} target="_blank" rel="noreferrer" />}>
          {fix === "reinstall" ? REACH_WORDS.reinstall : REACH_WORDS.setUpTailscale}
        </Button>
      );
    const act = {
      retry: () => fixSave.run(() => (error ? load() : remote("on").then(load))),
      firewall: () => {
        setAsking(true);
        fixSave.run(() =>
          remote("firewall")
            .then(load)
            .finally(() => setAsking(false)),
        );
      },
      tailscale: () => fixSave.run(() => remote("tailscale", "on").then(load)),
    }[fix];
    return (
      <Button key={fix} size="sm" variant={variant} disabled={fix === "firewall" && asking} onClick={act}>
        {{ retry: REACH_WORDS.retry, firewall: REACH_WORDS.firewallAllow, tailscale: REACH_WORDS.setUpTailscale }[fix]}
      </Button>
    );
  };
  const standing = glance && <Standing glance={glance} fixButton={fixButton} error={fixSave.error ?? save.error} extra={unannounced && REACH_WORDS.unannounced} />;
  const live = devices.filter((each) => liveNow(each)).length;
  const addButton = (
    <Button disabled={offline} onClick={connect}>
      <Plus aria-hidden />
      {REACH_WORDS.add}
    </Button>
  );
  return (
    <SettingsPage title="Connections" description={REACH_WORDS.lead} actions={status && !none && addButton}>
      {/* The phones beside Away from home where there's room, as the designer drew them (D46). */}
      <div className="@container flex flex-col gap-10">
        <SettingsSection setting={CONNECTIONS_ROWS.allow.label}>
          <SettingsCard split={false} className="flex-row gap-5 p-4">
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-lg font-medium">{REACH_WORDS.allow}</h2>
                <Switch aria-label={CONNECTIONS_ROWS.allow.label} checked={on} disabled={!status || wanted !== null || offline} onCheckedChange={allow} />
              </div>
              {standing}
            </div>
            <Route name={status?.name ?? ""} glance={glance} />
          </SettingsCard>
        </SettingsSection>
        {status && (
          <div className="grid items-start gap-10 @reading:grid-cols-2 @reading:gap-5">
            <SettingsSection title={CONNECTIONS_ROWS.devices.label} setting={CONNECTIONS_ROWS.devices.label} aside={!none && REACH_WORDS.counted(live, devices.length)}>
              <SettingsCard className={cx(!on && !none && "opacity-disabled")}>
                {none ? (
                  <div className="flex flex-col items-start gap-3 p-4">
                    <Phone aria-hidden className="size-icon-lg text-link" />
                    <div className="flex flex-col gap-1">
                      <div className="text-base font-medium">{REACH_WORDS.firstTitle}</div>
                      <div className="text-label text-quiet-foreground">{REACH_WORDS.firstLine(MAC)}</div>
                    </div>
                    {addButton}
                  </div>
                ) : (
                  devices.map((each) => <DeviceRow key={each.id} device={each} off={!on} />)
                )}
              </SettingsCard>
            </SettingsSection>
            {/* The line sits under the card, so both headers are one line and the two cards' tops are level (D49). */}
            <SettingsSection title={AWAY_ROW.label} setting={AWAY_ROW.label}>
              <AwaySection relay={status.relay} tailscale={status.tailscale} tailscaleOn={status.tailscale_on} remote={remote} load={load} offline={offline} off={!on} />
              {(status.relay.on || status.tailscale_on) && <p className="px-1 text-label text-quiet-foreground">{REACH_WORDS.awayLine}</p>}
            </SettingsSection>
          </div>
        )}
        {status && (
          <SettingsSection title={REACH_WORDS.prefs} setting={REACH_WORDS.prefs}>
            <SettingsCard split={false} className={cx("grid gap-px bg-divider", status.awake !== null && "grid-cols-2")}>
              <SettingsRow
                className="bg-card"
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
                <SettingsRow className="bg-card" label={CONNECTIONS_ROWS.awake.label} description={CONNECTIONS_ROWS.awake.description} error={awakeSave.error}>
                  <Switch aria-label={CONNECTIONS_ROWS.awake.label} checked={status.awake} disabled={offline} onCheckedChange={(next) => awakeSave.run(() => remote("awake", next ? "on" : "off").then(load))} />
                </SettingsRow>
              )}
            </SettingsCard>
          </SettingsSection>
        )}
      </div>
      {status && (
        <PairDialog
          open={pairing || (!error && status.pending !== null) || done !== null}
          first={none}
          status={status}
          glance={glance}
          standing={standing}
          done={done}
          setDone={setDone}
          close={() => (setPairing(false), setDone(null))}
          remote={remote}
          load={load}
          error={error}
        />
      )}
    </SettingsPage>
  );
}

/** Where phone access stands: its dot and line, the system's own reason, then the fixes. Also where the code would be, when it can't show. */
function Standing({ glance, fixButton, error, extra }: { glance: Glance; fixButton: (fix: Fix, first: boolean) => ReactNode; error: string | null; extra?: ReactNode }) {
  return (
    <div data-slot="remote-reach" className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-label">
        <StateDot tone={glance.tone} />
        <span className={cx(glance.tone === "needs" && "text-warning")}>{glance.line}</span>
      </div>
      {glance.raw && <code className="font-mono text-xs break-all text-quiet-foreground">{glance.raw}</code>}
      {extra && <p className="text-xs text-warning">{extra}</p>}
      {glance.fixes.length > 0 && <div className="flex flex-wrap gap-2">{glance.fixes.map((fix, at) => fixButton(fix, at === 0))}</div>}
      <ErrorLine error={error} />
    </div>
  );
}

const ROUTE_ICON: Record<Glance["route"], ComponentType<{ className?: string }>> = { home: House, internet: Globe, offline: Plug, unavailable: Warning, starting: Spinner };

/** The way between this computer and a phone: this computer, how (home Wi-Fi, the internet, off, unavailable, starting), the iPhone. */
function Route({ name, glance }: { name: string; glance: Glance | null }) {
  const way = glance?.route ?? "starting";
  const up = glance?.tone === "ready";
  const node = (Icon: ComponentType<{ className?: string }>, label: string, tint?: string) => (
    <div className="flex w-24 flex-col items-center gap-2">
      <span className={cx("flex size-10 items-center justify-center rounded-control border border-divider bg-card", tint)}>
        <Icon className="size-icon-md" />
      </span>
      <span className="w-full truncate text-center text-xs">{label}</span>
    </div>
  );
  const line = <span className={cx("mb-6 h-px flex-1", up ? "bg-link" : "bg-divider")} />;
  return (
    <div aria-hidden className="flex basis-2/5 items-center rounded-surface bg-surface-under px-3 py-5">
      {node(Desktop, name)}
      {line}
      {node(ROUTE_ICON[way], REACH_WORDS.route[way], up ? "text-link" : glance?.tone === "needs" ? "text-warning" : "text-quiet-foreground")}
      {line}
      {node(Phone, REACH_WORDS.iphone)}
    </div>
  );
}
