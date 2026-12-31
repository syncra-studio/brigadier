import { useSyncExternalStore } from "react";

import type { Agent } from "../../../shared/accounts";
import { store as sharedStore } from "../../../shared/store";
import { ask, connected } from "../daemon";
import { plain } from "../../../shared/session/run";

/** A CLI command through the daemon [D40]; the reply's `error` (or `message`) on failure. */
export function run(args: string[]): Promise<Record<string, any>> {
  return new Promise((resolve, reject) =>
    ask({ op: "run", args }, (reply) => (reply.ok ? resolve(reply) : reject(new Error(plain(String(reply.message ?? reply.error ?? "")))))),
  );
}

/** Brigadier's own update (app/main/update.ts): its download's bytes, speed and size, and its release notes' points. */
export type AppUpdate = {
  current: string;
  version: string;
  waiting: boolean;
  state: "available" | "downloading" | "ready";
  percent?: number;
  transferred?: number;
  total?: number;
  speed?: number;
  size?: number;
  notes: string[];
  error?: string;
} | null;
/** Settings › Updates: why updates are off, or the last check's progress (app/main/update.ts). */
export type UpdateStatus = {
  status:
    | { state: "off"; why: string }
    | { state: "idle" | "checking" | "latest" }
    | { state: "available"; version: string; size?: number; error?: string }
    | { state: "downloading"; version: string; percent: number; transferred?: number; total?: number; speed?: number }
    | { state: "ready"; version: string; error?: string }
    | { state: "error"; message: string };
  channel: string;
  /** The restart waits for computer use to end. */
  waiting: boolean;
  /** The packaged app's version (`app.getVersion()`). */
  appVersion?: string;
};

