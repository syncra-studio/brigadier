// The app's settings as Rust keeps them (`settings`), and Settings › General's and Behavior's words both apps say:
// the desktop's (settings/) and the phone's (mobile/src/settings) [D71, D2004, D103].

import { type Agent, stateOf } from "./accounts";
import { hhmm } from "./words";

/**
 * What Rust last said (`base`) with the changes still on their way on top, oldest first: each is shown at once, and a
 * refused one drops only itself [D30]. Save them one at a time, so Rust's replies come in order.
 */
export function changesOver<T>(base: { get: () => T; set: (value: T) => void }, show: (value: T) => void) {
  const going: ((was: T) => T)[] = [];
  const now = () => going.reduce((all, change) => change(all), base.get());
  return {
    now,
    busy: () => going.length > 0,
    land(value: T) {
      base.set(value);
      show(now());
    },
    /** Gives what settles it: whether it was taken, and what Rust then said, where it says it whole. */
    add(change: (was: T) => T) {
      going.push(change);
      show(now());
      return (ok: boolean, value = change(base.get())) => {
        going.splice(going.indexOf(change), 1);
        if (ok) base.set(value);
        show(now());
      };
    },
  };
}

/** The app's settings as Rust keeps them, each with Rust's default [D71, D2004]. */
export type Settings = {
  default_level: "ask" | "auto" | "full";
  notify_finished: "background" | "always" | "never";
  notify_needs_you: boolean;
  sound: boolean;
  /** Linux Android streams use system OpenH264, or Cisco's separate download (D87). */
  sim_openh264: boolean;
  /** Windows Android streams use Media Foundation's H.264, unless turned off (D91, D93). */
  sim_h264: boolean;
  /** ✕ on a device tab: ask, or the pick "Don't ask again" kept: keep it running, or shut it down (owner, 2026-12-06). */
  sim_close: "ask" | "keep" | "shutdown";
  /** Which sound: one of macOS's own, or the file the user chose (`file`) [D2020]. */
  notice_sound: (typeof NOTICE_SOUNDS)[number] | "file";
  /** What the last notice did: none sent yet, went through, or macOS refused it [D2024]. */
  notices: "unasked" | "sent" | "blocked";
  awake: "off" | "work" | "always";
  /** Keeping awake holds with the lid closed too [D333]. */
  awake_lid: boolean;
  /** What every agent starts with, each on unless turned off, but memory and the connectors [D26]: the user's own rules files, the project's, the
   * commit and pull request style, its own memory (workers never) [D33], the user's hooks and plugins [D43]. */
  global_rules: boolean;
  /** The rules typed in Settings › Behavior, which every agent reads; `global_rules` turns them off with the files. */
  rules_text: string;
  project_rules: boolean;
  commit_rules: boolean;
  memory: boolean;
  user_hooks: boolean;
  /** Agents may call the connectors of the user's agent accounts; off until turned on. */
  account_connectors: boolean;
  /** Where web links and local dev URLs open: Brigadier's browser or the default one (Settings › Browser) [D507]. */
  web_links_in: "brigadier" | "system";
  local_links_in: "brigadier" | "system";
  /** Where agents open, check and screenshot pages: Brigadier's browser, held on every path, or the default one. */
  agent_browser: "brigadier" | "system";
  /** Minutes before idle agent-opened tabs auto-close ("0" = never); 15 unless set. */
  agent_tab_cleanup_mins: "0" | "5" | "15" | "30" | "60";
  /** An agent cursor shows where computer use acts; on unless turned off [D956]. */
  computer_cursor: boolean;
  /** The thread's column centred or the pane's full width, and its messages in bubbles or stacked [D914, D915]. */
  thread_width: "centered" | "full";
  message_layout: "bubbles" | "stacked";
  /** Whether agents can draw forms, charts and small tools in the thread. */
  a2ui: boolean;
  /** Agents are told Brigadier's way of writing replies; off, each writes its own way. */
  reply_style: boolean;
  /** The sidebar shows a Pull requests folder by itself while chats there have open ones; on unless turned off. */
  live_pr_folders: boolean;
  /** The models starred in the model picker, as `<agent>/<id>`. */
  models_starred: string[];
  /** Settings › Git, the old app's: how commit messages and pull requests are written, by Brigadier and its agents; Custom's instructions. */
  commit_style: GitStyle;
  commit_instructions: string;
  pr_style: GitStyle;
  pr_instructions: string;
  /** AI co-author lines left out of Brigadier's messages and the agents' commits; on unless turned off. */
  omit_ai_coauthors: boolean;
  /** Starts new branch names, a project's own prefix winning; "" for none. */
  branch_prefix: string;
  /** Settings › Brigadier Vault: on, set up once, how long a reveal stays unlocked, what agents may fill. */
  vault_enabled: boolean;
  vault_setup_done: boolean;
  vault_auto_lock: "15m" | "1h" | "1d" | "1w" | "never";
  vault_agent_access: "grants" | "always-ask" | "off";
  /** The user's own autofill in Brigadier's browser: offered, submitted after filling, and on http pages too. */
  vault_autofill: boolean;
  vault_auto_submit: boolean;
  vault_allow_insecure: boolean;
  /** No longer shown: kept so saved settings still load (agents pause at a login under Agent sign-in's "Pause for me"). */
  apple_passwords_mode: "off" | "pause-to-unlock";
  /** Opt into pre-release beta builds alongside stable updates; off until turned on. */
  beta_updates: boolean;
};

