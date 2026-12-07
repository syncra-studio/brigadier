// Settings › Providers' agents and accounts, as Rust reports them (`agents`, `accounts`), and the words both apps say of
// them: the desktop's (accounts/, onboarding/) and the phone's (mobile/src/settings) [D51, D2053, D103].

/** An agent as `agents` checks it. */
export type Agent = {
  name: string;
  label: string;
  install: boolean;
  sign_in: string | null;
  /** Its mark, one SVG from its adapter [D118, D123]; none: a generic terminal. */
  mark: string | null;
  /** Its card's surface once installed, a theme name (`--agent-card-<brand>`), and its docs page [D616]. */
  brand?: string | null;
  docs?: string | null;
  /** Its release notes page, the update menu's "What's new". */
  changelog?: string | null;
  /** Off: left out of new sessions, onboarding and switching; its sessions keep working [D2079]. */
  enabled: boolean;
  /** The command its Update runs, as typed; none: it can't be updated from here [D2082]. */
  update: string | null;
  /** Its models hidden from new sessions' pickers [D2082]. */
  models_off: string[];
  /**
   * A running sign-in's code page, or the one-time code it printed (`device_code`) to enter on that page; once it
   * failed, a sign-in's own `error` words; and `reason`: a failed run's or an ended update's last line, in the CLI's
   * own words [D2077].
   */
  setup: { id: string; action: "install" | "sign-in" | "update"; running: boolean; code: number | null; signal: number | null; code_page: string | null; device_code?: string | null; error?: string | null; reason: string | null; prompts?: boolean } | null;
  path?: string | null;
  version?: string | null;
  /** The newest version its own updater would install, where it could be looked up; `outdated`: newer than `version`. */
  latest?: string | null;
  outdated?: boolean;
  signed_in?: boolean;
  how?: string | null;
  /** Its plan where its CLI names one ("max"). */
  plan?: string | null;
  /** Each login of an agent that keeps several in one home. */
  logins?: string[];
  models?: { id: string; name?: string; local: boolean; legacy?: boolean }[];
  error?: string;
};

export const INHERIT_ACCOUNT = "#default";

export function accountName(account: Account): string {
  if (account.name) return maskEmails(account.name);
  if (account.check.email) return maskEmails(account.check.email);
  return account.id === "" ? OWN_LOGIN : "Added account";
}

export function accountChoices(agent: SwitchAgent) {
  return (agent.accounts?.list ?? []).map((account) => {
    const disabled = account.check.signed_in !== true || account.check.kept_apart === false;
    return { value: account.id, label: accountName(account), disabled, hint: disabled ? "Unavailable" : undefined };
  });
}

/** An install, update or sign-in run, as the setup keeps it. */
export type Run = NonNullable<Agent["setup"]>;

/** One account as Rust checked it in its own home [D51]; `id` "" is the computer's own login. */
export type Account = {
  id: string;
  name: string;
  /** The user manages sign-in in an existing profile outside Brigadier. */
  external?: boolean;
  check: {
    installed: boolean;
    signed_in?: boolean | null;
    how?: string;
    /** Who signed in, where its CLI says: email, plan ("max") and organization. */
    email?: string | null;
    plan?: string | null;
    org?: string | null;
    kept_apart?: boolean;
    profile_unavailable?: boolean;
    models?: string[];
    /** Its usage limits, shortest window first; null where they weren't read [D28]. */
    usage?: Limit[] | null;
    error?: string;
  };
  /** An added account the computer's own login is signed in to as well: one row, saying so. */
  own_login?: boolean;
  /** Until when an automatic switch skips it: its limit's reset as its CLI said, or 5 hours on [D74]. */
  limited_until: number | null;
  /** Its sign-in run, read as the setup's own [D29]. */
  sign_in: Run | null;
};

/** One usage limit: its name ("5-hour", "Weekly · Opus"), the whole percent used, and when it resets (ms). */
/** `at`: when it was read; an old read says so, as the CLI couldn't be asked since [D213]. */
export type Limit = { name: string; used: number; resets: number | null; at?: number };

/** How long ago an old limit was read ("read 25m ago"); null for one read in the last 10 minutes. */
export const readAgo = (limit: Limit, now: number) => (limit.at !== undefined && now - limit.at > 10 * 60_000 ? `read ${countdown(now + (now - limit.at), now)} ago` : null);

/**
 * An agent with its accounts; `accounts` is null for one that keeps one login. `use`: the account picked with Use, the
 * user's own; `now`: the one new work starts on, the pick while it has room, else the one with room Rust puts work on.
 */
export type SwitchAgent = {
  name: string;
  label: string;
  installed: boolean;
  /** `note`: what Rust's last settle of a sign-in said, for 10 min (an account already added) [D221]. */
  accounts: { vendor: string; use: string; now?: string; list: Account[]; note?: string | null } | null;
};

