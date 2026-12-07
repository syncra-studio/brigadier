// The Device tab and Settings › Simulators in every state, on fake devices, logs and a drawn app screen (S.3). Each
// state is ?s=<name>; with none, a list of them. Not the app: nothing here reaches a daemon or a helper.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipProvider } from "../../src/components/tooltip";
import { DeviceTab } from "../../src/device/tab";
import { SimulatorsView } from "../../src/settings/simulators";
import { type Device, type DeviceState, type LogLine, type Setup, SIMULATOR_WORDS } from "../../../shared/device";

const IPHONE: Device = { id: "ios-1", name: "iPhone 17 Pro", os: "iOS 27.2", platform: "ios" };
const PIXEL: Device = { id: "and-1", name: "Pixel 9", os: "Android 16", platform: "android" };
const DEVICES = [IPHONE, { id: "ios-2", name: "iPad Air 13-inch", os: "iOS 27.2", platform: "ios" } as Device, PIXEL];
const APPS = [
  { id: "trail", name: "Trail Notes" },
  { id: "settings", name: "Settings" },
];
const LOGS: LogLine[] = [
  { at: "10:42:01", text: "Trail Notes launched (pid 4127)" },
  { at: "10:42:01", text: "[Sync] signed in as test@example.com" },
  { at: "10:42:02", text: "[List] loaded 6 notes in 38 ms" },
  { at: "10:42:07", text: "[Nav] push NoteDetail id=3" },
  { at: "10:42:07", error: true, text: "[Image] failed to load cover.jpg: 404" },
  { at: "10:42:09", text: "[Nav] pop" },
];
const MB = 1e6;

/** A static app screen where S.4's canvas goes: a notes list, drawn in the theme's tokens. */
function Screen({ tap }: { tap?: boolean }) {
  const notes = ["Ridge loop, 14 km", "Water at the hut", "Gear list", "Weather window", "Trailhead parking", "Photos to sort"];
  return (
    <div className="relative flex w-full flex-col bg-background">
      <div className="flex justify-between px-6 pt-3 text-xs font-semibold">
        <span>9:41</span>
        <span>100%</span>
      </div>
      <h1 className="px-5 pt-6 pb-3 text-2xl font-semibold">Notes</h1>
      <ul className="flex flex-col">
        {notes.map((note) => (
          <li key={note} className="border-b border-divider px-5 py-3">
            <p className="text-sm font-medium">{note}</p>
            <p className="text-xs text-muted-foreground">Yesterday</p>
          </li>
        ))}
      </ul>
      {/* The agent's tap, as the browser draws one (hands.ts). */}
      {tap && <div className="brigadier-agent-press" data-x="120" data-y="236" />}
    </div>
  );
}

const tab = (state: DeviceState, more: { device?: Device; landscape?: boolean; logs?: LogLine[]; tap?: boolean } = {}) => (
  <DeviceTab
    devices={DEVICES}
    device={more.device ?? IPHONE}
    apps={APPS}
    app={state.kind === "live" || state.kind === "paused" ? "trail" : undefined}
    state={state}
    screen={<Screen tap={more.tap} />}
    turns={more.landscape ? 1 : 0}
    logs={more.logs ?? (state.kind === "live" || state.kind === "paused" ? LOGS : [])}
  />
);

const READY: Setup = { kind: "ready", line: "" };
const HELPER: Setup = { kind: "ready", line: SIMULATOR_WORDS.helperReady(38 * MB) };
const settings = (helper: Setup, xcode: Setup, runtime: Setup, android: Setup, removing?: boolean) => (
  <SimulatorsView helper={helper} size={38 * MB} kept="14.2 GB in ~/Library/Android/sdk and Xcode's runtimes" xcode={xcode} runtime={runtime} android={android} removing={removing} />
);
const installed = { xcode: { ...READY, line: "Xcode 27.2" }, runtime: { ...READY, line: "iOS 27.2" }, android: { ...READY, line: "~/Library/Android/sdk · emulator 37.3.10, Android 36" } };

const STATES: Record<string, ReactNode> = {
  booting: tab({ kind: "booting", seconds: 12 }),
  starting: tab({ kind: "starting" }),
  live: tab({ kind: "live" }),
  "live-agent": tab({ kind: "live", driver: "Claude" }, { tap: true }),
  "live-landscape": tab({ kind: "live" }, { landscape: true }),
  "live-android": tab({ kind: "live" }, { device: PIXEL }),
  paused: tab({ kind: "paused", driver: "Claude" }),
  "helper-failed": tab({ kind: "helperFailed", reason: "The simulator helper quit: CoreSimulator 1051.9 isn't one it was checked on." }),
  "not-downloaded": tab({ kind: "notDownloaded", size: 38 * MB }),
  downloading: tab({ kind: "downloading", done: 14 * MB, size: 38 * MB }),
  "download-failed": tab({ kind: "downloadFailed", reason: "The download stopped: the connection was lost." }),
  "missing-xcode": tab({ kind: "missing", what: "xcode" }),
  "missing-runtime": tab({ kind: "missing", what: "runtime" }),
  "missing-android": tab({ kind: "missing", what: "androidSdk" }, { device: PIXEL }),
  "in-use": tab({ kind: "inUse", session: "Onboarding sound" }),
  "settings-ready": settings(HELPER, installed.xcode, installed.runtime, installed.android),
  "settings-fresh": settings({ kind: "absent" }, { kind: "absent" }, { kind: "absent" }, { kind: "absent" }),
  "settings-going": settings({ kind: "going", done: 14 * MB, size: 38 * MB }, installed.xcode, { kind: "going", done: 3.1e9, size: 8.4e9 }, { kind: "going", done: 1.2e9, size: 6e9 }),
  "settings-failed": settings({ kind: "failed", reason: "The download stopped: the connection was lost." }, installed.xcode, { kind: "absent" }, { kind: "failed", reason: "sdkmanager needs Java 17 or later, and none was found." }),
  "settings-remove": settings(HELPER, installed.xcode, installed.runtime, installed.android, true),
};

const shown = new URLSearchParams(location.search).get("s");
createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    {shown && STATES[shown] ? (
      <div className="flex h-screen flex-col">{STATES[shown]}</div>
    ) : (
      <ul className="flex flex-col gap-1 p-6 text-sm">
        {Object.keys(STATES).map((name) => (
          <li key={name}>
            <a className="text-link" href={`?s=${name}`}>
              {name}
            </a>
          </li>
        ))}
      </ul>
    )}
  </TooltipProvider>,
);