export type GitStyle = "repository" | "conventional" | "custom";

/** General's rows both apps show (the old app's words). */
export const GENERAL_WORDS = {
  permission: { label: "Default permission level", description: "Choose how much new chats may do without asking. Untrusted projects still start on Ask.", section: "Thread" },
  chatLayout: { label: "Chat layout", description: "Centered with your messages in bubbles, or stacked across the panel", section: "Thread" },
  livePrFolders: { label: "Pull request folders", description: "Show a live Pull requests folder in each space for open pull requests from your chats and repositories", section: "Sidebar" },
  notifyFinished: { label: "Notify when a chat finishes", description: "A notification when a chat is done", section: "Alerts" },
  needsYou: { label: "When something needs you", description: "Approvals and questions waiting for your answer", section: "Alerts" },
  keepAwake: { label: "Keep the computer awake", description: "Whether this computer may sleep while Brigadier is open", section: "Power" },
  lidClosed: { label: "Keep going with the lid closed", description: "Applied whenever the computer is kept awake", section: "Power" },
  feedback: { label: "Send feedback", description: "Report a problem or suggest something to improve", section: "Help" },
} as const;

export const CHAT_LAYOUTS: readonly { value: Settings["message_layout"]; label: string }[] = [
  { value: "bubbles", label: "Bubbles" },
  { value: "stacked", label: "Stacked" },
];
/** Bubbles or Stacked: the thread's width and its messages in one save, so a failure never leaves them apart [D914, D915]. */
export const chatLayout = (mode: Settings["message_layout"]): Partial<Settings> => ({ thread_width: mode === "bubbles" ? "centered" : "full", message_layout: mode });

export const KEEP_AWAKE: readonly { value: Settings["awake"]; label: string; hint: string }[] = [
  { value: "off", label: "Off", hint: "The computer sleeps as it normally would" },
  { value: "work", label: "While agents work", hint: "The screen stays on and the computer doesn't sleep while an agent is working" },
  { value: "always", label: "Always", hint: "The screen stays on and the computer doesn't sleep until you turn this off" },
];

/** Tip for the sidebar foot's bulb while this computer is being kept awake; null when it may sleep. */
export function keptAwakeTip(mode: Settings["awake"] | undefined, working: number, night: boolean, platform?: string): string | null {
  const computer = platform === "darwin" ? "Mac" : "computer";
  if (night) return `This ${computer} is kept awake for an overnight run. Click to change.`;
  if (mode === "always") return `This ${computer} is kept awake. Click to change.`;
  if (mode !== "off" && working > 0) return `This ${computer} is kept awake while agents work. Click to change.`;
  return null;
}

/** The sleep a low battery brought with the lid closed, till seen: the old Keep awake menu's line. */
export const sleptLine = ({ at, percent }: { at: number; percent: number }) => `Slept at ${hhmm(at)}, battery at ${percent}%, lid closed`;

/** macOS's own alert sounds, in /System/Library/Sounds, Funk the default: a notice plays one by its name. */
export const NOTICE_SOUNDS = ["Funk", "Basso", "Blow", "Bottle", "Frog", "Glass", "Hero", "Morse", "Ping", "Pop", "Purr", "Sosumi", "Submarine", "Tink"] as const;

export const NOTIFY_FINISHED: readonly { value: Settings["notify_finished"]; label: string; hint: string }[] = [
  { value: "background", label: "In the background", hint: "Only while Brigadier isn't the app in front" },
  { value: "always", label: "Always", hint: "Also while you're in Brigadier" },
  { value: "never", label: "Never", hint: "No notification when work is done" },
];