declare global {
  interface Window {
    /** What main does for the page beyond supervising (preload.ts): the folder picker and the intro's staging. */
    brigadier?: {
      pickFolder(): Promise<string | null>;
      /** Folders picked, several with `multi`, starting at `at` (`~/` is home); none when cancelled. */
      pickFolders(options?: { at?: string; multi?: boolean }): Promise<string[]>;
      /** A file picked, under `title`, starting in the folder `at`; null when cancelled. */
      pickFile(title: string, at?: string): Promise<string | null>;
      /** The app menu's commands for the page: "open-folders" (with the paths picked), "add-project", "new-session". */
      onMenu(listener: (command: string, paths?: string[]) => void): () => void;
      onDaemonWarning(pid: number | undefined, listener: (warning: boolean) => void): () => void;
      /** Why the daemon can't start, once it failed twice in a row (main/daemon.ts). */
      onDaemonFailed?(listener: (why: string) => void): () => void;
      /** Whether this load is the reload after the page died (main/crashes.ts), told once. */
      recovered?(): Promise<boolean>;
      /** Native macOS NSEventMaskScrollWheel stream (crates/panel): phase, momentumPhase, deltas, timestamp and viewport coordinates. */
      onScrollWheel?(
        listener: (sample: { phase: number; momentumPhase: number; dx: number; dy: number; precise: boolean; timestamp: number; x: number; y: number; pages: boolean }) => void,
      ): () => void;
      /** How many times the user pressed a mouse button or a key in this window, its frames too. */
      presses?(): Promise<number>;
      closesTab(on: boolean): void;
      /** Whether the app menu's key shortcuts are off for this page (while a press is recorded), or only the device card's ("device"). */
      ignoreMenuKeys(on: boolean | "device"): void;
      /** A dropped file's or folder's path on disk; "" for one that has none. */
      pathForFile(file: File): string;
      /** Opens a web link (http or https) in the browser, with no click needed; never in Brigadier, even as the default one. */
      openLink(url: string): void;
      /** This page can open the links other apps send now: they come as the menu's "open-links". */
      takesLinks(): void;
      /** Whether Brigadier is the default browser. */
      defaultBrowser(): Promise<boolean>;
      /** Asks macOS to make it so, which asks the user; false when macOS wouldn't. */
      makeDefaultBrowser(): Promise<boolean>;
      /** How many times the user has really pressed something: a page can't make one up. */
      presses?(): Promise<number>;
      /** Device windows (device/views.ts): keeps these open, the rest closed. */
      deviceWindows(list: { device: string; x: number; y: number; w: number; h: number; session?: string; pip?: boolean }[]): void;
      /** A device window closed by its own button, or moved or resized (`moved`: by the user); `session` is the layout it's in. */
      onDeviceWindow(listener: (what: "closed" | "bounds", device: string, session: string, bounds?: { x: number; y: number; w: number; h: number; moved?: boolean }, pip?: boolean) => void): () => void;
      focusDeviceWindow(device: string): void;
      /** From a device window: its main window comes forward on the chat `session`, as a notice's click opens it. */
      openChat(session: string): void;
      /** From a device's window: the main window comes forward and gets `command` as a menu's. */
      toMain(command: string, args?: string[]): void;
      deviceWindowLeft(): void;
      /** A device window's own fit: Stay on top, its phone's shape (the window's less `extra`), a PiP's size, presses going through, its drag. */
      deviceWindowSet?(set: { top?: boolean; aspect?: { ratio: number; extraW: number; extraH: number; minW: number; x: number; y: number; zoomed?: boolean }; size?: { w: number; h: number }; through?: boolean; move?: { x: number; y: number; done?: boolean }; turned?: number }): void;
      /** Opens a simulator in Device Hub, behind the app. */
      openDeviceHub?(device: string): void;
      /** An SF Symbol, as a PNG at 4 px per point; null off macOS (device/capture-buttons.tsx). */
      symbol?(name: string): Promise<{ url: string; width: number; height: number } | null>;
      /** Device screens drawn natively under the page, on macOS (device/native.ts): absent elsewhere. */
      screens?: {
        /** The port the helpers hand screens to, and the devices whose screen the app already holds; why not, if none. */
        service(): Promise<{ service: string; ready: string[] } | { error: string }>;
        show(shown: { id: string; device: string; rect: number[]; clip: number[]; radius: number; turn: number; colour: number[]; base: number[]; order: number; page: number[] }): void;
        hide(id: string): void;
        /** A device's screen the app now holds. */
        onReady(listener: (device: string) => void): () => void;
        onFailure(listener: (id: string, reason: string) => void): () => void;
      };
      /** Opens an attachment (`/attachment/<home|session>/<id>`) in its default app. */
      /** False when the file would run a program, so it wasn't opened. */
      /** Asks where, then saves a copy; false when cancelled. */
      saveAttachment(at: string, name: string): Promise<boolean>;
      /** A device's screenshot or recording, by `/capture/<name>`: dragged out, shown in the file manager, opened or trashed (D131). */
      copyFeedback(item: { text: string } | { png: string }, url?: string): Promise<void>;
      feedbackScreenshot(): Promise<string>;
      capture(what: "drag" | "reveal" | "menu" | "copy" | "save" | "failed", at: string, extra?: boolean | string): Promise<{ send: string } | { saved: string } | "close" | "done" | undefined>;
      /** What an open file's tab asks of the system, by the file's place on this computer; null once it's gone (files/system.ts). */
      file(what: string, at: string, app?: string): Promise<unknown>;
      /** A macOS notice; what macOS did with it: shown, blocked (notifications are off for Brigadier), or failed. */
      notify(notice: { title: string; body: string; silent: boolean; sound?: string; session?: string }): Promise<"shown" | "blocked" | "failed" | "skipped">;
      /** Plays one of the notice sounds once, macOS only. */
      playNoticeSound(name: string): void;
      /** Asks for a sound file and makes it the notices' own; false when none was picked. */
      chooseNoticeSound(): Promise<boolean | "long">;
      /** The Dock's badge: the count, none at 0. */
      badge(count: number): void;
      /** The menu bar item's Running list: the sessions an agent works in now. */
      running(sessions: { id: string; title: string }[]): void;
      /** What a Quit would end: chats and workers at work, background commands; it asks first while any runs. */
      working(counts: { chats: number; workers: number; background: number }): void;
      usingComputer(using: { id: string; chat: string; title: string; queued: boolean }[]): void;
      onComputerStop(heard: (id: string) => void): () => void;
      /** Brigadier's own update, downloaded and ready; `waiting` while an agent uses the computer, which the restart waits for (app/main/update.ts). */
      appUpdate(): Promise<AppUpdate>;
      onAppUpdate(listener: (update: AppUpdate) => void): () => void;
      downloadUpdate(): void;
      cancelUpdateDownload(): void;
      restartToUpdate(): void;
      updateStatus(): Promise<UpdateStatus>;
      onUpdateStatus(listener: (update: UpdateStatus) => void): () => void;
      checkForUpdates(): void;
      setBetaUpdates(on: boolean): void;
      /** Several main windows: says the chat this one shows; hears the chats the others show; brings the one with `chat` forward; opens one. */
      windowShows(chat: string | null): void;
      onWindows(listener: (chats: string[]) => void): () => void;
      focusChat(chat: string): void;
      openWindow(at: { space?: string; chat?: string }): void;
      /** A click on a notice, with its session. */
      onNoticeClick(listener: (session: string) => void): () => void;
      /** What macOS lets notices do now: not asked yet, off, allowed but on neither the desktop nor in Notification Center, or on; null where it can't be asked. */
      notificationState(): Promise<"unasked" | "blocked" | "hidden" | "sent" | null>;
      openNotificationSettings(): void;
      /** Brings the window back from the Dock or the menu-bar item, and to the front. */
      showWindow(): void;
      /** System Settings › Privacy & Security at Accessibility or Screen Recording. */
      openPrivacySettings(pane: "accessibility" | "screenRecording"): void;
      /** The window the page is in, as macOS names it: main's pid and its CGWindowID, for Test screen access. */
      ownWindow(): Promise<{ pid: number; window: number } | null>;
      introBegin(): Promise<boolean>;
      introDim(): Promise<void>;
      introShaped(): Promise<void>;
      introLights(): Promise<void>;
      introDimOut(fadeMs: number): Promise<void>;
      introFinish(fadeMs: number): Promise<void>;
      introRelease(): Promise<void>;
      introSound(): Promise<boolean>;
      onIntroEnded(listener: () => void): () => void;
      /** A new window in place of this one, playing the first launch as the profile now says (main.ts). */
      replayIntro(): void;
      /** The platform the window is drawn for: process.platform, or the dev flag's stand-in (BRIGADIER_FAKE_PLATFORM). */
      platform: string;
      /** Whether the tabs are the square ones (shell/square-tabs.ts). */
      square?: boolean;
      /** Moves macOS's traffic lights to x (their y stays on the tab bar's centre line), as the sidebar opens, strips or closes. */
      trafficLights(x: number): void;
      /** A tap on the trackpad (macOS; nothing elsewhere): NSHapticFeedbackPattern's generic, alignment or level change. */
      haptic(pattern: "generic" | "alignment" | "level"): void;
    };
  }
}

