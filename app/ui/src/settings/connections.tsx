import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { current, REACH_WORDS } from "../../../shared/away";
import { Plus, Reload, Spinner } from "../icons";
import { errorText, run } from "../onboarding/api";
import { useSave } from "./general";
import { AWAY_ROW, AwaySection, type Push, type Relay, type Tailscale } from "./connections-away";
import { type Device, DeviceRow } from "./connections-device";
import { PairDialog } from "./connections-pair";
import { HERE, MAC } from "../onboarding/parts";
import { SettingsPage, SettingsSection } from "./parts";

/** The Connections page's rows, for the page and for Settings search [D45]. */
const CONNECTIONS_ROWS = {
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

const LINUX = navigator.userAgent.includes("Linux");
const RELEASES = "https://github.com/syncra-studio/brigadier/releases/latest";

const STATUS_MS = 1000;
// A warning or a failed read shows once it has held this long: a state that flips back sooner never flickers the page.
const HOLD_MS = 3000;
// The status answers in milliseconds: Refresh spins one full turn so the click is seen.
const SPIN_MS = 1000;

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

export type Fix = "retry" | "reinstall" | "firewall";
/** Where phone access stands: its tone and line, the way the card draws, the fixes for what's wrong, and the system's own reason. */
export type Glance = { tone: "ready" | "needs" | "off"; line: string; fixes: Fix[]; raw?: string; stopsPairing?: boolean; away?: boolean };

/** Whether a phone can reach this computer now, and if not why and what fixes it, in the order it matters. */
function glanceOf(s: Status | null, on: boolean, error: string | null): Glance | null {
  // Not answering shows even before the first status of the visit.
  if (error) return { tone: "needs", line: REACH_WORDS.noAnswer, fixes: ["retry"], raw: error, stopsPairing: true };
  if (!s) return null;
  if (!on) return { tone: "off", line: REACH_WORDS.offTitle, fixes: [], stopsPairing: true };
  // Why the gateway can't start, on every system: on macOS too, where D131 once left a blank code forever (D42, D46).
  if (s.port === null && s.unable) return { tone: "needs", line: REACH_WORDS.unable(MAC), fixes: LINUX ? ["retry"] : ["retry", "reinstall"], raw: s.unable, stopsPairing: true };
  if (s.port === null) return { tone: "needs", line: REACH_WORDS.starting, fixes: [] };
  const { relay, tailscale } = s;
  const paused = !!relay.usage && current(relay.usage).paused !== null;
  // Still connecting counts as up: the line doesn't flip on each relay try.
  const relayUp = relay.on && (relay.ready || relay.closed === null) && !paused;
  // Windows without its firewall rule (D132): this Wi-Fi and the tailnet are kept out, the relay isn't.
  if (s.firewall === false) return relayUp ? { tone: "ready", line: REACH_WORDS.relayOnly, fixes: ["firewall"], away: true } : { tone: "needs", line: REACH_WORDS.firewallBlocked, fixes: ["firewall"], stopsPairing: true };
  if (s.addresses.length === 0 && !(relay.on && relay.ready)) return { tone: "needs", line: REACH_WORDS.noNetwork(MAC), fixes: [] };
  // Tailscale connected is a way from anywhere even while the relay is paused or down.
  if ((s.tailscale_on && tailscale.address) || relayUp) return { tone: "ready", line: REACH_WORDS.reachable(MAC), fixes: [], away: true };
  // A relay or Tailscale that isn't working yet is the away card's to say, with its fix (D57); this Wi-Fi still works.
  return { tone: "ready", line: REACH_WORDS.reachable(MAC), fixes: [] };
}

/** Where the pair dialog is past the code: the phone just allowed, whether to offer away from home, and whether that step shows (`choose`). */
export type Done = { phone: string; ask: boolean; choose?: boolean };

/**
 * Settings › Connections, the reference's plain rows in our cards (D52, D53): iPhones that can control this Mac,
 * with Add iPhone, Allow connections and where it stands (a problem is its line and fix), each phone with Revoke
 * access; then Other settings. Add opens the pair dialog: the code, the six digits, connected. Before any phone,
 * opening the page turns connections on and opens it, code already up [D111]. Refresh, beside the title, reads the
 * status at once. The
 * daemon's status, read every second while the page shows; it pushes nothing.
 */
export function ConnectionsPage({ remote = daemon, embedded = false, enabled, onPaired }: { detail?: string; remote?: Remote; embedded?: boolean; enabled?: boolean; /** Only the pair dialog, up at once, over whatever asked for it; called as it closes. */ onPaired?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setError] = useState<string | null>(null);
  // Refresh's own read: the button spins, and its failure shows at once, as the owner asked.
  const [refreshing, setRefreshing] = useState(false);
  // A read that fails once (the daemon busy a moment) keeps the last status; one failing for HOLD_MS says so.
  const error = useSteady(failed, failed !== null && !refreshing, failed === null ? "" : "failed");
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [pairing, setPairing] = useState(!!onPaired);
  const [done, setDone] = useState<Done | null>(null);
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
        setStatus(reply as Status);
        setError(null);
      },
      (cause: unknown) => fresh(n) && setError(errorText(cause)),
    );
  };
  const refresh = () => {
    setRefreshing(true);
    void Promise.all([load(), new Promise((done) => window.setTimeout(done, SPIN_MS))]).finally(() => setRefreshing(false));
  };
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), STATUS_MS);
    return () => clearInterval(timer);
  }, [enabled]);
  const on = wanted ?? status?.on ?? false;
  const devices = status?.devices ?? [];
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
    if (embedded || !status || failed || opening.current) return;
    opening.current = true;
    if (onPaired || (none && !status.on)) connect();
  });
  const togglePush = (next: boolean) => {
    setPushing(next);
    pushSave.run(() =>
      remote("push", next ? "on" : "off")
        .then(load)
        .finally(() => setPushing(null)),
    );
  };
  const read = glanceOf(status, on, error);
  // Only a fine line turning into a warning waits (a phone pairing on Windows flickered it); off or starting into a
  // problem shows at once, and the daemon not answering has waited already.
  const lastTone = useRef<Glance["tone"]>(undefined);
  const glance = useSteady(read, read?.tone === "needs" && lastTone.current === "ready" && !error, read?.line) ?? read;
  lastTone.current = glance?.tone;
  const unannounced = useSteady(on && status?.port != null && status.announced === false, true);
  const offline = error !== null;

  /** A problem's fix as a button, the first one filled. */
  const fixButton = (fix: Fix, first: boolean) => {
    const variant = first ? "default" : "secondary";
    if (fix === "reinstall")
      return (
        <Button key={fix} size="sm" variant={variant} nativeButton={false} render={<a href={RELEASES} target="_blank" rel="noreferrer" />}>
          {REACH_WORDS.reinstall}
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
    }[fix];
    return (
      <Button key={fix} size="sm" variant={variant} disabled={fixSave.busy || (fix === "firewall" && asking)} onClick={act}>
        {fixSave.busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
        {fix === "retry" ? REACH_WORDS.retry : REACH_WORDS.firewallAllow}
      </Button>
    );
  };
  const standing = glance && <Standing glance={glance} fixButton={fixButton} error={fixSave.error ?? save.error} extra={unannounced && REACH_WORDS.unannounced} />;
  // Another phone may scan a code still up and wait for Allow.
  const pairDialog = (status || onPaired) && (
    <PairDialog
      open={pairing || (!error && !!status?.pending) || done !== null}
      first={none}
      status={status}
      glance={glance}
      standing={standing}
      done={done}
      setDone={setDone}
      close={() => (setPairing(false), setDone(null), onPaired?.())}
      remote={remote}
      load={load}
      error={error}
    />
  );
  if (onPaired) return pairDialog;
  // Where the phones work now: away too only while a way from away is up.
  const works = glance?.away === true && on;
  const addButton = (
    <Button size="sm" disabled={offline} onClick={connect}>
      <Plus aria-hidden />
      {REACH_WORDS.add}
    </Button>
  );
  const refreshButton = (
    <Button variant="soft" size="sm" disabled={refreshing} aria-busy={refreshing} onClick={refresh}>
      <Reload aria-hidden className={cx(refreshing && "animate-spin motion-reduce:animate-none")} />
      {REACH_WORDS.refresh}
    </Button>
  );
  const sections = (
    <>
      <SettingsSection
        title={CONNECTIONS_ROWS.devices.label}
        setting={CONNECTIONS_ROWS.devices.label}
        actions={
          status && (
            <span className="flex items-center gap-2">
              {embedded && refreshButton}
              {addButton}
            </span>
          )
        }
      >
        <SettingsCard>
          <SettingsRow label={REACH_WORDS.allow} description={standing}>
            {!embedded && <Switch aria-label={CONNECTIONS_ROWS.allow.label} checked={on} disabled={!status || wanted !== null || offline} onCheckedChange={allow} />}
          </SettingsRow>
          {devices.map((each) => (
            <DeviceRow key={each.id} device={each} off={!on} away={works} remote={remote} load={load} />
          ))}
        </SettingsCard>
      </SettingsSection>
      {status && (
        <SettingsSection setting={AWAY_ROW.label}>
          <AwaySection relay={status.relay} tailscale={status.tailscale} tailscaleOn={status.tailscale_on} remote={remote} load={load} offline={offline} off={!on} works={works} />
        </SettingsSection>
      )}
      {status && (
        <SettingsSection title={REACH_WORDS.prefs} setting={REACH_WORDS.prefs}>
          <SettingsCard>
            {status.awake !== null && (
              <SettingsRow label={CONNECTIONS_ROWS.awake.label} description={CONNECTIONS_ROWS.awake.description} error={awakeSave.error}>
                <Switch aria-label={CONNECTIONS_ROWS.awake.label} checked={status.awake} disabled={offline} onCheckedChange={(next) => awakeSave.run(() => remote("awake", next ? "on" : "off").then(load))} />
              </SettingsRow>
            )}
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
          </SettingsCard>
        </SettingsSection>
      )}
      {pairDialog}
    </>
  );
  if (embedded) return sections;
  // The reference's own rows, in our cards (D52, D53): Allow and the phones, then Other settings.
  return (
    <SettingsPage title="Connections" description={REACH_WORDS.lead} actions={refreshButton}>
      {sections}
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