/** Behavior's rows both apps show, in its order. The workers' description is proposed [D3029]. */
export const CONFIGURATION_WORDS = {
  // The labels are w10's and the owner's [D26, D43]; an agent adds its own words where it can't do as the rest (`withNotes`) [D47].
  global_rules: {
    label: "Your rules",
    description: "This box, your own rules files from your home folder, and the files they link.",
  },
  reply_style: { label: "Brigadier’s reply style", description: "Short, plain lines. Off, each agent writes its own way." },
  a2ui: { label: "Interactive replies", description: "Let agents draw forms, charts and small tools in their replies. Ones already in a chat stay usable." },
  project_rules: {
    label: "Project rules",
    description: "This project’s CLAUDE.md and AGENTS.md files, and the files they link.",
    section: "What agents start with",
  },
  memory: {
    label: "Agents’ own memory",
    description: "Each agent keeps its own notes between chats. Workers never do.",
    section: "What agents start with",
  },
  user_hooks: {
    label: "Your hooks and plugins",
    description: "Your own hooks and plugins run in every agent, after Brigadier’s.",
    section: "What agents start with",
  },
  account_connectors: {
    label: "Connectors from your agent accounts",
    description: "Every agent can use the connectors, like mail or files, from the accounts your agents are signed in to. Your servers in Plugins work either way. A chat already running may need its agent to start again.",
    section: "What agents start with",
  },
} as const;

/** Behavior's section on what agents start with: its line. */
export const AGENTS_START_LINE = "What Brigadier gives every agent when it starts. A change reaches a running chat the next time its agent starts.";

/** Behavior's page line. */
export const CONFIGURATION_LINE = "Set once, the same for every agent and account.";

/** How the lid stands, as Rust reads it: no rule yet, battery too low, sleep off now (Brigadier's or another app's), ready [D333], or no hold on this system. */
export type LidState = "setup" | "low" | "on" | "ready" | "unsupported";

/** What the lid switch does, as it stands now: the old app's words. */
export function lidHint(settings: Settings, state: { state?: LidState; settingUp?: boolean }): string {
  if (state.settingUp) return "Waiting for the administrator password…";
  if (settings.awake === "off") return "Takes effect once keeping awake is on";
  if (state.state === "setup") return "Asks for your administrator password once";
  if (state.state === "low" && settings.awake_lid) return "The battery is low, so closing the lid sleeps the computer; plug it in";
  if (state.state === "on" && settings.awake_lid) return "Sleep is off, even with the lid closed; keep it plugged in";
  return "Applied whenever the computer is kept awake; best plugged in";
}

/** Git's rows, for the page and for Settings search. */
export const GIT_ROWS = {
  writer: { label: "Write with", description: "The model that writes a pull request’s title and message, and its commit’s, when you leave them empty", section: "Messages" },
  commitRules: {
    label: "Apply commit and pull request styles to agents",
    description: "Give agents the commit and pull request styles set here. Off, agents follow your rules files and the repository’s history.",
    section: "Messages",
    formerly: ["Commit and pull request rules"],
  },
  commitStyle: { label: "Commit messages", description: "How commit messages are written: the ones Brigadier writes for you and the agents’ own commits", section: "Messages" },
  commitInstructions: { label: "Commit instructions", description: "Your own guidance for commit messages, with Custom instructions", section: "Messages" },
  omitAiCoauthors: { label: "Leave out AI co-author lines", description: "Brigadier’s messages and the agents’ commits leave out Co-authored-by and generated-with lines that name an AI", section: "Messages" },
  prStyle: { label: "Pull requests", description: "How an agent writes a pull request’s title and description when you ask it to open one", section: "Messages" },
  prInstructions: { label: "Pull request instructions", description: "Your own guidance for pull requests, with Custom instructions", section: "Messages" },
  branchPrefix: { label: "Branch prefix", description: "Starts the names of new branches Brigadier makes; a project’s own prefix wins", section: "Branches" },
} as const;

/** The styles Commit messages and Pull requests offer (the old app's words); `what` is "commits" or "pull requests". */
export const GIT_STYLES = (what: string): readonly { value: GitStyle; label: string; hint: string }[] => [
  { value: "repository", label: "Follow this repository", hint: `Written like the repository’s recent ${what}.` },
  { value: "conventional", label: "Conventional Commits", hint: "A type and a short summary, like “fix: keep the chat after a restart”." },
  { value: "custom", label: "Custom instructions", hint: "Your own guidance, written here." },
];