/** The account new work starts on, the one every screen names as in use; an older Mac's word, its pick. */
export const nowOn = (agent: SwitchAgent | undefined) => agent?.accounts?.now ?? agent?.accounts?.use;

/** The account in use, as `nowOn` names it. */
export const inUseOf = (agent: SwitchAgent | undefined) => agent?.accounts?.list.find((each) => each.id === nowOn(agent));

/** One agent in Usage: its account in use's tightest limit, or none while it needs signing in. */
export type UsageEntry = { name: string; label: string; mark: string | null; limit: Limit | null };

/**
 * Usage's rows, both apps' [D41]: the agents on and set up that report usage or need signing in, each by the account in
 * use (`nowOn`), those needing the user first, then the most used.
 */
export function usageEntries(accounts: readonly SwitchAgent[], agents: readonly Agent[]): UsageEntry[] {
  const entries = accounts.flatMap((each): UsageEntry[] => {
    const agent = agents.find((card) => card.name === each.name);
    if (!each.installed || agent?.enabled === false) return [];
    const base = { name: each.name, label: each.label, mark: agent?.mark ?? null };
    const inUse = inUseOf(each);
    if (inUse?.check.signed_in === false || stateOf(agent) === "signIn") return [{ ...base, limit: null }];
    const limit = inUse?.check.signed_in ? tightest(inUse.check.usage ?? []) : null;
    return limit ? [{ ...base, limit }] : [];
  });
  return entries.sort((a, b) => (b.limit?.used ?? Infinity) - (a.limit?.used ?? Infinity));
}

/** The words for a pick that's full: new work goes to `to` until it has room. */
export const PICK_FULL = { badge: "Picked", title: (to: string) => `Your pick. It's full, so new work starts on ${to} until it has room.` };

export type State = "checking" | "running" | "error" | "install" | "signIn" | "noModel" | "ready";

/** Installed, signed in and has a usable model are separate: only the last makes it ready [D45]. */
export function stateOf(agent: Agent | undefined): State {
  if (!agent || agent.path === undefined) return "checking";
  if (agent.setup?.running) return "running";
  if (agent.error) return "error";
  if (!agent.path) return "install";
  if (agent.models?.length) return "ready";
  return agent.signed_in ? "noModel" : "signIn";
}

/**
 * Why a run ended badly, or null: the last line its CLI printed when there is one, else a sign-in's own error words
 * where the agent gives them, else ours [D2078, D1324, D2077]. It stays until tried again.
 */
export function runFailure(run: Run | null | undefined, label: string): string | null {
  if (!run || run.running || run.code === 0) return null;
  if (run.reason) return run.reason;
  if (run.action === "update") return run.code === null ? "The update was stopped." : `The update stopped with code ${run.code}.`;
  if (run.action === "install") return `${label} couldn't be installed. Try again.`;
  return run.error ? `${label}: ${run.error}` : `Signing in to ${label} didn't finish. Try again.`;
}

/** The overview's copy, for Settings search; the page renders this. */
export const OVERVIEW_ROWS = {
  notSetUp: "Agents Brigadier can run that aren't installed yet",
} as const;

/** The one fallback row, both apps' (proposed) [D182]: an agent's other signed-in accounts always go first; this is what happens once all are out. */
export const AT_LIMIT = {
  label: "At a usage limit",
  description: "Work moves to the agent's other signed-in accounts first. Once all are at their limit:",
  options: {
    wait: { label: "Wait for the reset", hint: "Carries on by itself a minute after the limit resets" },
    switch: { label: "Move to the next agent", hint: "Carries on with the next agent in Routing, in a new conversation" },
  },
} as const;

/** "a", "a and b", "a, b and c". */
export const listNames = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** What moving to the next agent, or removing an account, asks first. */
export const SWITCH_ASKS = {
  agentsTitle: "Switch to another agent automatically?",
  agents: (targets: string[]) =>
    `When an agent's accounts are all at their limit, the conversation goes to another vendor's agent${targets.length ? ` (${listNames(targets)})` : ""}, and that agent sees the whole thread, including what it read. You turn it on at your own risk.`,
  removeTitle: (name: string) => `Remove ${name}?`,
  remove: (label: string, keptApart: boolean | undefined, chats: number | null | undefined, external?: boolean) =>
    `${external ? "Brigadier disconnects this profile. Its folder and sign-in stay in place." : keptApart === false ? "Its sign-in kind isn't kept in its own folder, so it isn't signed out: only its folder is deleted." : `${label} signs it out with its own sign-out, then its folder is deleted.`} Your history stays.${chats === null ? " Chats on this account will go on with this computer's login." : chats ? ` ${chats} chat${chats === 1 ? "" : "s"} on this account will go on with this computer's login.` : ""}`,
} as const;

