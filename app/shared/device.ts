// The Device tab's and Settings › Simulators' states and words (simulator.md "The tab", "Setting up the SDKs").

export type Platform = "ios" | "android";
export type Device = { id: string; name: string; os: string; platform: Platform };
/** What an SDK lacks: Xcode, an iOS runtime or the Android SDK. */
export type Missing = "xcode" | "runtime" | "androidSdk";
/** Where a Device tab stands. `driver` is the agent at work on it, if one is. */
export type DeviceState =
  | { kind: "off" }
  /** `step`: "creating" while Add makes it; "setup" while a first boot sets the device up (bootstatus's Data Migration). */
  | { kind: "booting"; seconds: number; step?: "creating" | "setup" }
  | { kind: "starting" }
  | { kind: "live"; driver?: string }
  | { kind: "paused"; driver: string }
  | { kind: "bootTimedOut"; reason: string }
  | { kind: "helperFailed"; reason: string }
  /** Its stream lost, reconnecting by itself on its last frame; input lost twice in a row. */
  | { kind: "reconnecting" }
  | { kind: "inputFailed"; reason: string }
  | { kind: "notDownloaded"; size: number }
  | { kind: "downloading"; done: number; size: number }
  | { kind: "downloadFailed"; reason: string }
  | { kind: "missing"; what: Missing; runtime?: string }
  /** Another chat has its live view, `chat` its title (sim/views/one.rs); Bring back brings it here. */
  | { kind: "elsewhere"; name: string; chat: string };
export type LogLine = { at: string; error?: boolean; text: string };

/**
 * The live tab's wire (S.4). `{op: "sim_watch", device, session}` answers `{watch, platform}`, then pushes `SimPush`es
 * until `{op: "sim_watch", watch, stop: true}`; `{op: "sim_input", watch, ...SimInput}` relays the owner's input, in
 * order. `session` is the chat whose view it is: while another chat's agent works on the device, that view only looks,
 * and its input, launches and changing controls answer `{ok: false, looking: true, error}`.
 * A frame is one H.264 Annex B access unit (SPS and PPS in-band on each key frame), or a whole PNG where the helper
 * has no encoder; `data` is base64. `{op: "sim_launch", watch, app}` is the app picker's launch.
 */
export type SimPush = { sim: string } & (
  /** `rot`: quarter turns left the picture already has (Android); `turn`: ones the page gives it (iOS's panel frame). */
  | { ev: "frame"; codec: "h264" | "png"; key: boolean; w: number; h: number; rot?: number; turn?: number; data: string }
  /** A native view's screen (`native` in sim_watch): the app draws it from the device's surface, this its size and turns. */
  | { ev: "frame"; codec: "native"; w: number; h: number; rot?: number; turn?: number }
  /** The app's screens port couldn't take the screen: this view takes frames now. */
  | { ev: "native"; ok: false; error: string }
  /** `looking`: the chat whose agent works on the device while this view only looks (Rust's holder.rs `looking`). */
  /** `recording`: when the device's recording under way started, in ms since 1970, whoever started it. */
  | { ev: "state"; state: DeviceState; looking?: string | null; recording?: number | null }
  | { ev: "logs"; lines: LogLine[] }
  | { ev: "input"; ok: true }
  | { ev: "input"; ok: false; error: string; op?: string }
  /** The app picker: the apps sessions installed on the device, and the one launched last, whose logs follow. */
  | { ev: "apps"; apps: { id: string; name: string }[]; app: string | null }
  /** An agent's tap, 0–1 of the screen. */
  | { ev: "tap"; x: number; y: number }
  /** A lost stream reattaches once. A failed automatic boot supplies its error directly. */
  | { ev: "ended"; error: string; retry?: boolean; native?: boolean }
  /** The screen's own size, to a view that joined its device's stream while it started (D127). */
  | { ev: "full"; full: { w: number; h: number } }
);
export type Edge = "top" | "left" | "bottom" | "right";
/**
 * Touches are 0–1 of the screen, `edge` the unturned screen's system edge a stroke started from (iOS: from the bottom
 * one a drag goes home); a key is `KeyboardEvent.key` and its held modifiers. `paused: false` is Continue.
 */