/** The Browser page's rows, for the page and for Settings search (the old app's words). */
export const BROWSER_ROWS = {
  webLinks: { label: "Open web links in", description: "Where links in answers, search results and pull requests open", section: "General" },
  localLinks: { label: "Open local dev URLs in", description: "Where localhost and other local development sites open, such as a running preview", section: "General" },
  agentBrowser: { label: "Agents browse in", description: "Where agents open, check and screenshot pages. Brigadier's browser leaves your own browsers alone", section: "General" },
  data: { label: "Browsing data", description: "Clear the built-in browser's cookies, site data and cache", section: "General" },
  agentTabCleanup: { label: "Clean up agent-opened tabs", description: "Close idle tabs opened by agents after a delay, sooner once a worker finishes; dragging a tab out keeps it", section: "General" },
  searchEngine: { label: "Search engine", description: "What the address bar searches with. A shortcut and a space first, such as @bing, searches with that one instead" },
  profiles: { label: "Profiles", description: "Separate sign-ins for each part of your life, and which profile new chats start on" },
  sitePermissions: { label: "Site permissions", description: "Sites you let use your camera, microphone or location, and sites you didn't" },
} as const;

/** A setting's row with what each agent in use adds of it. */
export function withNotes<R extends { description: string }>(key: string, row: R, agents: readonly Agent[]): Omit<R, "description"> & { description: string } {
  const notes = agents.flatMap((each) => (each.enabled && stateOf(each) !== "install" && each.notes?.[key]) || []);
  return { ...row, description: [row.description, ...notes].join(" ") };
}

/** Behavior's last list: what else shapes agents, each a link to its row on its own page. */
export const AGENT_LINKS = {
  title: "Also for agents",
  rows: [
    { page: "git", label: "Git", row: GIT_ROWS.commitRules },
    { page: "git", label: "Git", row: GIT_ROWS.omitAiCoauthors },
    { page: "browser", label: "Browser", row: BROWSER_ROWS.agentBrowser },
  ],
} as const;

export const AGENT_TAB_CLEANUP = [
  { value: "0", label: "Never" },
  { value: "5", label: "After 5 min" },
  { value: "15", label: "After 15 min" },
  { value: "30", label: "After 30 min" },
  { value: "60", label: "After 1 hour" },
] as const;

/** Where a kind of link opens. */
export const LINK_TARGETS = [
  { value: "brigadier", label: "Brigadier's browser" },
  { value: "system", label: "Your default browser" },
] as const;

/** The Computer use page's rows, for the page and for Settings search (the old app's words, macOS's) [D911, D912]. */
export const COMPUTER_USE_ROWS = {
  enable: { label: "Let chats use apps on this Mac", description: "Chats and their workers can see and control apps in the background.", section: "Setup" },
  accessibility: { label: "Accessibility", description: "Read what's in app windows and use their controls", section: "Setup" },
  screenRecording: { label: "Screen Recording", description: "See app windows, to check what happened", section: "Setup" },
  cursor: { label: "Show cursor", description: "A cursor shows where an agent clicks, types and scrolls. Your own pointer stays yours.", section: "Options" },
  /** Said here and in the chat the first time computer use acts in another browser [D2032]. */
  browser: { label: "For web pages, Brigadier's browser is faster and leaves your own browsers alone.", section: "Options" },
} as const;

export const WINDOWS_COMPUTER_USE_ROWS = {
  enable: {
    ...COMPUTER_USE_ROWS.enable,
    label: "Let chats use apps on this computer",
    description: "Apps run as administrator can't be controlled.",
  },
  cursor: COMPUTER_USE_ROWS.cursor,
  browser: COMPUTER_USE_ROWS.browser,
} as const;

