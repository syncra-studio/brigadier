import { useEffect, useId, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { type UpdateStatus, errorText, setProfile, useProfile } from "../onboarding/api";
import { startTour } from "../onboarding/tour";
import { keysOf } from "../shortcuts";
import { FOLLOW_UPS, GENERAL_WORDS, KEEP_AWAKE, NOTICE_SOUNDS, NOTIFY_FINISHED } from "../../../shared/settings";
import { type Settings, lidHint, lidShown, setChatLayout, setLid, setSetting, useLid, useSettings } from "./api";
import { ChatLayoutChoice } from "./chat-layout";
import { sendNotice } from "./notices";
import { SettingsPage, SettingsSection } from "./parts";
import { closeSettings } from "./shell";

// The system's own settings app, which opens at its notifications page; Linux's desktops differ, so there the rows only say so.
const PLATFORM = window.brigadier?.platform;
const SETTINGS_APP = PLATFORM === "darwin" ? "System Settings" : PLATFORM === "win32" ? "Settings" : null;
const SYSTEM_NOTICES =
  PLATFORM === "darwin"
    ? { label: "macOS notifications", description: "Allow, banners and Focus are set in System Settings" }
    : PLATFORM === "win32"
      ? { label: "Windows notifications", description: "Allow, banners and Do not disturb are set in Settings" }
      : { label: "Desktop notifications", description: "Allow and Do Not Disturb are set in your desktop's settings" };

/** The General page's rows, for the page and for Settings search (the old app's words). */
export const GENERAL_ROWS = {
  name: { label: "Your name", description: "What Brigadier calls you", section: "Thread" },
  chatLayout: { label: "Chat layout", description: "Centered with your messages in bubbles, or stacked across the panel", section: "Thread" },
  followUp: GENERAL_WORDS.followUp,
  notifyFinished: GENERAL_WORDS.notifyFinished,
  needsYou: GENERAL_WORDS.needsYou,
  sound: { label: "Play a sound", description: `${PLATFORM === "darwin" ? "The sound below" : "The system's notification sound"} with each notification`, section: "Notifications" },
  noticeSound: { label: "Sound", description: "One of macOS's own, or a sound file of yours", section: "Notifications" },
  systemSettings: { ...SYSTEM_NOTICES, section: "Notifications" },
  keepAwake: GENERAL_WORDS.keepAwake,
  lidClosed: GENERAL_WORDS.lidClosed,
  tour: { label: "Take the tour", description: "A short walk through the sidebar, tabs and the rest of the app", section: "Help" },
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

/** What macOS lets notices do, asked again each time the window comes back, as from System Settings [D611]; null where it can't be asked. */
function useNoticeState() {
  const [state, setState] = useState<Notices | null>(null);
  const load = () => window.brigadier?.notificationState().then(setState, (cause: unknown) => console.error(cause));
  useEffect(() => {
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  return { state, load };
}

export function GeneralPage() {
  const { value: settings, error } = useSettings();
  const { daemon } = useDaemon();
  const live = useNoticeState();
  return (
    <SettingsPage title="General">
      {!settings ? (
        <SettingsCard>
          <SettingsRow label="Settings" description={error ? undefined : "Loading…"} error={error} />
        </SettingsCard>
      ) : (
        <div className={cx("flex flex-col gap-10", !daemon && "pointer-events-none opacity-disabled")}>
          <ThreadSection settings={settings} />
          <ComposerSection settings={settings} />
          <NotificationsSection settings={settings} notices={live.state ?? settings.notices} reload={live.load} />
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
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="About">
        <SettingsCard>
          <SettingsRow label={GENERAL_ROWS.version.label} description={GENERAL_ROWS.version.description}>
            <span className="text-label text-muted-foreground tabular-nums">{daemon ? `Brigadier ${daemon.version}` : "Brigadier"}</span>
          </SettingsRow>
          {Boolean(daemon?.build) && (
            <SettingsRow label={GENERAL_ROWS.build.label} description={GENERAL_ROWS.build.description}>
              <span className="text-label text-muted-foreground tabular-nums">{daemon?.build}</span>
            </SettingsRow>
          )}
          <UpdatesRow />
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

/** How the thread is laid out, one choice for both settings, applied at once [D914, D915]. */
function ThreadSection({ settings }: { settings: Settings }) {
  const save = useSave();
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

/** Updates, the old app's row: the channel, then what Check now found, Download for a newer one [D1], and Restart once it's downloaded. */
function UpdatesRow() {
  const update = useUpdateStatus();
  if (!update) return null;
  const { status, channel, waiting } = update;
  const line =
    status.state === "off"
      ? status.why
      : status.state === "checking"
        ? "Checking…"
        : status.state === "latest"
          ? "Up to date."
          : status.state === "available"
            ? `Brigadier ${status.version} is available.`
            : status.state === "downloading"
            ? `Downloading Brigadier ${status.version}… ${Math.round(status.percent)}%`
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
      ) : status.state === "available" ? (
        <Button variant="soft" size="sm" onClick={() => window.brigadier?.downloadUpdate()}>
          Download
        </Button>
      ) : (
        <Button
          variant="soft"
          size="sm"
          disabled={status.state === "off" || status.state === "checking" || status.state === "downloading"}
          onClick={() => window.brigadier?.checkForUpdates()}
        >
          Check now
        </Button>
      )}
    </SettingsRow>
  );
}

function ComposerSection({ settings }: { settings: Settings }) {
  const save = useSave();
  return (
    <SettingsSection title="Composer">
      <SettingsCard>
        <SettingsRow label={GENERAL_ROWS.followUp.label} description={`${GENERAL_ROWS.followUp.description}; ${keysOf("follow-up-other")[0]} does the other for one message`} error={save.error}>
          <Segmented label={GENERAL_ROWS.followUp.label} value={settings.follow_up} options={FOLLOW_UPS} onChange={(value) => save.run(() => setSetting("follow_up", value))} />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

/** macOS's word on notices, or, where it can't be asked, what it did with the last one [D2024]. */
type Notices = Settings["notices"] | "hidden";

/**
 * Notifications, the old app's rows [D2022], plus the sound [D2012]. The status line says what macOS allows [D611].
 * The rows stay usable, and look it, whatever it allows: they apply once notices show.
 */
function NotificationsSection({ settings, notices, reload }: { settings: Settings; notices: Notices; reload: () => unknown }) {
  const status = useSave();
  const finished = useSave();
  const needs = useSave();
  const sound = useSave();
  const which = useSave();
  // A pick plays once; Choose a file… makes a file of the user's the notices' own (main's notices.ts).
  const pick = (value: Settings["notice_sound"] | "choose") =>
    which.run(async () => {
      const chosen = value === "choose" && (await window.brigadier?.chooseNoticeSound());
      if (chosen === "long") throw new Error("Pick a sound under 30 seconds: macOS plays its default sound for longer ones");
      if (value === "choose" && !chosen) return;
      const name = value === "choose" ? "file" : value;
      window.brigadier?.playNoticeSound(name);
      await setSetting("notice_sound", name);
    });
  return (
    <SettingsSection title="Notifications">
      <SettingsCard>
        {notices === "blocked" && (
          <SettingsRow label="Notifications are off" description={`Turn them on in ${SETTINGS_APP ?? "your desktop's settings"} to use the options below`} error={status.error}>
            {SETTINGS_APP && (
              <Button variant="soft" size="sm" onClick={() => status.run(() => window.brigadier?.openNotificationSettings())}>
                Open {SETTINGS_APP}
              </Button>
            )}
          </SettingsRow>
        )}
        {notices === "hidden" && (
          <SettingsRow label="Notifications are allowed but don't show" description="Turn on Desktop or Notification Center for Brigadier in System Settings" error={status.error}>
            <Button variant="soft" size="sm" onClick={() => status.run(() => window.brigadier?.openNotificationSettings())}>
              Open System Settings
            </Button>
          </SettingsRow>
        )}
        {notices === "unasked" && (
          <SettingsRow label="Notifications aren't on yet" description="Allow them to hear when work is done or needs you" error={status.error}>
            <Button variant="soft" size="sm" onClick={() => status.run(() => sendNotice({ title: "Notifications are on", body: "Brigadier will tell you when work is done or needs you." }).then(reload))}>
              Allow
            </Button>
          </SettingsRow>
        )}
        <SettingsRow label={GENERAL_ROWS.notifyFinished.label} description={GENERAL_ROWS.notifyFinished.description} error={finished.error}>
          <Select label={GENERAL_ROWS.notifyFinished.label} value={settings.notify_finished} options={NOTIFY_FINISHED} onChange={(value) => finished.run(() => setSetting("notify_finished", value))} />
        </SettingsRow>
        <SwitchRow row={GENERAL_ROWS.needsYou} checked={settings.notify_needs_you} save={needs} onChange={(on) => setSetting("notify_needs_you", on)} />
        <SwitchRow row={GENERAL_ROWS.sound} checked={settings.sound} save={sound} onChange={(on) => setSetting("sound", on)} />
        {PLATFORM === "darwin" && (
          <SettingsRow label={GENERAL_ROWS.noticeSound.label} description={GENERAL_ROWS.noticeSound.description} error={which.error}>
            <Select
              label={GENERAL_ROWS.noticeSound.label}
              value={settings.notice_sound as Settings["notice_sound"] | "choose"}
              options={[
                ...NOTICE_SOUNDS.map((name) => ({ value: name, label: name })),
                ...(settings.notice_sound === "file" ? [{ value: "file" as const, label: "Your file" }] : []),
                { value: "choose" as const, label: "Choose a file…" },
              ]}
              disabled={!settings.sound}
              onChange={pick}
            />
          </SettingsRow>
        )}
        {/* Always there but when the status line already holds the button [D2086]. */}
        {notices !== "blocked" && notices !== "hidden" && (
          <SettingsRow label={GENERAL_ROWS.systemSettings.label} description={GENERAL_ROWS.systemSettings.description} error={status.error}>
            {SETTINGS_APP && (
              <Button variant="soft" size="sm" onClick={() => status.run(() => window.brigadier?.openNotificationSettings())}>
                Notification settings…
              </Button>
            )}
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsSection>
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
