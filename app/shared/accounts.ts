// Settings › Providers' agents and accounts, as Rust reports them (`agents`, `accounts`), and the words both apps say of
// them: the desktop's (accounts/, onboarding/) and the phone's (mobile/src/settings) [D51, D2053, D103].
import { CANT_RUN } from "./words";
/** An agent as `agents` checks it. */
export type Agent = {
  name: string;
  label: string;
  /** First-run copy from the adapter: plain name for newcomers, what its installer adds, its plan need, whether it works free, and connected note. */
  plain_label?: string | null; about?: string | null;
  requirement?: string | null; works_free?: boolean;
  connected_note?: string | null;
  install: boolean;
  sign_in: string | null; /** Its sign-in can also go by a one-time code, good for this many minutes. */ code_minutes?: number | null; /** Its sign-in asks in its terminal, so it needs one shown. */ sign_in_prompts?: boolean; /** Its sign-in page always ends in a code to paste back. */ code_only?: boolean;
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
  setup: { id: string; created?: number; action: "install" | "sign-in" | "update"; running: boolean; code: number | null; signal: number | null; code_page: string | null; device_code?: string | null; error?: string | null; reason: string | null; prompts?: boolean } | null;
  path?: string | null;
  version?: string | null;
  /** The newest version its own updater would install, where it could be looked up; `outdated`: newer than `version`. */
  latest?: string | null;
  outdated?: boolean;
  signed_in?: boolean;
  how?: string | null;
  /** Its plan where its CLI names one ("max"); `refused`: why that plan can't use it. */
  plan?: string | null; refused?: string | null;
  /** Each login of an agent that keeps several in one home. */
  logins?: string[];
  models?: {
    id: string;
    name?: string;
    local: boolean;
    legacy?: boolean;
    default?: boolean;
    efforts?: string[];
    default_effort?: string | null;
    images?: boolean | null;
    draws?: boolean | null;
    fast?: string | null;
    window?: number | null;
    retiring?: { at?: number | null; to?: string | null } | null;
  }[];
  error?: string;
};

export const INHERIT_ACCOUNT = "#default";

export function accountName(account: Account): string {
  if (account.name) return maskEmails(account.name);
  if (account.check.email) return maskEmails(account.check.email);
  return account.id === "" ? OWN_LOGIN : "Added account";
}

/** Where an account's credentials live: Default CLI (~/.claude), Managed, or Linked folder. */
export function accountSource(account: Account, home?: string | null): string {
  if (account.external) return "Linked folder";
  if (account.id === "") return home ? `Default CLI (~/${home})` : "Default CLI";
  return "Managed";
}

/** Whether an account uses subscription quota windows rather than pay-as-you-go API keys. */
export const usesQuota = (account: Account): boolean => account.check.how !== "API key";

/** The row in `agent`'s list representing `id` (mapping "" to its merged `own_login` row, if any). */
const accountRow = (agent: SwitchAgent | undefined, id: string): Account | undefined =>
  agent?.accounts?.list.find((each) => each.id === id || (!id && each.own_login === true));

/** The choice id representing `id` in `accountChoices(agent)`: maps "" to its merged `own_login` row, if any. */
export const accountId = (agent: SwitchAgent | undefined, id: string): string => accountRow(agent, id)?.id ?? id;

