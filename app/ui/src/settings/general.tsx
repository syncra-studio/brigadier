import { useEffect, useId, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { openFeedback } from "../feedback/dialog";
import { setDiscoverPref, useDiscoverPref } from "../home/discover";
import { type UpdateStatus, errorText, replayIntro, setProfile, useProfile } from "../onboarding/api";
import { startTour } from "../onboarding/tour";
import { GENERAL_WORDS, KEEP_AWAKE } from "../../../shared/settings";
import { type Settings, lidHint, lidShown, loadSettings, setChatLayout, setLid, setSetting, useLid, useSettings } from "./api";
import { ChatLayoutChoice } from "./chat-layout";
import { SettingsPage, SettingsSection } from "./parts";
import { closeSettings } from "./shell";

const RECHECK_MS = 2000;

/** The General page's rows, for the page and for Settings search (the old app's words). */
export const GENERAL_ROWS = {
  name: { label: "Your name", description: "What Brigadier calls you", section: "Thread" },
  chatLayout: GENERAL_WORDS.chatLayout,
  a2ui: GENERAL_WORDS.a2ui,
  keepAwake: GENERAL_WORDS.keepAwake,
  lidClosed: GENERAL_WORDS.lidClosed,
  tour: { label: "Take the tour", description: "A short walk through the sidebar, tabs and the rest of the app", section: "Help" },
  replay: { label: "Replay the intro", description: "The first launch again, from the start. Nothing is erased", section: "Help" },
  discover: { label: "Show starters on Home", description: "Shortcuts for mockups, parallel workers and extensions under the Home question", section: "Help" },
  feedback: GENERAL_WORDS.feedback,
  version: { label: "Version", description: "The Brigadier you're running", section: "About" },
  build: { label: "Build", description: "The build this Brigadier was made as", section: "About" },
  updates: { label: "Updates", description: "The feed this build checks, and a check for updates right now", section: "About" },
} as const;

export { KEEP_AWAKE };

/** A change shown at once; what it failed with stays under its row until the next try [D30]. */
export function useSave() {
  const [error, setError] = useState<string | null>(null);
  const run = (work: () => Promise<unknown> | void) => {
    setError(null);
    Promise.resolve()
      .then(work)
      .catch((cause: unknown) => setError(errorText(cause)));
  };
  return { error, run };
}

export function GeneralPage() {
  const { value: settings, error } = useSettings();
  const { daemon, rows } = useDaemon();
  const update = useUpdateStatus();
  const appVersion = update?.appVersion ?? daemon?.version;
  const discover = useDiscoverPref();
  const freshHome = (rows?.filter((row) => !row.archived).length ?? 0) < 3;
  const discoverShown = discover === "on" || (discover === "auto" && freshHome);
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
          <PowerSection settings={settings} />
        </div>
      )}
      {/* The tour over the app, so Settings closes first [D3109]. */}
      <SettingsSection title="Help">
        <SettingsCard>
          <SettingsRow label={GENERAL_ROWS.tour.label} description={GENERAL_ROWS.tour.description}>
            <Button
              variant="soft"
              size="sm"
              onClick={() => {
                closeSettings();
                // After the app is back in front, so the tour lights its parts.
                requestAnimationFrame(startTour);
              }}
            >
              Start
            </Button>
          </SettingsRow>
          <ReplayRow />
          <SettingsRow label={GENERAL_ROWS.discover.label} description={GENERAL_ROWS.discover.description}>
            <Switch aria-label={GENERAL_ROWS.discover.label} checked={discoverShown} onCheckedChange={setDiscoverPref} />
          </SettingsRow>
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
          <UpdatesRow update={update} />
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

/** How the thread is laid out, one choice for both settings, applied at once [D914, D915]. */
function ReplayRow() {
  const save = useSave();
  return (
    <SettingsRow label={GENERAL_ROWS.replay.label} description={GENERAL_ROWS.replay.description} error={save.error}>
      <Button variant="soft" size="sm" onClick={() => save.run(replayIntro)}>
        Replay
      </Button>
    </SettingsRow>
  );
}

function ThreadSection({ settings }: { settings: Settings }) {
  const save = useSave();
  const widgets = useSave();
  return (
    <SettingsSection title="Thread">
      <SettingsCard>
        <NameRow />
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
        <SwitchRow row={GENERAL_ROWS.a2ui} checked={settings.a2ui !== false} save={widgets} onChange={(on) => setSetting("a2ui", on)} />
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

const fmtBytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

/** Updates, the old app's row: the channel, then what Check now found, Download for a newer one [D1], and Restart once it's downloaded. */
function UpdatesRow({ update }: { update: UpdateStatus | null }) {
  if (!update) return null;
  const { status, channel, waiting } = update;
  const downloadLine = () => {
    if (status.state !== "downloading") return "";
    const parts = [`${Math.round(status.percent)}%`];
    if (status.total) parts.push(`${fmtBytes(status.transferred ?? 0)} / ${fmtBytes(status.total)}`);
    if (status.speed && status.speed > 0) parts.push(`${fmtBytes(status.speed)}/s`);
    return `Downloading Brigadier ${status.version}… ${parts.join(" · ")}`;
  };
  const line =
    status.state === "off"
      ? status.why
      : status.state === "checking"
        ? "Checking…"
        : status.state === "latest"
          ? "Up to date."
          : status.state === "available"
            ? `Brigadier ${status.version} is available${status.size ? ` (${fmtBytes(status.size)})` : ""}.`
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
        <Button variant="soft" size="sm" disabled={waiting} onClick={() => window.brigadier?.restartToUpdate()}>
          Restart
        </Button>
      ) : status.state === "downloading" ? (
        <Button variant="soft" size="sm" onClick={() => window.brigadier?.cancelUpdateDownload()}>
          Cancel
        </Button>
      ) : status.state === "available" ? (
        <Button variant="soft" size="sm" onClick={() => window.brigadier?.downloadUpdate()}>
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
}: {
  row: { label: string; description: string };
  checked: boolean;
  disabled?: boolean;
  save: ReturnType<typeof useSave>;
  onChange: (on: boolean) => Promise<unknown>;
}) {
  return (
    <SettingsRow label={row.label} description={row.description} error={save.error}>
      <Switch aria-label={row.label} checked={checked} disabled={disabled} onCheckedChange={(on) => save.run(() => onChange(on))} />
    </SettingsRow>
  );
}

/** Power: Keep awake, the same value as the sidebar's menu [D88, D2016], and with the lid closed too, as the old app [D333]. */
function PowerSection({ settings }: { settings: Settings }) {
  const save = useSave();
  const lidSave = useSave();
  const lid = useLid();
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
      </SettingsCard>
    </SettingsSection>
  );
}
