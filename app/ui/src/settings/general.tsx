import { type ReactNode, useEffect, useId, useState } from "react";

import { Button } from "../components/button";
import { LEVELS, PermissionPicker } from "../components/composer/pickers";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { useDaemon } from "../daemon";
import { openFeedback } from "../feedback/state";
import { type UpdateStatus, errorText, replayIntro, setProfile, useProfile } from "../onboarding/api";
import { startTour } from "../onboarding/tour";
import { GENERAL_WORDS, KEEP_AWAKE, sleptLine } from "../../../shared/settings";
import { type Settings, lidHint, lidShown, loadSettings, seenSlept, setChatLayout, setLid, setSetting, useLid, useSettings } from "./api";
import { ChatLayoutChoice } from "./chat-layout";
import { SettingsPage, SettingsSection } from "./parts";
import { closeSettings } from "./shell";

const RECHECK_MS = 2000;

export const MB = 1_000_000;

/** A download's figures: "41% · 61 / 148 MB · 6.8 MB/s". */
const transfer = (done: number, total: number, speed = 0) => `${percentOf(done, total)}% · ${Math.round(done / MB)} / ${Math.round(total / MB)} MB · ${(speed / MB).toFixed(1)} MB/s`;

/** Whole percent done, never 100 while bytes still move. */
const percentOf = (done: number, total: number) => Math.min(99, Math.floor((done / total) * 100));

/** The General page's rows, for the page and for Settings search (the old app's words). */
export const GENERAL_ROWS = {
  name: { label: "Your name", description: "What Brigadier calls you", section: "Thread" },
  permission: GENERAL_WORDS.permission,
  ...Object.fromEntries(LEVELS.map(({ level, label, detail }) => [level, { label, description: detail, section: GENERAL_WORDS.permission.label }])),
  chatLayout: GENERAL_WORDS.chatLayout,
  livePrFolders: GENERAL_WORDS.livePrFolders,
  keepAwake: GENERAL_WORDS.keepAwake,
  lidClosed: GENERAL_WORDS.lidClosed,
  tour: { label: "Take the tour", description: "A short walk through the sidebar, tabs and the rest of the app", section: "Help" },
  replay: { label: "Replay the intro", description: "The opening animation again, then back to the app", section: "Help" },
  feedback: GENERAL_WORDS.feedback,
  version: { label: "Version", description: "The Brigadier you're running", section: "About" },
  build: { label: "Build", description: "The build this Brigadier was made as", section: "About" },
  betaUpdates: { label: "Beta updates", description: "Get early pre-release builds before they reach stable", section: "About" },
  updates: { label: "Updates", description: "The feed this build checks, and a check for updates right now", section: "About" },
} as const;

/** A change shown at once; what it failed with stays under its row until the next try [D30]. */
export function useSave() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const run = (work: () => Promise<unknown> | void) => {
    setError(null);
    setPending((count) => count + 1);
    Promise.resolve()
      .then(work)
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setPending((count) => Math.max(0, count - 1)));
  };
  return { error, busy: pending > 0, run };
}