export type SimInput =
  | { press: { phase: "down" | "move" | "up"; x: number; y: number; edge?: Edge } }
  | { key: { key: string; mods: ("shift" | "ctrl" | "alt" | "meta")[] } }
  /** Text the Mac's keyboard made: typed letters, dead keys, an input method's or the emoji viewer's. */
  | { text: string }
  /** A button by name (home, back, rotate); a body's (the device frame) down at the press and up at the lift, by HID usage on iOS. */
  | { button: { name: string; page?: number; usage?: number; phase?: "down" | "up" } }
  /** The owner's two fingers (Option-drag), 0–1 of the screen as `press`; a finger down takes the device over as a touch does. */
  | { touches: { id: number; x: number; y: number; down: boolean }[] }
  /** `false` is Continue; `true` is Take over, as a first touch. */
  | { paused: boolean }
  /** The decoder missed a key frame or lost its place: the next frame is one. */
  | { keyframe: true }
  /** A native view out of sight, or back: the device's screen is handed to the app only while one is seen. */
  | { wanted: boolean }
  /** The longest side the view shows, in device pixels: its device's stream is sent at the largest any view asks (D127). */
  | { side: number };

/**
 * S.6's controls (simulator.md "Controls", D51, D53): `{op: "sim_control", device, session, ...Control}`; a platform without one
 * answers that it hasn't. `clipboard` answers `{text}`; `screenshot` and `record: false` answer the file's `path`, a recording its `seconds` too.
 */
export type Control =
  | { control: "appearance"; value: "light" | "dark" | "toggle" }
  | { control: "hardwareKeyboard"; value: boolean }
  | { control: "softwareKeyboard" }
  | { control: "showKeyboard"; value: boolean }
  | { control: "slowAnimations"; value: boolean }
  | { control: "statusBar"; value: "live" | "941" | "full" }
  | { control: "addMedia"; path: string }
  | { control: "clipboard" }
  | { control: "setClipboard"; text: string }
  | { control: "screenshot" }
  | { control: "record"; value: boolean }
  | { control: "shutdown" }
  /** A device condition, as `brigadier sim set <what> <value…>` (crates/cli/src/sim/help.txt has the names): answers `{text}`, what the device reads after it. */
  | { control: "set"; what: string; value: string[] }
  /** The `set` names this device has (the menus' Conditions): answers `{names}`. */
  | { control: "conditions" }
  | { control: "toggles" }
  | { control: "button"; name: DeviceButton };
/** The Conditions rows the device has, and its toggles as it has them (Rust's control/state.rs); a read that failed is absent. */
export type Conditions = { names: string[]; state: Toggles };
export type Toggles = { [toggle: string]: boolean | Battery | "light" | "dark" | undefined; battery?: Battery; appearance?: "light" | "dark" };
type Battery = { level: number; charging: boolean };
/** The device's buttons the Device menu presses, as `brigadier sim key` names them. */
export type DeviceButton = "home" | "back" | "rotate" | "rotate-left" | "lock" | "volume-up" | "volume-down" | "shake" | "switcher" | "action" | "siri";
/**
 * What `sim_devices` lists: S.4's device, booted or not, the agent driving it (`holder`), the working chat whose lease keeps
 * others off (`lease`), and, asked with a `session`, the chat that one only looks on while its agent works (`looking`):
 * its presses and changing controls are refused, and Open chat leads there. Once that chat is idle, the device is this one's.
 */
export type Listed = Device & { booted: boolean; holder: string | null; lease?: string | null; looking?: string | null; /** While it boots (a booting device can already read as booted): for how long, and whether in a first boot's setup. */ booting?: { seconds: number; setup: boolean } | null; /** When its recording under way started, in ms since 1970. */ recording?: number | null; /** When an iOS simulator was last booted (ISO), none if never. */ used?: string | null };