/** What an agent switched off means, on its page's line. */
const OFF_NOTE = "Off: its models are hidden from the model picker, and it gets no work";

/** The computer's own login, as an account row names it. */
export const OWN_LOGIN = "This computer's login";

export const PROFILE_UNAVAILABLE = "Linked profile folder unavailable";

/**
 * How an agent stands, as the old app's row and page said it: the dot's tone and its line. The row counts its
 * accounts and gives its version; the page names its maker, which Rust knows only for an agent with kept-apart accounts.
 */
export function standing(agent: Agent, accounts: SwitchAgent | undefined, page = false): { tone: "ready" | "needs" | "off"; line: string } {
  const state = stateOf(agent);
  const signedIn = accounts?.accounts ? accounts.accounts.list.filter((account) => account.check.signed_in === true).length : agent.signed_in ? 1 : 0;
  // An agent with no account signed in (free or local models) has none to count.
  const count = signedIn > 0 && `${signedIn} ${signedIn === 1 ? "account" : "accounts"}`;
  if (agent.enabled === false) return { tone: "off", line: page ? OFF_NOTE : ["Off", count].filter(Boolean).join(" · ") };
  if (state === "checking") return { tone: "off", line: "Checking…" };
  if (state === "running") return { tone: "off", line: { install: "Installing…", update: "Updating…", "sign-in": "Signing in…" }[agent.setup!.action] };
  if (state === "error") return { tone: "needs", line: agent.error ?? "Couldn't be checked" };
  if (state === "install") return { tone: "needs", line: "Not installed" };
  if (state === "signIn") return { tone: "needs", line: "Not signed in" };
  if (state === "noModel") return { tone: "ready", line: page ? "No model available" : ["No model available", count, versionText(agent)].filter(Boolean).join(" · ") };
  return { tone: "ready", line: page ? ["Ready", accounts?.accounts?.vendor].filter(Boolean).join(" · ") : ["Ready", count, versionText(agent)].filter(Boolean).join(" · ") };
}

/** An agent's version number, whatever words its CLI puts around it ("codex-cli 0.9", "opencode v2.2"). */
export function versionText(agent: Agent): string | null {
  const number = agent.version?.match(/\d+(\.\d+)+\S*/)?.[0];
  return number ? `v${number}` : agent.version || null;
}

/** A plan as the old app wrote it: "max" is "Max". */
export const planName = (plan: string) => `${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;

/** The setup's line while its run goes: what it does, and where to finish it. */
export function setupWords(run: Run, label: string): string {
  if (run.action === "install") return `Installing ${label}… This takes a minute or two.`;
  if (run.action === "update") return `Updating ${label}…`;
  return run.prompts ? `Finish signing in to ${label} below.` : `Finish signing in to ${label} in your browser.`;
}

/*
 * Account emails stay out of sight, the old app's: the first three letters of who, the rest dots, the domain's ending
 * kept (`ste•••••@•••••.com`). A row on an agent's page reveals its own on request.
 */
const DOTS = "•••••";
const EMAIL = /[^\s@;,()<>"']+\x40[^\s@;,()<>"']+\.[A-Za-z]{2,}/g;

export const hasEmail = (text: string) => text.match(EMAIL) !== null;

/** `text` with every email in it masked. */
export function maskEmails(text: string): string {
  return text.replace(EMAIL, (email) => {
    const at = email.lastIndexOf("@");
    const domain = email.slice(at + 1);
    return `${email.slice(0, Math.min(3, at))}${DOTS}@${DOTS}${domain.slice(domain.lastIndexOf("."))}`;
  });
}

/** The limit nearest its end. */
export const tightest = (limits: readonly Limit[]) => limits.reduce<Limit | null>((top, each) => (top && top.used >= each.used ? top : each), null);

/** Usage's tone, the old app's: normal below 80% used, warning from 80%, danger from 90%. */
export const usageTone = (used: number) => (used >= 90 ? "destructive" : used >= 80 ? "warning" : "normal");

const DAY_MS = 86_400_000;
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** When a limit resets: "Resets in 2h 14m" within a day, else its day and time ("Resets Tue 9:00 AM"). */
export function resetsWords(resets: number, now: number): string {
  if (resets - now < DAY_MS) return `Resets in ${countdown(resets, now)}`;
  return `Resets ${WEEKDAY.format(resets)} ${TIME.format(resets)}`;
}

/** "now", "42m", "2h 5m", "3d 4h": the time left until `ms`. */
export function countdown(ms: number, now: number): string {
  const minutes = Math.ceil((ms - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}
