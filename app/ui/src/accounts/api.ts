import { useEffect, useSyncExternalStore } from "react";

import { type AtLimit, atLimitArgs, picking, type SwitchAgent } from "../../../shared/accounts";
import type { Connections } from "../../../shared/words";
import { showToast } from "../components/toast";
import { checkAll, checkOne, errorText, readAgents, run } from "../onboarding/api";

export type { Account, SwitchAgent } from "../../../shared/accounts";

// One shared 30s clock for Usage popover, Providers overview, and Provider detail so countdowns
// and expired resets stay live without per-component timers.
let clockNow = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: number | undefined;
function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (clockTimer === undefined) {
    clockTimer = window.setInterval(() => {
      clockNow = Date.now();
      for (const each of clockListeners) each();
    }, 30_000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== undefined) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}
export const useNow = () => useSyncExternalStore(subscribeClock, () => clockNow);

type State = { agents?: SwitchAgent[]; switchAgents?: boolean; switchAccounts?: boolean; error?: string; loading: boolean };

let state: State = { loading: false };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useAccounts = () => useSyncExternalStore(subscribe, () => state);

/** What Rust said: the agents and whether agents switch. */
type Seen = Pick<State, "agents" | "switchAgents" | "switchAccounts">;
// Rust's word, each agent's from the newest reply that may land for it; changes on their way are drawn over it.
let base: Seen = {};

/**
 * A change shown at once: drawn over Rust's word while it is on its way (`until` Infinity); once Rust has it, kept on
 * replies asked before then, so none of them takes it back.
 */
type Change = { show: (seen: Seen) => Seen; until: number };
const changes = new Set<Change>();
const draw = (next: Partial<State> = {}) =>
  set({ ...[...changes].filter((change) => change.until === Infinity).reduce((seen, change) => change.show(seen), base), ...next });

// Each agent lands from the newest reply for it: a probe over any older one; a read of the last checks over older reads,
// and not once a probe of that agent landed after it was asked, since it checked later than the read.
let asked = 0;
let landings = 0;
let newest = 0;
let switchAt = 0;
const readAt = new Map<string, number>();
const probedAt = new Map<string, number>();
const probedLanding = new Map<string, number>();
const inFlight = new Set<number>();
let probing = 0;

/** Asks for the accounts; `probe`: which agents Rust checks again ("*" all), none for a read of the last checks. */
function ask(args: string[], probe?: string): Promise<void> {
  const mine = ++asked;
  const since = landings;
  inFlight.add(mine);
  if (probe) probing++;
  set({ loading: probing > 0 });
  const done = () => {
    inFlight.delete(mine);
    if (probe) probing--;
    for (const change of changes) if (change.until !== Infinity && ![...inFlight].some((each) => each <= change.until)) changes.delete(change);
  };
  return run(args).then(
    (reply) => {
      landings++;
      let seen: Seen = { agents: reply.agents, switchAgents: reply.switch_agents, switchAccounts: reply.switch_accounts };
      for (const change of changes) if (mine <= change.until && change.until !== Infinity) seen = change.show(seen);
      const probes = (name: string) => probe === "*" || probe === name;
      const lands = (name: string) =>
        probes(name) ? mine > (probedAt.get(name) ?? 0) : mine > (readAt.get(name) ?? 0) && (probedLanding.get(name) ?? 0) <= since;
      const agents = (seen.agents ?? []).map((agent) => {
        const was = base.agents?.find((each) => each.name === agent.name);
        if (was && !lands(agent.name)) return was;
        readAt.set(agent.name, Math.max(readAt.get(agent.name) ?? 0, mine));
        if (probes(agent.name)) {
          probedAt.set(agent.name, mine);
          probedLanding.set(agent.name, landings);
        }
        return agent;
      });
      const { switchAgents, switchAccounts } = mine > switchAt ? seen : base;
      switchAt = Math.max(switchAt, mine);
      base = { agents, switchAgents, switchAccounts };
      const error = mine > newest ? { error: undefined } : {};
      newest = Math.max(newest, mine);
      done();
      draw({ ...error, loading: probing > 0 });
    },
    (cause) => {
      done();
      const error = mine > newest ? { error: errorText(cause) } : {};
      newest = Math.max(newest, mine);
      draw({ ...error, loading: probing > 0 });
    },
  );
}