/** The first launch's window staging (main's intro.ts); outside the app's window, nothing happens. */
export const intro = {
  begin: async () => (await window.brigadier?.introBegin()) ?? false,
  dim: () => window.brigadier?.introDim(),
  shaped: () => window.brigadier?.introShaped(),
  lights: () => window.brigadier?.introLights(),
  dimOut: (fadeMs: number) => window.brigadier?.introDimOut(fadeMs),
  finish: (fadeMs: number) => window.brigadier?.introFinish(fadeMs),
  release: () => window.brigadier?.introRelease(),
  /** Whether the welcome sound can play without macOS asking for the microphone. */
  canSound: async () => (await window.brigadier?.introSound()) ?? true,
  onEnded: (listener: () => void) => window.brigadier?.onIntroEnded(listener) ?? (() => {}),
};

/** Settings › Replay the intro: Rust unsees the intro, then a new window plays it; nothing else changes. */
export async function replayIntro(): Promise<void> {
  await run(["profile", "--replay"]);
  window.brigadier?.replayIntro();
}

export const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

type Store<T> = { get: () => T; set: (next: T) => void; use: () => T; subscribe: (listener: () => void) => () => void };
export function store<T>(initial: T): Store<T> {
  const shared = sharedStore(initial);
  return { ...shared, use: () => useSyncExternalStore(shared.subscribe, shared.get) };
}

/** One agent as Rust checked it [D45]: each adapter says how it is found, installed and signed in. */
export type { Agent } from "../../../shared/accounts";

/** Static or saved cards arrive with the profile; live checks replace them by name. */
type Agents = { list?: Agent[]; checking: ReadonlySet<string>; error?: string };
const agents = store<Agents>({ checking: new Set() });
export const useAgents = agents.use;
/** An agent's name as people read it, by its id; "The agent" until the list is in. */
export const useAgentLabel = (name: string | undefined) => useAgents().list?.find((agent) => agent.name === name)?.label ?? "The agent";

// Each agent's last shown check: an older reply never lands over a newer one. "*" is every agent.
const shown = new Map<string, number>();
const inFlight = new Map<string, number>();
let seq = 0;
// The last quiet read shown: an older one landing after it doesn't.
let quietShown = 0;
// In-flight live full check shared across boot + onboarding + updates so two callers never double-probe.
let liveAll: Promise<void> | null = null;
let lastFullCheck = 0;

/** Epoch ms of the most recent completed full live agent check, or 0 if none yet. */
export const lastAgentCheckAt = () => lastFullCheck;

