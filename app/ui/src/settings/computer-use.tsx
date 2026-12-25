import { useEffect, useRef, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ProgressLine } from "../components/progress-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { Spinner } from "../icons";
import { errorText, run } from "../onboarding/api";
import { setSetting, useSettings } from "./api";
import { useSave } from "./general";
import { openBrowserSettings } from "./browser-parts";
import { SettingsPage, SettingsSection } from "./parts";
import { COMPUTER_USE_ROWS, COMPUTER_USE_WORDS, WINDOWS_COMPUTER_USE_ROWS } from "../../../shared/settings";

const windows = window.brigadier?.platform === "win32";
const computerUseRows = windows ? WINDOWS_COMPUTER_USE_ROWS : COMPUTER_USE_ROWS;

type Permission = "accessibility" | "screenRecording";
type PermissionState = "granted" | "notGranted" | "unknown";
/** `brigadier computer status`, as Rust says it. */
type Status = {
  on: boolean;
  helper: "off" | "absent" | "downloading" | "starting" | "ready" | "failed";
  /** While downloading: bytes so far, of `size`. */
  done?: number;
  size?: number;
  error?: string;
  noCursor?: string | null;
  /** The grants a helper was launched to ask macOS for: their steps open System Settings. */
  asked?: Permission[];
  /** macOS 15 and later ask once more, at the helper's first capture and about monthly after, whether it may capture directly. */
  consent?: boolean;
  /** The last Test screen access: passed or not, and when (Unix seconds). None yet: null. */
  tested?: Tested | null;
} & Record<Permission, PermissionState>;
type Tested = { ok: boolean; at: number };
/** Where setup stands: the one line at the top says it, and the step it names is the next thing to do. */
type Stage = "off" | "absent" | "downloading" | "starting" | "failed" | Permission | "capture" | "ready";

const PERMISSIONS: readonly Permission[] = ["accessibility", "screenRecording"];
const WORDS = COMPUTER_USE_WORDS;
// Read again this often when settled, and this often while something is pending (a switch, a download, a start, a grant asked).
const STATUS_MS = 2000;
const PENDING_MS = 500;
// The last status read, kept across launches: the page paints it at once and reads again quietly [D322].
const KEPT = "computerUse.status";
const keptStatus = (): Status | undefined => JSON.parse(localStorage.getItem(KEPT) ?? "null") ?? undefined;
/** The status with each grant Rust can't say now as it was last known. */
const known = (next: Status, last: Status | undefined): Status =>
  last ? { ...next, ...Object.fromEntries(PERMISSIONS.map((each) => [each, next[each] === "unknown" ? last[each] : next[each]])) } : next;
// The grants macOS was asked for once: it doesn't ask again, so their step opens System Settings instead.
const ASKED = "computerUse.asked";
const askedOnce = (): Permission[] => JSON.parse(localStorage.getItem(ASKED) ?? "[]");

/** Where setup stands, the switch's move shown at once. A helper restarting to read grants again keeps the grants it had. */
function stageOf(status: Status | null, wanted: boolean | null): Stage {
  if (wanted === false || (wanted === null && !status?.on)) return "off";
  if (!status || (wanted === true && (status.helper === "off" || status.helper === "failed"))) return "starting";
  if (windows) return status.helper === "off" ? "starting" : status.helper;
  const grantsKnown = PERMISSIONS.every((each) => status[each] !== "unknown");
  if (status.helper !== "ready" && !(status.helper === "starting" && grantsKnown)) return status.helper === "off" ? "starting" : status.helper;
  if (!grantsKnown) return "starting";
  const missing = PERMISSIONS.find((each) => status[each] === "notGranted");
  if (missing) return missing;
  if (status.helper !== "ready") return "starting";
  // Both granted, yet from macOS 15 it asks once more at the first picture: until a test passed, that's the last step.
  // A kept copy from before this field is taken as it says; the next read settles it.
  return status.consent && !status.tested?.ok ? "capture" : "ready";
}

/**
 * Settings › Computer use: one line saying where setup stands and what to do next, the two macOS grants as steps that
 * tick off [D911, D912], then the options, Show cursor [D956] and Brigadier's browser for web pages [D2032]. Rust's
 * status is read at once on opening and on the window coming back (from System Settings), then every 2 s, every
 * 0.5 s while something is pending; the last one kept paints first. The switch moves at once and holds until a status
 * after the change.
 */