/** Each account's last check, at once: Rust probes nothing, and its usage is what was last reported [D30]. */
export const readAccounts = () => ask(["accounts", "--cached"]);

/**
 * Checks each agent's accounts (or only `agent`'s) again in its own home, every agent asked apart
 * so each shows as soon as it's checked. Only runs a cached seed read before any list is loaded.
 */
export function loadAccounts(agent?: string): Promise<void> {
  const each = (names: string[]) => Promise.all(names.map((name) => ask(["accounts", "--agent", name], name))).then(() => {});
  if (agent) return each([agent]);
  if (base.agents) return each(base.agents.map((one) => one.name));
  return readAccounts().then(() => (base.agents ? each(base.agents.map((one) => one.name)) : ask(["accounts"], "*")));
}

/** The last checks again, with any mark of an ended plan or spent credits lifted: no check can tell it runs again, the user can. */
const liftCredits = (agent?: string) => ask(["accounts", "--cached", "--again", ...(agent ? ["--agent", agent] : [])]);

/**
 * Unified provider refresh without double-probing: refreshes the agent card (which also probes and
 * persists the active account's check & usage), then probes only providers that have extra accounts
 * beyond the active one, and reads the updated accounts cache.
 */
export async function refreshProviders(agent?: string): Promise<void> {
  if (agent) {
    const existing = base.agents?.find((each) => each.name === agent);
    const hasExtra = (existing?.accounts?.list.length ?? 0) > 1;
    await checkOne(agent);
    if (hasExtra) await loadAccounts(agent);
    await liftCredits(agent);
    return;
  }
  await checkAll();
  const extra = (base.agents ?? []).filter((each) => (each.accounts?.list.length ?? 0) > 1).map((each) => each.name);
  if (extra.length) await Promise.all(extra.map((name) => ask(["accounts", "--agent", name], name)));
  await liftCredits();
}

/** Shows `show` at once while `work` goes; done, Rust's word is read again; failed, it goes back and the error is thrown. */
async function changing<T>(show: (seen: Seen) => Seen, work: () => Promise<T>): Promise<T> {
  const change: Change = { show, until: Infinity };
  changes.add(change);
  draw();
  try {
    const done = await work();
    change.until = asked;
    base = show(base);
    if (![...inFlight].some((each) => each <= change.until)) changes.delete(change);
    draw();
    void readAccounts();
    return done;
  } catch (cause) {
    changes.delete(change);
    draw();
    throw cause;
  }
}

/**
 * The accounts read again from what Rust keeps each time it says they changed: its daemon checks them in the
 * background (on a schedule, after a turn on one, past a reset), so every view is current at once and none probes
 * on its own [D213].
 */
export function useFreshAccounts(stamp: number | undefined): void {
  useEffect(() => {
    if (stamp !== undefined) void Promise.all([readAccounts(), readAgents()]);
  }, [stamp]);
}

/** A setting of the accounts: shown at once, then the list again; on failure it goes back and throws [D30]. */
const setAccounts = (args: string[], shown: (agents: SwitchAgent[]) => Partial<State>) =>
  changing(
    (seen) => {
      const next = shown(seen.agents ?? []);
      return { ...seen, ...next, agents: seen.agents && (next.agents ?? seen.agents) };
    },
    () => run(args),
  ).then(() => {});

export const setAtLimit = (to: AtLimit) => setAccounts(atLimitArgs(to), () => ({ switchAgents: to === "switch", switchAccounts: to !== "wait" }));

/** One agent's accounts changed at once by `change`. */
const changed = (name: string, change: (accounts: NonNullable<SwitchAgent["accounts"]>) => NonNullable<SwitchAgent["accounts"]>) => (agents: SwitchAgent[]) => ({
  agents: agents.map((agent) => (agent.name !== name || !agent.accounts ? agent : { ...agent, accounts: change(agent.accounts) })),
});

/** New sessions of `agent` start on the account `id` ("" the computer's login); sessions already made stay where they are [D2082]. */
export const startOn = (agent: string, id: string) => setAccounts(["accounts", "use", agent, id], changed(agent, (accounts) => picking(accounts, id, Date.now())));