function check(args: string[], name = "*", quiet = false): Promise<void> {
  const cached = args.includes("--cached");
  const mine = ++seq;
  // A quiet read shows no "checking" while it goes.
  const count = quiet ? 0 : 1;
  const live = () => [...inFlight.values()].some((each) => each > 0);
  // One begun while a live check went may hold the card from before it.
  const late = (quiet || cached) && live();
  inFlight.set(name, (inFlight.get(name) ?? 0) + count);
  const checking = () => new Set([...inFlight].filter(([, count]) => count > 0).map(([each]) => each));
  agents.set({ ...agents.get(), checking: checking() });
  const done = (next: Partial<Agents>) => {
    inFlight.set(name, inFlight.get(name)! - count);
    agents.set({ ...agents.get(), ...next, checking: checking() });
  };
  return run(args).then(
    (reply) => {
      // A quiet or cached read never lands over a live check still going, nor overwrites newer live results.
      if (quiet && (late || live() || mine < quietShown)) return done({});
      if (quiet) quietShown = mine;
      const before = profile.get().value;
      if (before && !before.git_writer && reply.git_writer) {
        profile.set({ value: { ...before, git_writer: reply.git_writer } });
      }
      const fresh = (reply.agents as Agent[]).filter((agent) => (cached && name === "*" ? (shown.get(agent.name) ?? 0) === 0 : mine > (shown.get(agent.name) ?? 0)));
      if (!quiet && !cached) for (const agent of fresh) shown.set(agent.name, mine);
      const list = agents.get().list;
      if (name === "*") {
        // A full check keeps Rust's order; a newer reply keeps its last card.
        const next = (reply.agents as Agent[]).flatMap((agent) => (fresh.includes(agent) ? [agent] : (list?.filter((each) => each.name === agent.name) ?? [])));
        return done({ list: next, error: undefined });
      }
      if (!cached) agentChanged(name);
      if (!list) return done({});
      done({ list: list.map((agent) => fresh.find((each) => each.name === agent.name) ?? agent), error: undefined });
    },
    (cause) => done({ error: errorText(cause) }),
  );
}

/**
 * Checks every agent, reading the login shell again first (an install may have changed it). With
 * `cached`, the last checks Rust kept land first, at once [D30]. Coalesces concurrent live checks.
 */
export function checkAll(cached = false): Promise<void> {
  const live =
    liveAll ??
    (liveAll = check(["agents"])
      .then(() => {
        lastFullCheck = Date.now();
      })
      .finally(() => {
        liveAll = null;
      }));
  return cached ? Promise.all([check(["agents", "--cached"], "*", true), live]).then(() => {}) : live;
}
/** Every agent's card as Rust last kept it, which its keeper checks in the background: no probe, nothing shown checking [D213]. */
export const readAgents = () => check(["agents", "--cached"], "*", true);
/** Checks one agent again: after its setup run moves, or Retry. `cached`: its last check, and its setup run as it is now, at once. */
export const checkOne = (name: string, cached = false) => check(["agents", name, ...(cached ? ["--cached"] : [])], name, cached);

/** Tells every window of a change, this one too: the browser sends its storage event only to the others. */
export const announce = (key: string, newValue: string) => {
  localStorage.setItem(key, newValue);
  dispatchEvent(new StorageEvent("storage", { key, newValue }));
};
// One agent changed in one window is read again in the others; this one's cards already show it.
const agentChanged = (name: string) => announce("agentChanged", `${name} ${Date.now()}`);
addEventListener("storage", (event) => event.isTrusted && event.key === "agentChanged" && event.newValue && void checkOne(event.newValue.split(" ")[0]!, true));

/**
 * Turns an agent on or off [D2079]: shown at once, then Rust's saved word; on failure it goes back and the error
 * is thrown. A check asked before it never lands over it.
 */
export async function setEnabled(name: string, on: boolean): Promise<void> {
  const before = agents.get().list?.find((agent) => agent.name === name)?.enabled ?? true;
  const show = showOn(name);
  show((agent) => ({ ...agent, enabled: on }));
  try {
    const reply = await run(["settings", "agent", name, on ? "on" : "off"]);
    show((agent) => ({ ...agent, enabled: !(reply.agents_off as string[]).includes(name) }));
    agentChanged(name);
  } catch (cause) {
    show((agent) => ({ ...agent, enabled: before }));
    throw cause;
  }
}

/** Changes one agent's card at once; a change shown through it lands only while no newer one came since. */
function showOn(name: string): (change: (agent: Agent) => Agent) => void {
  const mine = ++seq;
  shown.set(name, mine);
  return (change) => {
    if (shown.get(name) !== mine) return;
    const now = agents.get();
    agents.set({ ...now, list: now.list?.map((agent) => (agent.name === name ? change(agent) : agent)) });
  };
}