export function ComputerUsePage({ embedded = false, on }: { embedded?: boolean; on?: boolean } = {}) {
  const last = useRef(keptStatus());
  const [read, setRead] = useState<{ status?: Status; error?: string }>({ status: last.current });
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [asked, setAsked] = useState(askedOnce);
  // A grant asked for on this visit: read quickly until it shows.
  const [waiting, setWaiting] = useState(false);
  const save = useSave();
  const cursorSave = useSave();
  const settings = useSettings().value;
  const load = () =>
    run(["computer", "status"]).then(
      (reply) => {
        const next = reply as Status;
        last.current = known(next, last.current);
        localStorage.setItem(KEPT, JSON.stringify({ ...last.current, error: undefined }));
        // Rust says "unknown" while its helper starts, or when it didn't before ever answering: the last known grant stands, as Rust's own does.
        setRead({ status: next.helper === "starting" || next.helper === "failed" ? last.current : next });
      },
      (cause: unknown) => setRead((last) => ({ ...last, error: errorText(cause) })),
    );
  const status = read.status ?? null;
  const stage = stageOf(status, wanted);
  const pending = wanted !== null || stage === "downloading" || stage === "starting" || (waiting && (stage === "accessibility" || stage === "screenRecording"));
  const pendingNow = useRef(pending);
  pendingNow.current = pending;
  useEffect(() => {
    let timer = 0;
    let reading = false;
    let again = false;
    let gone = false;
    // One read at a time; one asked meanwhile (the window back in front) follows it at once.
    const tick = () => {
      clearTimeout(timer);
      if (reading) return void (again = true);
      reading = true;
      void load().finally(() => {
        reading = false;
        if (gone) return;
        if (again) return void ((again = false), tick());
        timer = window.setTimeout(tick, pendingNow.current ? PENDING_MS : STATUS_MS);
      });
    };
    tick();
    window.addEventListener("focus", tick);
    return () => {
      gone = true;
      clearTimeout(timer);
      window.removeEventListener("focus", tick);
    };
  }, [on]);
  const turns = useRef({ last: 0, done: Promise.resolve() as Promise<unknown> });
  const toggle = (next: boolean) => {
    setWanted(next);
    // One write at a time, in the order clicked; only the last click's read lets the switch go.
    const mine = ++turns.current.last;
    const write = turns.current.done.then(() => run(["computer", next ? "on" : "off"]));
    turns.current.done = write.catch(() => {});
    save.run(() => write.then(load).finally(() => mine === turns.current.last && setWanted(null)));
  };
  const ask = (permission: Permission, yes: boolean) => {
    const now = yes ? [...new Set([...askedOnce(), permission])] : askedOnce().filter((each) => each !== permission);
    localStorage.setItem(ASKED, JSON.stringify(now));
    setAsked(now);
    if (yes) setWaiting(true);
  };
  const row = computerUseRows.enable;
  const cursor = COMPUTER_USE_ROWS.cursor;
  const noCursor = status?.noCursor ? `The cursor can't show in this build: ${status.noCursor}` : null;
  // Where setup stands, in words. A failure's words are the row's error, an alert of its own.
  const said = stage === "failed" ? null : stage === "accessibility" || stage === "screenRecording" || stage === "capture" ? WORDS.next[stage] : WORDS[stage];
  const bar = stage === "downloading" && !!status?.size;
  // The steps' buttons work once the helper runs; before, each step shows only what's known.
  const live = stage === "accessibility" || stage === "screenRecording" || stage === "capture" || stage === "ready";
  // Asked by a helper's launch, as Rust says (the switch turned on [D911], here or not), or by a click here.
  const askedNow = [...new Set([...asked, ...(status?.asked ?? [])])];
  const sections = (
    <>
      <SettingsSection title="Setup">
        <SettingsCard>
          <SettingsRow
            label={row.label}
            description={
              <>
                {/* The one line saying where setup stands, read out as it changes: a download's title once, its percent never. */}
                <div role="status" className={bar ? "sr-only" : undefined}>
                  {windows && stage === "ready" ? WORDS.windowsReady : said}
                </div>
                {bar && <ProgressLine title={WORDS.downloading} done={status.done ?? 0} total={status.size!} meta={`${Math.floor(((status.done ?? 0) * 100) / status.size!)}%`} />}
                {windows && <div>{row.description}</div>}
              </>
            }
            error={save.error ?? (stage === "failed" ? status?.error : null) ?? read.error}
          >
            {stage === "failed" && (
              <Button variant="soft" size="sm" onClick={() => toggle(true)}>
                {WORDS.retry}
              </Button>
            )}
            {!embedded && <Switch aria-label={row.label} checked={stage !== "off"} onCheckedChange={toggle} />}
          </SettingsRow>
          {!windows &&
            PERMISSIONS.map((permission) => (
              <PermissionRow
                key={permission}
                permission={permission}
                state={status?.[permission] ?? "unknown"}
                live={live}
                next={stage === permission || (permission === "screenRecording" && stage === "capture")}
                consent={!!status?.consent}
                tested={status?.tested ?? null}
                onTested={() => void load()}
                asked={askedNow.includes(permission)}
                onAsk={(yes) => ask(permission, yes)}
              />
            ))}
        </SettingsCard>
      </SettingsSection>
      {settings && (
        <SettingsSection title="Options">
          <SettingsCard>
            <SettingsRow label={cursor.label} description={cursor.description} error={cursorSave.error ?? noCursor}>
              <Switch aria-label={cursor.label} checked={settings.computer_cursor} onCheckedChange={(next) => cursorSave.run(() => setSetting("computer_cursor", next))} />
            </SettingsRow>
            <SettingsRow label={COMPUTER_USE_ROWS.browser.label}>
              <Button variant="soft" size="sm" onClick={() => openBrowserSettings("import")}>
                {WORDS.importSignIns}
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </>
  );
  return embedded ? sections : <SettingsPage title="Computer use">{sections}</SettingsPage>;
}

/**
 * One grant as a step: Allowed once macOS says so, else one button, the next step's in front. The first ask raises
 * macOS's own prompt; after it macOS won't ask again, so the step opens System Settings and says what to turn on.
 */
function PermissionRow({
  permission,
  state,
  live,
  next,
  consent,
  tested,
  onTested,
  asked,
  onAsk,
}: {
  permission: Permission;
  state: PermissionState;
  live: boolean;
  next: boolean;
  /** Screen Recording only: macOS asks about direct capture too (15 and later), and the last test of it. */
  consent: boolean;
  tested: Tested | null;
  /** A test ended: status reads its result at once. */
  onTested: () => void;
  asked: boolean;
  /** Asked (at the click, so the step moves at once), or not after all: the request failed. */
  onAsk: (yes: boolean) => void;
}) {
  const act = useSave();
  const test = useSave();
  const [testing, setTesting] = useState(false);
  const row = COMPUTER_USE_ROWS[permission];
  const missing = live && state === "notGranted";
  // Only once Screen Recording reads granted; its words go with the button.
  const testable = permission === "screenRecording" && state === "granted" && live;
  // From macOS 15, the step to take until a test passed; on 13 and 14 an option.
  const pending = testable && consent && !tested?.ok;
  const when = tested && new Date(tested.at * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const said = !testable || !consent || !when ? null : tested?.ok ? WORDS.test.passed(when) : WORDS.test.failed(when);
  const allow = () => {
    onAsk(true);
    // Screen Recording's list can lack the app though it was asked (a request macOS dropped): asking again lists it first.
    if (asked)
      return act.run(async () => {
        if (permission === "screenRecording") await run(["computer", "grant", permission]);
        window.brigadier?.openPrivacySettings(permission);
      });
    act.run(() =>
      run(["computer", "grant", permission]).catch((cause: unknown) => {
        onAsk(false);
        throw cause;
      }),
    );
  };
  // One throwaway capture of this window on the user's click, so macOS's capture alert comes while they're here [C91, D2032].
  const capture = async () => {
    setTesting(true);
    try {
      const own = await window.brigadier?.ownWindow();
      if (!own) throw new Error(WORDS.test.noWindow);
      await run(["computer", "test", String(own.pid), String(own.window)]);
    } finally {
      setTesting(false);
      onTested();
    }
  };
  return (
    <SettingsRow
      label={row.label}
      description={said ?? (pending ? WORDS.test.ask : missing && asked ? WORDS.asked : row.description)}
      error={act.error ?? (testable ? test.error : null)}
    >
      {testable && (
        <Button variant={pending ? "default" : "soft"} size="sm" disabled={testing} onClick={() => test.run(capture)}>
          {testing ? WORDS.test.busy : WORDS.test.label}
        </Button>
      )}
      {state === "granted" && (
        <Badge data-slot="permission-state" variant="success">
          {WORDS.allowed}
        </Badge>
      )}
      {missing && (
        <Button variant={next ? "default" : "soft"} size="sm" disabled={act.busy} aria-label={asked ? `${WORDS.openSettings} for ${row.label}` : `Allow ${row.label}`} onClick={allow}>
          {act.busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {asked ? WORDS.openSettings : WORDS.allow}
        </Button>
      )}
    </SettingsRow>
  );
}