type Pickable = Device & { booted?: boolean; booting?: unknown; used?: string | null };
const newestFirst = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });

/**
 * The device lists' short form, as Xcode's run destinations: running ones, then the 5 iOS ones booted last and every
 * Android one; the rest, by name, under More devices. All of them when there are 6 or fewer.
 */
export function shortList<T extends Pickable>(devices: T[]): { top: T[]; more: T[] } {
  const running = (each: T) => Boolean(each.booted || each.booting);
  // Running first, then the rest by name, newest runtime first.
  const sorted = [...devices].sort((a, b) => Number(running(b)) - Number(running(a)) || newestFirst(a.os, b.os) || a.name.localeCompare(b.name));
  const recent = sorted.filter((each) => !running(each) && each.platform === "ios" && each.used).sort((a, b) => b.used!.localeCompare(a.used!)).slice(0, 5);
  const top = devices.length <= 6 ? sorted : [...sorted.filter(running), ...recent, ...sorted.filter((each) => !running(each) && each.platform === "android")];
  return { top, more: sorted.filter((each) => !top.includes(each)).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** An Android install's step: its tool, the download in bytes, unpacking it, the phone. */
export type SetupStep = "tool" | "download" | "unpack" | "phone";
/** One download or install: being checked, not there, going (done of size), failed with its words, or there. */
export type Setup = { kind: "checking" } | { kind: "absent" } | { kind: "going"; done: number; size: number; step?: SetupStep | "" } | { kind: "failed"; reason: string } | { kind: "ready"; line: string };

/** What Remove leaves: the Android SDK, or Brigadier's own emulator, with its size and folder. */
export type Kept = { what: "sdk" | "avd"; name?: string; path: string; size: number };

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
export const percent = (done: number, size: number) => `${Math.floor((done * 100) / size)}%`;

export const DEVICE_WORDS = {
  rotate: "Rotate right",
  home: "Home",
  back: "Back",
  logs: "Logs",
  noLogs: "No logs yet",
  finding: "Finding devices…",
  none: "No simulators or emulators",
  noneLine: "Set them up in Extensions › Simulators.",
  gone: "This device is gone",
  goneLine: "It was deleted outside Brigadier.",
  agent: "An agent",
  off: "Not running",
  offLine: "Boot it to use it here. Agents can use it too.",
  boot: "Boot",
  booting: (seconds: number, step?: "creating" | "setup") =>
    step === "creating" ? "Creating…" : step === "setup" ? `Booting · first-time setup · ${seconds} s` : `Booting · ${seconds} s`,
  /** A device's tab before any list named it: never its id. */
  unnamed: "Device",
  starting: "Starting up",
  startingLine: "The device is settling. Agent calls wait until it's ready.",
  stop: "Stop",
  paused: (driver: string) => `You're using this device, so ${driver} is waiting.`,
  continue: "Continue",
  // The driver's tag under every phone, and its cursor's name on the screen.
  takeOver: "Take over",
  openChat: "Open chat",
  waitsForYou: "waits for you",
  waits: "waits",
  bootTimedOut: "Boot timed out",
  helperFailed: "The device stopped responding",
  reconnecting: "Reconnecting…",
  inputFailed: "Touches aren't reaching the device",
  reconnect: "Reconnect",
  retry: "Retry",
  notDownloaded: "Simulators aren't downloaded yet",
  notDownloadedLine: (size: number) => `Brigadier Simulator downloads once, ${mb(size)}.`,
  download: "Download",
  downloading: "Downloading Brigadier Simulator…",
  downloadFailed: "The download failed",
  tryAgain: "Try again",
  missing: {
    xcode: { title: "Xcode isn't installed", line: "iOS Simulators need Xcode, from the App Store.", install: "Install Xcode" },
    runtime: { title: "No iOS runtime is installed", line: "Xcode downloads it from Apple.", install: "Install" },
    androidSdk: { title: "The Android SDK isn't installed", line: "The emulator and one system image, shared with Android Studio.", install: "Install · about 7 GB" },
  } satisfies Record<Missing, { title: string; line: string; install: string }>,
  inUseBy: (session: string) => `In use · ${session}`,
  manageSimulators: "Manage simulators…",
  moreDevices: "More devices",
  iphone: "iPhone",
  ipad: "iPad",
  // S.6 (D51): the card, its menus, the picker, the pill, picture in picture and windows.
  devices: "Devices",
  booted: "Booted",
  available: "Available (will boot)",
  // Add's chooser: what to make, then Create.
  newSimulator: "New simulator",
  newEmulator: "New emulator",
  newLine: "Available to all chats once created.",
  model: "Model",
  name: "Name",
  system: "OS",
  create: "Create",
  creating: "Creating…",
  deleteDeviceTitle: (name: string) => `Delete ${name}?`,
  deleteDeviceBody: "This stops the device if running and deletes it from disk.",
  readingChoices: "Reading what can be made…",
  bootingNow: "Booting",
  shutDown: (name: string) => `Shut down ${name}`,
  edit: "Edit",
  deviceMenu: "Device",
  view: "View",
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  delete: "Delete",
  selectAll: "Select all",
  macClipboard: "Use Mac clipboard when pasting",
  getClipboard: "Get clipboard",
  sendClipboard: "Send clipboard",
  appearance: "Appearance",
  light: "Light",
  dark: "Dark",
  toggle: "Toggle",
  keyboard: "Keyboard",
  hardwareKeyboard: "Connect hardware keyboard",
  softwareKeyboard: "Toggle software keyboard",
  showKeyboard: "Show on-screen keyboard",
  addMedia: "Add photos, videos or files…",
  slowAnimations: "Slow animations",
  statusBar: "Status bar",
  statusLive: "Live",
  status941: "9:41",
  statusFull: "9:41, full signal and battery",
  openApp: "App",
  // The Device menu's Buttons and Conditions, each `brigadier sim key` or `sim set` behind it.
  buttons: "Buttons",
  lock: "Lock",
  volumeUp: "Volume up",
  volumeDown: "Volume down",
  shake: "Shake",
  switcher: "App switcher",
  actionButton: "Action button",
  siri: "Siri",
  conditions: "Conditions",
  biometrics: "Biometrics",
  enrolled: "Enrolled",
  matching: "Matching",
  nonMatching: "Non-matching",
  location: "Location",
  places: [
    { name: "Cupertino", at: "37.3349,-122.0090" },
    { name: "London", at: "51.5074,-0.1278" },
    { name: "Tokyo", at: "35.6762,139.6503" },
    { name: "Sydney", at: "-33.8688,151.2093" },
  ],
  clearLocation: "Clear",
  scenarios: ["City Run", "City Bicycle Ride", "Freeway Drive", "Apple"],
  routeFile: "Route from a GPX or KML file…",
  stopRoute: "Stop route",
  memoryWarning: "Memory warning",
  sensors: "Sensors",
  // `sim set sensor`'s values: the accelerometer as the device lies, in m/s², and the light in lux.
  sensorRows: [
    { name: "Upright", sensor: "acceleration", value: "0,9.81,0" },
    { name: "Flat, face up", sensor: "acceleration", value: "0,0,9.81" },
    { name: "On its side", sensor: "acceleration", value: "9.81,0,0" },
    { name: "Dark", sensor: "light", value: "0" },
    { name: "Bright", sensor: "light", value: "10000" },
  ],
  trimMemory: "Trim memory (the app in front)",
  trims: [
    { name: "Running low", level: "running-low" },
    { name: "Running critical", level: "running-critical" },
  ],
  contrast: "Increase contrast",
  textSize: "Text size",
  textSizes: [0.85, 1, 1.15, 1.3, 1.5, 2],
  percent: (scale: number) => `${Math.round(scale * 100)}%`,
  reduceMotion: "Reduce motion",
  battery: "Battery",
  levels: [100, 50, 20, 5],
  charging: "Charging",
  signal: "Signal",
  bars: (n: number) => (n === 1 ? "1 bar" : `${n} bars`),
  mobileData: "Mobile data",
  wifi: "Wi-Fi",
  airplane: "Airplane mode",
  sound: "Sound",
  incomingCall: "Incoming call",
  caller: "5550100",
  hangUp: "Hang up",
  sms: "Incoming SMS",
  smsText: "Hello from Brigadier",
  posture: "Posture",
  postures: { closed: "Closed", half: "Half open", open: "Open" },
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomFit: "Zoom to fit",
  physical: "Point accurate",
  pixelAccurate: "Pixel accurate",
  screenshot: "Screenshot",
  record: "Record Screen",
  stopRecording: "Stop Recording",
  // The capture banner (capture.tsx).
  open: "Open",
  added: "Added to the device",
  gotClipboard: "Copied the device's clipboard",
  sentClipboard: "Sent your clipboard to the device",
  pip: "Picture in picture",
  backToPanel: "Back to the panel",
  dragToMove: "Drag to move",
  openIn: "Open in",
  inPanel: "In the panel",
  inWindow: "In a window",
  inPip: "In picture in picture",
  close: "Close",
  expand: "Expand",
  shownElsewhere: "Shown in another chat",
  shownElsewhereLine: (name: string, chat: string) => `${name} is live in ${chat}. It takes taps in one place at a time.`,
  anotherChat: "another chat",
  shutDownTitle: "Shut down",
  noDevices: "No devices here yet",
  noDevicesLine: "Add one in Settings, or ask an agent to boot one.",
  // The one bar, its Controls, the status pill under the phone, and the panel while the device is away ("Bare phone, v3").
  controls: "Controls",
  more: "More",
  pick: "Pick element",
  stopPicking: "Stop picking",
  picked: (n: number) => (n === 1 ? "1 picked" : `${n} picked`),
  pickHint: "Click or drag on the screen",
  sendToChat: "Send to chat",
  faceId: "Face ID enrolled",
  matchFace: "Match face",
  matchFinger: "Match fingerprint",
  fail: "Fail",
  clipboardSync: "Clipboard sync",
  macKeyboard: "Mac keyboard",
  noLocation: "None",
  deviceHub: "Open in Device Hub",
  stayOnTop: (on: boolean) => (on ? "Stay on top: on" : "Stay on top: off"),
  stopAgent: "Stop the agent",
  working: "Working",
  yourTurn: "Your turn",
  agentPaused: " · agent paused",
  resume: "Resume agent",
  recording: "Recording",
  you: "You",
  noChat: " · no agent is driving it",
  isDriving: (chat: string) => `${chat} is driving`,
  away: (name: string, where: "window" | "pip") => `${name} · ${where === "window" ? "in a window" : "in picture in picture"}`,
  bringBack: "Bring back",
  yourDevices: "Your devices",
  running: "Running",
  start: "Start",
  saved: (video: boolean) => (video ? "Recording" : "Screenshot"),
  inChat: "In this chat",
  temporary: "Temporary",
  copied: "Copied",
  saveToDesktop: "Save to Desktop",
  savedToDesktop: "Saved to Desktop",
  notSaved: (video: boolean) => (video ? "Recording not saved" : "Screenshot not saved"),
};

export const SIMULATOR_WORDS = {
  title: "Simulators",
  description: "iOS Simulators and Android emulators in a chat's Device tab, for you and its agents.",
  gets: "What you get",
  getsRows: [
    ["iPhone and iPad simulators", "Boot one and watch it in the chat's Device tab"],
    ["Android emulators", "Add the Android SDK here once it's installed"],
    ["Agents can drive them", "Tap, type, change conditions and read logs"],
  ] as const,
  beforeInstall: "Before you install",
  installed: "Installed",
  later: "Later",
  androidLater: "Optional · about 7 GB, you can add it later",
  outsideHint: "Run iOS Simulators and Android emulators inside Brigadier's Devices panel.",
  installExtension: "Install Simulators",
  installOnMac: "Install Simulators in Extensions on your Mac.",
  download: "Download",
  downloading: "Downloading Brigadier Simulator…",
  helper: "Brigadier Simulator",
  helperAbsent: (size: number) => `Downloads on first use, ${mb(size)}`,
  helperReady: (size: number) => `Downloaded · ${mb(size)}`,
  remove: "Remove",
  removeTitle: "Remove Brigadier Simulator?",
  removeBody: (kept: string, mac: boolean) =>
    mac
      ? `Its devices stop, and the download and Brigadier's Android tool and JDK are deleted. Xcode, its iOS runtimes and the Android SDK stay: they're your tools, ${kept}.`
      : `Its devices stop, and Brigadier's Android tool and JDK are deleted. The Android SDK and its emulators stay: they're your tools, ${kept}.`,
  xcode: "Xcode",
  runtime: "iOS runtime",
  androidSdk: "Android SDK",
  openh264: "OpenH264",
  openh264Absent: "Use your system's OpenH264, or download Cisco's codec (about 620 KB). Without it, live views use PNG.",
  openh264On: "Use H.264 for Android live views",
  openh264Credit: "OpenH264 Video Codec provided by Cisco Systems, Inc.",
  h264Note: "A tenth of PNG's data, and less of the processor in all. Off, live views use PNG.",
  openh264Downloading: "Downloading Cisco OpenH264…",
  openh264Licence: "License",
  openh264Terms: "https://www.openh264.org/BINARY_LICENSE.txt",
  installing: (what: string) => `Installing ${what}…`,
  steps: { tool: "Getting Google's android tool…", download: "Downloading the SDK, the emulator and a system image…", unpack: "Unpacking…", phone: "Creating the phone…" } satisfies Record<SetupStep, string>,
  install: "Install",
  installXcode: "Open App Store",
  androidInstall: "Install · about 7 GB",
  androidAbsent: "Platform-tools, the emulator, one Google APIs image and a phone to run it, in the standard SDK folder.",
  androidTools: "Installed in Brigadier's data folder",
  buildTools: "Build tools",
  buildToolsAbsent: "A JDK for Gradle builds: JetBrains Runtime 21, the one Android Studio uses, in Brigadier's data folder. Gradle fetches the rest under the SDK licence.",
  buildToolsInstall: "Install · about 300 MB",
  buildToolsDownloading: "Downloading JetBrains Runtime…",
  buildToolsTerminal: "Terminals and agents Brigadier starts from now on find it; reopen ones already running. For your own terminal:",
  buildToolsNeedsSdk: "Builds also need the Android SDK: install it above.",
  // Single quotes, so no $ in the path expands.
  javaHome: (home: string, windows: boolean) => (windows ? `$env:JAVA_HOME = '${home.replaceAll("'", "''")}'` : `export JAVA_HOME='${home.replaceAll("'", "'\\''")}'`),
  copyLine: "Copy the line",
  licenceTitle: "Android SDK License Agreement",
  licenceLine: "Google's terms for the SDK, the emulator and its system image. Installing means you accept them.",
  licenceLoading: "Reading Google's licence…",
  licenceAccept: "Accept and install · about 7 GB",
  appStore: "https://apps.apple.com/app/xcode/id497799835",
  kept: (items: Kept[], gb: (size: number) => string) =>
    items.length ? items.map((each) => `${each.what === "sdk" ? "the Android SDK" : `the ${each.name} emulator`}, ${gb(each.size)} in ${each.path}`).join("; ") : "where they are",
  xcodeAbsent: "Xcode can't be installed for you. Get it from the App Store.",
  appleSilicon: "iOS Simulators need an Apple Silicon Mac with Xcode 27.2.",
  runtimeAbsent: "Installs with Xcode's own download from Apple.",
  tryAgain: "Try again",
};