const models = new Map<string, Promise<unknown>>();

/**
 * Hides a model from new sessions' pickers, or shows it again [D2082]: shown at once, then Rust's saved list; on
 * failure it goes back and the error is thrown.
 */
export async function setModelOn(name: string, id: string, on: boolean): Promise<void> {
  const before = agents.get().list?.find((agent) => agent.name === name)?.models_off ?? [];
  const show = showOn(name);
  const others = before.filter((each) => each !== id);
  show((agent) => ({ ...agent, models_off: on ? others : [...others, id] }));
  try {
    // One agent's changes go one after another, so the last reply holds all of them.
    const sent = (models.get(name) ?? Promise.resolve()).catch(() => {}).then(() => run(["settings", "model", name, id, on ? "on" : "off"]));
    models.set(name, sent);
    const reply = await sent;
    const mine = (reply.models_off as string[]).filter((each) => each.startsWith(`${name}/`));
    show((agent) => ({ ...agent, models_off: mine.map((each) => each.slice(name.length + 1)) }));
    agentChanged(name);
  } catch (cause) {
    show((agent) => ({ ...agent, models_off: before }));
    throw cause;
  }
}

/**
 * Change: the native file picker in the folder of the CLI it runs now, then Rust checks the file is that agent's CLI
 * and keeps it, and the agent is checked again from it [D2082]. Nothing when cancelled; Rust's reason when refused.
 */
export async function changeAgentPath(agent: Agent): Promise<void> {
  const picked = await window.brigadier?.pickFile(`Choose the ${agent.label}`, agent.path?.replace(/\/[^/]*$/, ""));
  if (!picked) return;
  await run(["settings", "agent-path", agent.name, picked]);
  await checkOne(agent.name);
}

/** What onboarding keeps [D45]: undefined until loaded. */
export type Profile = { name: string; intro_version: number; intro_current: number; onboarded: boolean; /** An agent's CLI was here before onboarding installed any: the longer setup. Decided once, by Rust. */ developer?: boolean; /** The tour offered or taken [D3109]. */ tour_seen?: boolean; /** Settings › Git's "Write with"; null before any model is known [D1224]. */ git_writer?: { backend: string; model: string } | null };
const profile = store<{ value?: Profile; error?: string }>({});
export const useProfile = profile.use;
/** The first launch is still being set up: there is no Home yet to hold a tab. */
export const onboarding = (): boolean => profile.get().value?.onboarded === false;

export function loadProfile(): void {
  run(["profile"]).then(
    (reply) => {
      // Only seed cached agents from profile before any live check has landed.
      if (!agents.get().list) agents.set({ ...agents.get(), list: reply.agents as Agent[] });
      profile.set({ value: reply as Profile });
      void checkAll();
    },
    (cause) => profile.get().value || profile.set({ error: errorText(cause) }),
  );
}

/**
 * Changes the profile: shown at once, then the reply replaces it; on failure it goes back and
 * the error is thrown for the screen to show [D30]. With `away`, a lost daemon is no failure: that shows,
 * and the change goes again once it's back.
 */
let profileSaves = 0;
// One after another, so the last reply holds every change before it.
let saving: Promise<unknown> = Promise.resolve();
addEventListener("storage", (event) => event.key === "profileSaved" && loadProfile());
export async function setProfile(args: string[], shown: Partial<Profile>, away?: Partial<Profile>): Promise<Profile> {
  const before = profile.get().value;
  // Only the latest change's reply is shown, as replies can come back out of order.
  const mine = ++profileSaves;
  if (before) profile.set({ value: { ...before, ...shown } });
  const save = async (): Promise<Profile> => {
    try {
      return (await run(["profile", ...args])) as Profile;
    } catch (cause) {
      const now = profile.get().value;
      if (!away || !now || errorText(cause) !== "disconnected") throw cause;
      profile.set({ value: { ...now, ...away } });
      await connected();
      return save();
    }
  };
  try {
    const sent = saving.then(save);
    saving = sent.catch(() => {});
    const reply = await sent;
    if (mine === profileSaves) profile.set({ value: reply });
    // The other window (Settings or the app) reads it again, as its storage event says.
    localStorage.setItem("profileSaved", String(Date.now()));
    return reply;
  } catch (cause) {
    if (mine === profileSaves) profile.set({ value: before });
    throw cause;
  }
}