/** The Computer use page's other words: its one state line, its steps' and Test screen access's [C91] (proposed). */
export const COMPUTER_USE_WORDS = {
  off: "Computer use is off.",
  downloading: "Downloading Brigadier Computer Use…",
  starting: "Starting Brigadier Computer Use…",
  absent: "This build of Brigadier has no Brigadier Computer Use, so chats can't use apps here.",
  next: { accessibility: "Next: allow Accessibility below.", screenRecording: "Next: allow Screen Recording below.", capture: "Next: test screen access below." },
  ready: "Ready. Chats can see and control apps on this Mac.",
  windowsReady: "Ready. Chats can see and control apps on this computer.",
  retry: "Try again",
  allowed: "Allowed",
  allow: "Allow…",
  openSettings: "Open System Settings",
  /** Opens Import from another browser over Settings › Browser, beside the browser row's words. */
  importSignIns: "Import your sign-ins",
  /** The phone's, which can't open that page: where it is on the Mac. */
  importOnMac: "Import your sign-ins on your Mac, in Settings › Browser.",
  /** A step asked once: macOS doesn't ask again, so the step says where to turn it on. */
  asked: "In System Settings, turn on Brigadier Computer Use, then come back here.",
  test: {
    label: "Test screen access",
    busy: "Testing…",
    noWindow: "Couldn't find Brigadier's window.",
    /** Screen Recording is on, but macOS asks once more at the helper's first picture, then about monthly [C91]. */
    ask: "macOS asks once more before the first picture. Test now and choose Allow.",
    passed: (when: string) => `Last test passed ${when}. macOS may ask again about once a month: choose Allow.`,
    failed: (when: string) => `Last test failed ${when}. Test again, and choose Allow if macOS asks.`,
  },
} as const;

/** What a chat says when an agent used another browser, by what would help. */
export const otherBrowser = (feature?: string | null) =>
  feature === "browser"
    ? { text: "Agents can open web pages in Brigadier's own browser, beside the chat.", feature, label: "Use Brigadier's browser" }
    : { text: COMPUTER_USE_ROWS.browser.label, feature: "browser-import", label: COMPUTER_USE_WORDS.importSignIns };

/** The Vault page's own line; `encrypted`: how, as each app can say it. */
export const vaultLine = (encrypted: string) => `Saved logins, payment cards, addresses and secrets, encrypted ${encrypted}. Agents fill them by reference and never see the values.`;

/** The Brigadier Vault page's rows, for the page and for Settings search. */
export const VAULT_ROWS = {
  use: { label: "Use Brigadier Vault", description: "Let your agent sign in and get work done, without ever seeing your passwords", section: "Vault" },
  open: { label: "Saved logins & secrets", description: "Search, add, edit or copy 2FA codes", section: "Vault", formerly: ["Open Brigadier Vault"] },
  agentAccess: { label: "Agent sign-in", description: "When agents may fill your saved logins for you", section: "Agent sign-in", formerly: ["Agent access"] },
  grants: { label: "Active site grants & fill history", description: "Revoke a site's approval, and see what agents filled lately", section: "Agent sign-in" },
  import: { label: "Import passwords", description: "Apple Passwords, 1Password, Bitwarden, Proton Pass, NordPass, Dashlane, LastPass or CSV", section: "Vault" },
  export: { label: "Export", description: "Download your credentials as CSV or JSON", section: "Vault" },
  autoLock: { label: "Auto lock", description: "Ask for Touch ID again after this long", section: "Security & Autofill" },
  autofill: { label: "Autofill passwords", description: "Offer your saved logins on websites in Brigadier's browser", section: "Security & Autofill" },
  autoSubmit: { label: "Auto-submit after Autofill", description: "Submit login forms after filling saved credentials", section: "Security & Autofill" },
  insecure: { label: "Allow on insecure sites", description: "Offer Autofill on pages without HTTPS", section: "Security & Autofill" },
} as const;

export const VAULT_AUTO_LOCK: readonly { value: Settings["vault_auto_lock"]; label: string }[] = [
  { value: "15m", label: "15 minutes" },
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "1w", label: "1 week" },
  { value: "never", label: "Never" },
];

/** How long each Auto lock choice keeps a Touch ID check good for, in ms. */
export const VAULT_LOCK_MS: Record<Settings["vault_auto_lock"], number> = { "15m": 900_000, "1h": 3_600_000, "1d": 86_400_000, "1w": 604_800_000, never: Infinity };

export const VAULT_AGENT_ACCESS: readonly { value: Settings["vault_agent_access"]; label: string; hint: string }[] = [
  { value: "grants", label: "Sign in automatically", hint: "Payment cards always ask. Everything else saved is used automatically in Full access, and saved logins in Auto. Otherwise logins need one 30-day approval per site, and addresses and other secrets ask each time." },
  { value: "always-ask", label: "Ask every time", hint: "Shows an approval card before filling any saved login." },
  { value: "off", label: "Pause for me", hint: "Always stops at login pages so you sign in yourself (for example, with another password manager or passkeys)." },
];