export function accountChoices(agent: SwitchAgent) {
  return (agent.accounts?.list ?? [])
    .filter((account) => account.id !== "" || account.check.signed_in === true)
    .map((account) => {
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
  /** All windows including recently-reset unknown ones (`used: null`), in Rust's order. */
  usage?: { name: string; used: number | null; resets: number | null; at?: number; scoped?: boolean }[];
  /** An added account the computer's own login is signed in to as well: one row, saying so. */
  own_login?: boolean;
  /** Until when an automatic switch skips it: its limit's reset as its CLI said, or 5 hours on [D74]; `out_of_credits`: its plan ended or its credits ran out. */
  limited_until: number | null; out_of_credits?: boolean;
  room?: boolean; room_for?: Record<string, boolean>;
  /** Its sign-in run, read as the setup's own [D29]. */
  sign_in: Run | null;
};

/** One usage limit: its name ("5-hour", "Weekly · Opus"), the whole percent used, and when it resets (ms); `at`: when it was read; `scoped`: meters a subset of models rather than the whole account. */
export type Limit = { name: string; used: number; resets: number | null; at?: number; scoped?: boolean };

/** Compact age ("14m ago") for a reading older than 10 minutes; null while fresh. */
export const shortAgo = (limit: Limit, now: number) => (limit.at !== undefined && now - limit.at > 10 * 60_000 ? `${countdown(now + (now - limit.at), now)} ago` : null);

/**
 * An agent with its accounts; `accounts` is null for one that keeps one login. `use`: the default account the user chose, the
 * user's own, null with the computer's login removed and nothing to go on with; `now`: the one new work starts on by
 * default, where Rust's routing puts it from the pick (the pick while it has room), null where none can; `now_for`: each model a limit of its own sends elsewhere, by its id [D182].
 */
export type SwitchAgent = {
  name: string;
  label: string;
  installed: boolean;
  /** `note`: what Rust's last settle of a sign-in said, for 10 min [D221]; `login_removed`: its computer's login taken out of Brigadier. */
  accounts: { vendor: string; home?: string; use: string | null; now?: string | null; now_for?: Record<string, string>; list: Account[]; note?: string | null; login_removed?: boolean } | null;
  /** Single-login agent usage limits, when its adapter reports them. */
  usage?: Limit[] | null;
  room?: boolean; room_for?: Record<string, boolean>;
};

/** The account new work starts on, with `model` where it's known, the one every screen names as in use; an older Mac's word, its pick. */
export const nowOn = (agent: SwitchAgent | undefined, model?: string | null) =>
  ((model ? agent?.accounts?.now_for?.[model] : undefined) ?? (agent?.accounts?.now === undefined ? agent?.accounts?.use : agent.accounts.now)) ?? undefined;

/** The account in use, as `nowOn` names it. */
export const inUseOf = (agent: SwitchAgent | undefined, model?: string | null) => agent?.accounts?.list.find((each) => each.id === nowOn(agent, model));

/** Whether some model starts on another account than the default in use: the provider-wide views say theirs is the default. */
export const byModel = (agent: SwitchAgent | undefined) => Object.keys(agent?.accounts?.now_for ?? {}).length > 0;

/** Limits reported for an account, preferring live usage readings over the last probe check. */
export const limitsOf = (account: Account | undefined): Limit[] =>
  (account?.usage ?? account?.check.usage ?? []).filter((limit): limit is Limit => limit.used !== null);

/** What an account whose plan ended or credits ran out says in place of its usage and reset; null while it can run. */
export const cantRun = (account: Account | undefined, now = Date.now()) => (account?.out_of_credits && account.limited_until !== null && now < account.limited_until ? CANT_RUN.full : null);

/** Whether an account's active quota is completely exhausted (100% on a general window, or under an active limit mark). */
export const isBurned = (account: Account | undefined, now = Date.now()): boolean => {
  if (!account) return false;
  if (account.limited_until !== null && now < account.limited_until) return true;
  const general = activeLimits(limitsOf(account), now).filter((limit) => !limit.scoped);
  return general.some((limit) => limit.used >= 100);
};

/** Rust's routing's word on room, on `model` where known (`room_for`: each that differs); none from an older computer. */
const roomOf = (on: Pick<Account, "room" | "room_for">, model?: string | null): boolean | undefined => (model ? on.room_for?.[model] : undefined) ?? on.room;

/** Whether `account` has room, on `model` where known: Rust's word, else an older computer's read from its usage as before [D343]. */
export const hasRoom = (account: Account | undefined, now = Date.now(), model?: string | null): boolean => {
  const said = account && roomOf(account, model);
  if (said !== undefined) return said;
  if (!account || account.check.signed_in !== true || account.check.kept_apart === false || account.check.profile_unavailable) return false;
  if (account.limited_until !== null && now < account.limited_until) return false;
  const general = activeLimits(limitsOf(account), now).filter((limit) => !limit.scoped);
  return general.every((limit) => limit.used < 100);
};

/** The account new work on `agent` starts on, with `model` where known: Rust's routing's word, `nowOn`, never ranked here. */
export function effectiveAccount(agent: SwitchAgent | undefined, model?: string | null, _now?: number, _allowSwitch?: boolean): string | undefined {
  return nowOn(agent, model);
}

/** Whether a provider has a usable account (or its single login) with room left, on `model` where known. */
export function providerHasRoom(agent: SwitchAgent | undefined, now = Date.now(), model?: string | null): boolean {
  if (!agent) return true;
  if (agent.accounts) {
    const signed = agent.accounts.list.filter((each) => each.check.signed_in === true && each.check.kept_apart !== false && !each.check.profile_unavailable);
    if (signed.length === 0) return true;
    return signed.some((each) => hasRoom(each, now, model));
  }
  return roomOf(agent, model) ?? activeLimits(agent.usage, now).filter((limit) => !limit.scoped).every((limit) => limit.used < 100);
}

/** `accounts` with `id` made the default, as shown at once: in use too where its kept usage has room; Rust's answer settles it. */
export function picking<T extends NonNullable<SwitchAgent["accounts"]>>(accounts: T, id: string, now: number): T {
  const room = hasRoom(accounts.list.find((each) => each.id === id), now);
  return { ...accounts, use: id, ...(room ? { now: id, now_for: {} } : {}) };
}

/** Active (non-expired) usage limits for display. */
export const activeLimits = (limits: readonly Limit[] | null | undefined, now = Date.now()): Limit[] =>
  (limits ?? []).filter((limit) => limit.resets === null || limit.resets > now);

/** The primary provider-wide limit: tightest general window, falling back to tightest scoped only when all windows are scoped. */
export function primaryLimit(limits: readonly Limit[] | null | undefined, now = Date.now()): Limit | null {
  const live = activeLimits(limits, now);
  const general = live.filter((limit) => !limit.scoped);
  return tightest(general.length ? general : live, now);
}

/**
 * Best secondary window to pair beside `primary` in compact views (Providers overview & Sidebar Usage):
 * prefers another window of the same model group (e.g. Weekly beside 5-hour for Gemini), and only
 * surfaces a different model group (like Antigravity's Claude & GPT) when its usage is > 0%.
 */
export function secondaryWindow(primary: Limit, limits: readonly Limit[]): Limit | null {
  const groupOf = (name: string) => (name.includes(" · ") ? name.split(" · ").slice(1).join(" · ") : "");
  const g = groupOf(primary.name);
  const others = limits.filter((each) => each.name !== primary.name);
  const sameGroup = others.find((each) => groupOf(each.name) === g);
  if (sameGroup) return sameGroup;
  const general = others.find((each) => !each.scoped);
  if (general) return general;
  return others.find((each) => each.used > 0) ?? null;
}

/** Compact label for a secondary window shown beside `primary` ("Weekly 14%" when same group, else "Opus 92%"). */
export function secondaryLabel(limit: Limit, primary?: Limit | null): string {
  const parts = limit.name.split(" · ");
  if (parts.length > 1 && primary?.name.includes(" · ")) {
    const g1 = parts.slice(1).join(" · ");
    const g2 = primary.name.split(" · ").slice(1).join(" · ");
    if (g1 === g2) return `${parts[0]} ${limit.used}%`;
  }
  const tail = parts.length > 1 ? parts.at(-1)! : limit.name;
  return `${tail} ${limit.used}%`;
}

/** The active plan: the in-use account's plan when available, falling back to the agent card's plan. */
export const activePlan = (agent: Agent | undefined, accounts: SwitchAgent | undefined): string | null =>
  inUseOf(accounts)?.check.plan ?? agent?.plan ?? null;

/** Visible accounts for an agent (hiding an unsigned-out default CLI login). */
export const visibleAccounts = (accounts: SwitchAgent | undefined): Account[] =>
  (accounts?.accounts?.list ?? []).filter((each) => each.id !== "" || each.check.signed_in === true);

/** One agent in Usage: its account in use's primary limit + all active limits, or its actionable status. */
export type UsageEntry = {
  name: string;
  label: string;
  mark: string | null;
  limit: Limit | null;
  limits?: Limit[];
  account?: string | null;
  status?: "ok" | "signIn" | "limited" | "unavailable" | "error";
  limitedUntil?: number | null;
  error?: string;
  byModel?: boolean;
};

/**
 * Usage's rows, both apps' [D41]: the agents on and set up that report usage or need attention, each by the account in
 * use (`nowOn`), those needing the user first, then the most used.
 */
export function usageEntries(accounts: readonly SwitchAgent[], agents: readonly Agent[], now = Date.now()): UsageEntry[] {
  const entries = accounts.flatMap((each): UsageEntry[] => {
    const agent = agents.find((card) => card.name === each.name);
    if (!each.installed || agent?.enabled === false) return [];
    const inUse = inUseOf(each);
    const visible = visibleAccounts(each);
    const multi = visible.length > 1;
    const base = {
      name: each.name,
      label: each.label,
      mark: agent?.mark ?? null,
      account: multi && inUse ? accountName(inUse) : null,
      byModel: byModel(each),
    };
    if (inUse?.check.profile_unavailable) return [{ ...base, limit: null, status: "unavailable", error: PROFILE_UNAVAILABLE }];
    const signedIn = inUse ? inUse.check.signed_in === true : agent?.signed_in === true;
    const signedOut = inUse ? inUse.check.signed_in === false : stateOf(agent) === "signIn";
    if (signedOut && !signedIn) return [{ ...base, limit: null, status: "signIn" }];
    const raw = inUse ? inUse.check.usage : each.usage;
    const live = activeLimits(raw, now);
    const cant = cantRun(inUse, now), limit = cant ? null : primaryLimit(live, now);
    if (limit) return [{ ...base, limit, limits: live, status: "ok" }];
    if (inUse?.limited_until && now < inUse.limited_until) return [{ ...base, limit: null, status: "limited", limitedUntil: inUse.limited_until, error: cant ?? undefined }];
    return [];
  });
  const rank = (entry: UsageEntry) => {
    if (entry.status === "signIn" || entry.status === "unavailable") return 10_000;
    if (entry.status === "limited") return 1000;
    return entry.limit?.used ?? 0;
  };
  return entries.sort((a, b) => rank(b) - rank(a));
}

/** The default account's words, the one the user chose (`use`); while new chats start elsewhere, `away` on its row, `here` on `nowOn`'s. */
export const DEFAULT = {
  aside: "New chats start on your default account",
  badge: "Default",
  title: (scoped: boolean) => (scoped ? "New chats start on this account. A model with a limit of its own can start on another." : "New chats start on this account"),
  make: "Make default", makeTitle: "Start new chats on this account",
  away: (full: boolean, resets: string | null, to: string) => `${!full ? "New" : resets ? `Full, ${resets.charAt(0).toLowerCase()}${resets.slice(1)} · new` : "Full · new"} chats start on ${to} ${full && resets ? "until then" : "for now"}`,
  here: (from: string | null) => `New chats start here ${from ? `until ${from} resets` : "for now"}`,
};

/** When a full account has room again, from what Rust keeps of it: its limit mark, else its latest full general window's reset; null while it has room. */
export function fullUntil(account: Account | undefined, now = Date.now()): number | null {
  if (account?.limited_until && now < account.limited_until) return cantRun(account, now) ? null : account.limited_until;
  return activeLimits(limitsOf(account), now).reduce<number | null>((last, limit) => (!limit.scoped && limit.used >= 100 && limit.resets !== null && limit.resets > (last ?? 0) ? limit.resets : last), null);
}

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

/** The one fallback row, both apps' (proposed) [D182]: moving to the agent's other accounts, or on to the next agent, only once the user turns it on [session-design-research D100]. */
export const AT_LIMIT = {
  label: "At a usage limit",
  description: "When an account runs out, Brigadier can carry on with another. It never does unless you choose it here.",
  options: {
    wait: { label: "Wait for the reset", hint: "Carries on by itself a minute after the limit resets" },
    accounts: { label: "Move to my other accounts", hint: "Carries on with the agent's other signed-in accounts, in a new conversation, and starts new work on them too" },
    switch: { label: "Other accounts, then the next agent", hint: "Once all accounts are at their limit, leads follow Plan & orchestrate in Routing and workers follow their own job" },
  },
} as const;

/** AT_LIMIT's choices, for its Select in Settings › Providers and the composer ring's popover. */
export const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/** The composer ring's popover words. */
export const USAGE_WORDS = {
  title: "Usage",
  description: "Usage limits across your agents and what Brigadier does when an account runs out.",
  allAccounts: "All accounts, in Settings",
  ringTip: (used: number, name: string) => `${used}% of ${name} limit used`,
  ringAccounts: "Accounts and usage limits",
  accounts: "Accounts",
  automatic: "Automatic",
  automaticLine: (name: string) => `Starts on ${name} now`,
} as const;

/** The fallback a reply's two switches make. */
export const atLimit = (agents?: boolean, accounts?: boolean) => (agents ? "switch" : accounts ? "accounts" : "wait");
export type AtLimit = ReturnType<typeof atLimit>;
/** The `switching` arguments for a fallback. */
export const atLimitArgs = (to: AtLimit) => ["switching", "--agents", to === "switch" ? "on" : "off", "--accounts", to === "wait" ? "off" : "on"];

/** "a", "a and b", "a, b and c". */
export const listNames = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** What moving to the next agent, or removing an account, asks first. */
export const SWITCH_ASKS = {
  agentsTitle: "Switch to another agent automatically?",
  agents: (targets: string[]) =>
    `When an agent's accounts are all at their limit, the conversation goes to another vendor's agent${targets.length ? ` (${listNames(targets)})` : ""}, and that agent sees the whole thread, including what it read. You turn it on at your own risk.`,
  removeTitle: (name: string) => `Remove ${name}?`,
  remove: (label: string, keptApart: boolean | undefined, chats: number | null | undefined, external?: boolean, loginRemoved?: boolean, to = loginRemoved ? "another account" : "this computer's login") =>
    `${external ? "Brigadier disconnects this profile. Its folder and sign-in stay in place." : keptApart === false ? "Its sign-in kind isn't kept in its own folder, so it isn't signed out: only its folder is deleted." : `${label} signs it out with its own sign-out, then its folder is deleted.`} Your history stays.${chats === null ? ` Chats on this account will go on with ${to}.` : chats ? ` ${chats} chat${chats === 1 ? "" : "s"} on this account will go on with ${to}.` : ""}`,
  removeLogin: (label: string, chats: number | null | undefined) =>
    `Brigadier stops using this login. ${label} stays signed in on this computer, and you can add it back here.${chats ? ` ${chats} chat${chats === 1 ? "" : "s"} on it will go on with another account.` : ""}`,
} as const;

/** What an agent switched off means, on its page's line. */
const OFF_NOTE = "Off: its models are hidden from the model picker, and it gets no work";

/** The computer's own login, as an account row names it. */
export const OWN_LOGIN = "Default CLI login";
export const ADD_LOGIN = `Add back ${OWN_LOGIN}`;

export const PROFILE_UNAVAILABLE = "Linked profile folder unavailable";

/**
 * How an agent stands, as the old app's row and page said it: the dot's tone and its line. The row counts its
 * accounts and gives its version; the page names its maker, which Rust knows only for an agent with kept-apart accounts.
 */
export function standing(agent: Agent, accounts: SwitchAgent | undefined, page = false): { tone: "ready" | "needs" | "off"; line: string } {
  const state = stateOf(agent);
  const usableAccounts = accounts?.accounts
    ? accounts.accounts.list.filter((account) => account.check.signed_in === true && account.check.kept_apart !== false)
    : [];
  const multiLogins = !accounts?.accounts && (agent.logins?.length ?? 0) > 0 ? agent.logins!.length : 0;
  const signedIn = accounts?.accounts ? usableAccounts.length : multiLogins || (agent.signed_in ? 1 : 0);
  const count = multiLogins > 0
    ? `${multiLogins} ${multiLogins === 1 ? "login" : "logins"}`
    : signedIn > 0 && `${signedIn} ${signedIn === 1 ? "account" : "accounts"}`;
  const active = usableAccounts.length > 1 ? inUseOf(accounts) : undefined;
  const activeTag = active ? `new chats on ${accountName(active)}` : null;
  if (agent.enabled === false) return { tone: "off", line: page ? OFF_NOTE : ["Off", count, versionText(agent)].filter(Boolean).join(" · ") };
  if (state === "checking") return { tone: "off", line: "Checking…" };
  if (state === "running") return { tone: "off", line: { install: "Installing…", update: "Updating…", "sign-in": "Signing in…" }[agent.setup!.action] };
  // Its page and the menu offer Try again; it stays until tried again or closed, as runFailure's.
  if (agent.setup?.action === "update" && agent.setup.code !== 0) return { tone: "needs", line: "Update failed" };
  if (state === "error") return { tone: "needs", line: agent.error ?? "Couldn't be checked" };
  if (state === "install") return { tone: "needs", line: "Not installed" };
  if (state === "signIn" && usableAccounts.length === 0) return { tone: "needs", line: "Not signed in" };
  if (state === "noModel" && usableAccounts.length === 0) return { tone: "ready", line: page ? "No model available" : ["No model available", count, versionText(agent)].filter(Boolean).join(" · ") };
  return { tone: "ready", line: page ? ["Ready", accounts?.accounts?.vendor].filter(Boolean).join(" · ") : ["Ready", count, activeTag, versionText(agent)].filter(Boolean).join(" · ") };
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

/** The limit nearest its end, skipping windows whose reset has already passed. */
export const tightest = (limits: readonly Limit[], now = Date.now()) =>
  activeLimits(limits, now).reduce<Limit | null>((top, each) => (top && top.used >= each.used ? top : each), null);

/** Usage's tone, the old app's: normal below 80% used, warning from 80%, danger from 90%. */
export const usageTone = (used: number) => (used >= 90 ? "destructive" : used >= 80 ? "warning" : "normal");

const DAY_MS = 86_400_000;
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** When a limit resets: "Resets in 2h 14m" within a day, "Resets Tue 9:00 AM" beyond, "Resetting…" once past. */
export function resetsWords(resets: number, now: number): string {
  if (resets <= now) return "Resetting…";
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