/** Names an account; emptied, Rust gives it back its own name [D2082]. */
export const renameAccount = (agent: string, id: string, name: string) =>
  setAccounts(
    ["accounts", "rename", agent, id, name],
    changed(agent, (accounts) => ({ ...accounts, list: accounts.list.map((account) => (account.id === id ? { ...account, name: name.trim() } : account)) })),
  );

/** The account's sign-in run id, as Rust names it. */
export const signInRun = (agent: string, id: string) => `setup-${agent}-${id}`;

/** Wide, so a link its CLI prints stays on one line (the setup's own size). */
const SIZE = ["--cols", "500", "--rows", "10"];

/** Adds an account and opens its sign-in, the setup's own; returns the new account's id. */
export async function addAccount(agent: string): Promise<string> {
  const reply = await run(["accounts", "add", agent, ...SIZE]);
  void readAccounts();
  return reply.account as string;
}

export async function linkAccount(agent: string, folder: string): Promise<void> {
  await run(["accounts", "link", agent, folder]);
  await loadAccounts(agent);
}

/** Signs an added account in again, with the setup's own sign-in in its folder [D29]. */
export async function signIn(agent: string, id: string): Promise<void> {
  await run(["setup", agent, "sign-in", "--account", id, ...SIZE]);
  void readAccounts();
}

/** Every agent's list without account `id`. */
const without = (id: string) => (seen: Seen) => ({
  ...seen,
  agents: seen.agents?.map((agent) => (!agent.accounts ? agent : { ...agent, accounts: { ...agent.accounts, list: agent.accounts.list.filter((account) => account.id !== id) } })),
});

/**
 * Ends an account's sign-in; Rust takes the account away if it never signed in or is one already added, and says so.
 * One taken away stays gone over any reply asked before, as Remove's does.
 */
export async function closeSignIn(agent: string, id: string, cancel = false): Promise<void> {
  const reply = await run(["setup", agent, "close", "--account", id, ...(cancel ? ["--cancel"] : [])]);
  if (typeof reply.note === "string") showToast(reply.note);
  await (reply.removed === true ? changing(without(id), async () => {}) : readAccounts());
}

/** The computer's login ("") is named by its agent; a row it's merged into (`own_login`) takes it too. */
const removing = (id: string, agent: string, login?: boolean) => ["accounts", "remove", id, ...(id ? (login ? ["--login"] : []) : ["--agent", agent])];

/** `agent`'s computer login taken out of Brigadier, or back once Rust lists it again. */
const loginGone = (agent: string, gone: boolean) => (seen: Seen) => ({
  ...seen,
  ...(seen.agents && changed(agent, (accounts) => ({ ...accounts, login_removed: gone, list: accounts.list.filter((each) => !gone || each.id !== "") }))(seen.agents)),
});

/** How many chats ran on an account, which go on with this computer's login once it's removed [C40]. */
export const accountChats = (id: string, agent: string, login?: boolean) => run([...removing(id, agent, login), "--check"]).then((reply) => (reply.chats as number) ?? 0);

/** Removes an account, gone at once; Rust refuses while a chat on it is working and says why, and it comes back. */
export const removeAccount = (id: string, agent: string, login = !id) =>
  changing(
    (seen: Seen) => (login ? loginGone(agent, true) : (same: Seen) => same)(id ? without(id)(seen) : seen),
    () => run(removing(id, agent, login)),
  ).then(() => (login ? checkOne(agent) : undefined));

/** Brings back `agent`'s computer login Remove took, checked again. */
export const addLogin = (agent: string) =>
  changing(loginGone(agent, false), () => run(["accounts", "add", agent, "--login"])).then(() => refreshProviders(agent));

/**
 * Switches a session at its limit to `account` ("" is the computer's login); no account: a new conversation with a
 * hand-off; `auto`: wherever the automatic switch's settings allow, its Try again [D51].
 */
export const switchSession = (session: string, account?: string, auto = false) =>
  run(["switch", session, ...(account === undefined ? [] : ["--account", account]), ...(auto ? ["--auto"] : [])]);
/** What a switch to `account` of `agent` would gain and lose of the session's connections, nothing moved [D225]. */
export const lookSwitch = (session: string, account: string, agent: string) =>
  run(["switch", session, "--account", account, "--agent", agent, "--look"]).then((reply) => reply.connections as Connections);