export function GeneralPage() {
  const { value: settings, error } = useSettings();
  const { daemon } = useDaemon();
  const update = useUpdateStatus();
  const appVersion = update?.appVersion ?? daemon?.version;
  // A paired phone can change the same settings while this page is open.
  useEffect(() => {
    if (!daemon) return;
    let closed = false;
    let timer: number;
    const refresh = async () => {
      await loadSettings();
      if (!closed) timer = window.setTimeout(refresh, RECHECK_MS);
    };
    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [daemon]);
  return (
    <SettingsPage title="General">
      {!settings ? (
        <SettingsCard>
          <SettingsRow label="Settings" description={error ? undefined : "Loading…"} error={error} />
        </SettingsCard>
      ) : (
        <div className={cx("flex flex-col gap-10", !daemon && "pointer-events-none opacity-disabled")}>
          <ThreadSection settings={settings} />
          <SidebarSection settings={settings} />
          <PowerSection settings={settings} />
        </div>
      )}
      <SettingsSection title="Help">
        <SettingsCard>
          <SettingsRow label={GENERAL_ROWS.tour.label} description={GENERAL_ROWS.tour.description}>
            <Button variant="soft" size="sm" onClick={() => (closeSettings(), startTour())}>
              Start
            </Button>
          </SettingsRow>
          <ReplayRow />
          <SettingsRow label={GENERAL_ROWS.feedback.label} description={GENERAL_ROWS.feedback.description}>
            <Button variant="soft" size="sm" onClick={() => void openFeedback()}>
              Send feedback
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="About">
        <SettingsCard>
          <SettingsRow label={GENERAL_ROWS.version.label} description={GENERAL_ROWS.version.description}>
            <span className="text-label text-muted-foreground tabular-nums">{appVersion ? `Brigadier ${appVersion}` : "Brigadier"}</span>
          </SettingsRow>
          {Boolean(daemon?.build) && (
            <SettingsRow label={GENERAL_ROWS.build.label} description={GENERAL_ROWS.build.description}>
              <span className="text-label text-muted-foreground tabular-nums">{daemon?.build}</span>
            </SettingsRow>
          )}
          {settings && <BetaUpdatesRow checked={Boolean(settings.beta_updates)} disabled={!daemon} />}
          <UpdatesRow update={update} />
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

/** Help's replay: the intro once more, in a new window (main.ts). */
function ReplayRow() {
  return (
    <SettingsRow label={GENERAL_ROWS.replay.label} description={GENERAL_ROWS.replay.description}>
      <Button variant="soft" size="sm" onClick={() => replayIntro().catch((cause) => showToast(errorText(cause), { tone: "error" }))}>
        Replay
      </Button>
    </SettingsRow>
  );
}

/** Your name, new chats' permission level, and how the thread is laid out, one choice for both its settings, applied at once [D914, D915]. */
function ThreadSection({ settings }: { settings: Settings }) {
  const save = useSave();
  const permission = useSave();
  return (
    <SettingsSection title="Thread">
      <SettingsCard>
        <NameRow />
        <SettingsRow label={GENERAL_ROWS.permission.label} description={GENERAL_ROWS.permission.description} error={permission.error}>
          <PermissionPicker select={GENERAL_ROWS.permission.label} value={settings.default_level} onChange={(level) => permission.run(() => setSetting("default_level", level))} />
        </SettingsRow>
        <SettingsRow label={GENERAL_ROWS.chatLayout.label} description={GENERAL_ROWS.chatLayout.description} error={save.error}>
          <ChatLayoutChoice
            label={GENERAL_ROWS.chatLayout.label}
            value={settings.message_layout}
            // Picking the shown tile again still saves when the pair is mixed, as an older build could leave it.
            onChange={(mode) => {
              if (settings.message_layout !== mode || settings.thread_width !== (mode === "bubbles" ? "centered" : "full")) save.run(() => setChatLayout(mode));
            }}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

/** What the sidebar shows by itself. */
function SidebarSection({ settings }: { settings: Settings }) {
  const save = useSave();
  return (
    <SettingsSection title="Sidebar">
      <SettingsCard>
        <SwitchRow row={GENERAL_ROWS.livePrFolders} checked={settings.live_pr_folders} save={save} onChange={(on) => setSetting("live_pr_folders", on)} />
      </SettingsCard>
    </SettingsSection>
  );
}

/** The name the app calls you by, onboarding's: saved as it's left or on Enter, never empty; Escape undoes the typing. */
function NameRow() {
  const id = useId();
  const name = useProfile().value?.name ?? "";
  // What is typed, while it differs from the profile.
  const [typed, setTyped] = useState<string | null>(null);
  const save = useSave();
  const commit = () => {
    if (typed === null) return;
    const value = typed.trim();
    setTyped(null);
    if (value && value !== name) save.run(() => setProfile(["--name", value], { name: value }));
  };
  return (
    <SettingsRow label={<label htmlFor={id}>{GENERAL_ROWS.name.label}</label>} description={GENERAL_ROWS.name.description} error={save.error}>
      <Input
        id={id}
        autoComplete="given-name"
        maxLength={80}
        placeholder="Your name"
        value={typed ?? name}
        className="w-48"
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            // Esc here undoes the typing rather than leaving Settings.
            event.stopPropagation();
            setTyped(null);
          }
        }}
      />
    </SettingsRow>
  );
}

/** Main's update check, told on each change and asked once in case it came first. */
function useUpdateStatus() {
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let heard = false;
    const off = window.brigadier?.onUpdateStatus((next) => ((heard = true), setUpdate(next)));
    void window.brigadier?.updateStatus().then((next) => heard || setUpdate(next));
    return off;
  }, []);
  return update;
}

/** Settings › About's Beta updates switch: saves in Rust and switches main's updater channel at once. */
function BetaUpdatesRow({ checked, disabled }: { checked: boolean; disabled: boolean }) {
  const save = useSave();
  return (
    <SwitchRow
      row={GENERAL_ROWS.betaUpdates}
      checked={checked}
      disabled={disabled}
      save={save}
      onChange={async (on) => {
        await setSetting("beta_updates", on);
        window.brigadier?.setBetaUpdates(on);
      }}
    />
  );
}

