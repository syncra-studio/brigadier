import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { useDaemon } from "../daemon";
import { Spinner } from "../icons";
import { GENERAL_WORDS, NOTICE_SOUNDS, NOTIFY_FINISHED } from "../../../shared/settings";
import { type Settings, loadSettings, setSetting, useSettings } from "./api";
import { SwitchRow, useSave } from "./general";
import { sendNotice } from "./notices";
import { SettingsPage, SettingsSection } from "./parts";

const PLATFORM = window.brigadier?.platform;
const RECHECK_MS = 2000;
const SETTINGS_APP = PLATFORM === "darwin" ? "System Settings" : PLATFORM === "win32" ? "Settings" : null;
const SYSTEM_NOTICES =
  PLATFORM === "darwin"
    ? { label: "macOS notifications", description: "Allow, banners and Focus are set in System Settings" }
    : PLATFORM === "win32"
      ? { label: "Windows notifications", description: "Allow, banners and Do not disturb are set in Settings" }
      : { label: "Desktop notifications", description: "Allow and Do Not Disturb are set in your desktop's settings" };

/** The Notifications page's rows, for the page and for Settings search. */
export const NOTIFICATIONS_ROWS = {
  notifyFinished: GENERAL_WORDS.notifyFinished,
  needsYou: GENERAL_WORDS.needsYou,
  sound: { label: "Play a sound", description: `${PLATFORM === "darwin" ? "The sound below" : "The system's notification sound"} with each notification`, section: "Sound" },
  noticeSound: { label: "Sound", description: "One of macOS's own, or a sound file of yours", section: "Sound" },
  systemSettings: { ...SYSTEM_NOTICES, section: "System" },
} as const;

type Notices = Settings["notices"] | "hidden";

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

/** Settings › Notifications: alerts when work finishes or needs your answer, sounds, and system settings. */
export function NotificationsPage() {
  const { value: settings, error } = useSettings();
  const { daemon } = useDaemon();
  const live = useNoticeState();
  const status = useSave();
  const finished = useSave();
  const needs = useSave();
  const sound = useSave();
  const which = useSave();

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

  const pick = (value: Settings["notice_sound"] | "choose") =>
    which.run(async () => {
      const chosen = value === "choose" && (await window.brigadier?.chooseNoticeSound());
      if (chosen === "long") throw new Error("Pick a sound under 30 seconds: macOS plays its default sound for longer ones");
      if (value === "choose" && !chosen) return;
      const name = value === "choose" ? "file" : value;
      window.brigadier?.playNoticeSound(name);
      await setSetting("notice_sound", name);
    });

  const notices: Notices = live.state ?? settings?.notices ?? "unasked";

  return (
    <SettingsPage title="Notifications" description="When Brigadier alerts you and what sound plays.">
      {!settings ? (
        <SettingsCard>
          <SettingsRow label="Notifications" description={error ? undefined : "Loading…"} error={error} />
        </SettingsCard>
      ) : (
        <div className={cx("flex flex-col gap-10", !daemon && "pointer-events-none opacity-disabled")}>
          <SettingsSection title="Alerts">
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
                  <Button variant="soft" size="sm" disabled={status.busy} onClick={() => status.run(() => sendNotice({ title: "Notifications are on", body: "Brigadier will tell you when work is done or needs you." }).then(live.load))}>
                    {status.busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                    Allow
                  </Button>
                </SettingsRow>
              )}
              <SettingsRow label={NOTIFICATIONS_ROWS.notifyFinished.label} description={NOTIFICATIONS_ROWS.notifyFinished.description} error={finished.error}>
                <Select label={NOTIFICATIONS_ROWS.notifyFinished.label} value={settings.notify_finished} options={NOTIFY_FINISHED} onChange={(value) => finished.run(() => setSetting("notify_finished", value))} />
              </SettingsRow>
              <SwitchRow row={NOTIFICATIONS_ROWS.needsYou} checked={settings.notify_needs_you} save={needs} onChange={(on) => setSetting("notify_needs_you", on)} />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Sound">
            <SettingsCard>
              <SwitchRow row={NOTIFICATIONS_ROWS.sound} checked={settings.sound} save={sound} onChange={(on) => setSetting("sound", on)} />
              {PLATFORM === "darwin" && (
                <SettingsRow label={NOTIFICATIONS_ROWS.noticeSound.label} description={NOTIFICATIONS_ROWS.noticeSound.description} error={which.error}>
                  <Select
                    label={NOTIFICATIONS_ROWS.noticeSound.label}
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
            </SettingsCard>
          </SettingsSection>
          {notices !== "blocked" && notices !== "hidden" && (
            <SettingsSection title="System">
              <SettingsCard>
                <SettingsRow label={NOTIFICATIONS_ROWS.systemSettings.label} description={NOTIFICATIONS_ROWS.systemSettings.description} error={status.error}>
                  {SETTINGS_APP && (
                    <Button variant="soft" size="sm" onClick={() => status.run(() => window.brigadier?.openNotificationSettings())}>
                      Notification settings…
                    </Button>
                  )}
                </SettingsRow>
              </SettingsCard>
            </SettingsSection>
          )}
        </div>
      )}
    </SettingsPage>
  );
}