/** Updates, the old app's row: the channel, then what Check now found, Download for a newer one [D1], and Restart once it's downloaded. */
function UpdatesRow({ update }: { update: UpdateStatus | null }) {
  if (!update) return null;
  const { status, channel, waiting } = update;
  const downloadLine = () => {
    if (status.state !== "downloading") return "";
    return `Downloading Brigadier ${status.version}… ${status.total ? transfer(status.transferred ?? 0, status.total, status.speed) : `${Math.round(status.percent)}%`}`;
  };
  const line =
    status.state === "off"
      ? status.why
      : status.state === "checking"
        ? "Checking…"
        : status.state === "latest"
          ? `Up to date · ${channel} channel`
          : status.state === "available"
            ? `Brigadier ${status.version} is available${status.size ? ` (${Math.round(status.size / MB)} MB)` : ""}.`
            : status.state === "downloading"
              ? downloadLine()
              : status.state === "ready"
                ? waiting
                  ? `Brigadier ${status.version} is ready; Restart works once no agent uses the computer.`
                  : `Brigadier ${status.version} is ready to restart.`
                : `${channel} channel`;
  return (
    <SettingsRow label={GENERAL_ROWS.updates.label} description={line} error={status.state === "error" ? `Couldn't check for updates: ${status.message}` : (status.state === "ready" || status.state === "available") && status.error ? `Couldn't update: ${status.error}` : null}>
      {status.state === "ready" ? (
        <Button variant="default" size="sm" disabled={waiting} onClick={() => window.brigadier?.restartToUpdate()}>
          Restart
        </Button>
      ) : status.state === "downloading" ? (
        <Button variant="soft" size="sm" onClick={() => window.brigadier?.cancelUpdateDownload()}>
          Cancel
        </Button>
      ) : status.state === "available" ? (
        <Button variant="default" size="sm" onClick={() => window.brigadier?.downloadUpdate()}>
          Download
        </Button>
      ) : (
        <Button
          variant="soft"
          size="sm"
          disabled={status.state === "off" || status.state === "checking"}
          onClick={() => window.brigadier?.checkForUpdates()}
        >
          Check now
        </Button>
      )}
    </SettingsRow>
  );
}

export function SwitchRow({
  row,
  checked,
  disabled,
  save,
  onChange,
  children,
}: {
  row: { label: string; description: string };
  checked: boolean;
  disabled?: boolean;
  save: ReturnType<typeof useSave>;
  onChange: (on: boolean) => Promise<unknown>;
  /** What it hands over, before the switch. */
  children?: ReactNode;
}) {
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      {children}
      <Switch aria-label={row.label} checked={checked} disabled={disabled} onCheckedChange={(on) => save.run(() => onChange(on))} />
    </SettingsRow>
  );
}

/** Power: Keep awake, the same value as the sidebar's menu [D88, D2016], and with the lid closed too, as the old app [D333]. */
function PowerSection({ settings }: { settings: Settings }) {
  const save = useSave();
  const lidSave = useSave();
  const lid = useLid();
  const slept = useDaemon().lid?.slept;
  // Seen once the page is left or its window closes, as the old Keep awake menu marked it on close.
  useEffect(() => {
    if (!slept) return;
    const seen = () => seenSlept(slept.at);
    addEventListener("pagehide", seen);
    return () => {
      removeEventListener("pagehide", seen);
      seen();
    };
  }, [slept?.at]);
  return (
    <SettingsSection title="Power">
      <SettingsCard>
        <SettingsRow label={GENERAL_ROWS.keepAwake.label} description={GENERAL_ROWS.keepAwake.description} error={save.error}>
          <Select label={GENERAL_ROWS.keepAwake.label} value={settings.awake} options={KEEP_AWAKE} onChange={(value) => save.run(() => setSetting("awake", value))} />
        </SettingsRow>
        {lidShown(lid.state) && (
          <SettingsRow label={GENERAL_ROWS.lidClosed.label} description={lidHint(settings, lid)} error={lidSave.error}>
            <Switch
              aria-label={GENERAL_ROWS.lidClosed.label}
              checked={settings.awake_lid}
              disabled={lid.settingUp}
              onCheckedChange={(on) => lidSave.run(() => setLid(on))}
            />
          </SettingsRow>
        )}
        {slept && <SettingsRow label={sleptLine(slept)} />}
      </SettingsCard>
    </SettingsSection>
  );
}
