import { useEffect, useRef, useSyncExternalStore } from "react";

import type { Row } from "../daemon";
import type { Account, SwitchAgent } from "../../../shared/accounts";
import { errorText, run } from "../onboarding/api";

export type { Account, Limit, SwitchAgent } from "../../../shared/accounts";

type State = { agents?: SwitchAgent[]; switchAgents?: boolean; error?: string; loading: boolean };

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

// The newest reply wins: a read of the last checks lands over what was asked before it; a probe over any read asked
// before it ends, since it checked later than they read. A change shown at once counts as asked when shown.
let asked = 0;
let landed = 0;
let probed = 0;
let probing = 0;

function ask(args: string[], probe: boolean): Promise<void> {
  const mine = ++asked;
  if (probe) probing++;
  set({ loading: probing > 0 });
  const land = (next: Partial<State>) => {
    if (probe) probing--;
    const shows = mine > (probe ? probed : landed);
    if (shows) {
      landed = Math.max(landed, mine);
      if (probe) probed = mine;
    }
    set({ ...(shows ? next : {}), loading: probing > 0 });
  };
  return run(args).then(
    (reply) => land({ agents: reply.agents, switchAgents: reply.switch_agents, error: undefined }),
    (cause) => land({ error: errorText(cause) }),
  );
}

/** Each account's last check, at once: Rust probes nothing, and its usage is what was last reported [D30]. */
export const readAccounts = () => ask(["accounts", "--cached"], false);

/**
 * The last checks at once, then every agent's accounts (or only `agent`'s) checked again, each in its own home.
 * The last list stays while it loads.
 */
export function loadAccounts(agent?: string): Promise<void> {
  void readAccounts();
  return ask(["accounts", ...(agent ? ["--agent", agent] : [])], true);
}

/** A change shown at once: no reply asked before it lands over it. */
function show(next: Partial<State>) {
  landed = probed = ++asked;
  set(next);
}

// One automatic probe at a time, and one more after it when a turn ended meanwhile: a probe checks every account. What
// the run reported shows at once all the same.
let reading = false;
let again = false;
function refresh(): void {
  if (reading) {
    again = true;
    void readAccounts();
    return;
  }
  reading = true;
  void loadAccounts().finally(() => {
    reading = false;
    if (!again) return;
    again = false;
    refresh();
  });
}

/**
 * Usage read again when a turn ends (its run reported what it used) and once a shown limit resets (Rust then calls it
 * unknown), so the rail's dot isn't an old read hours later [D28, D41].
 */
export function useFreshAccounts(rows: Row[] | undefined): void {
  // Each row's last turn end: a newer one anywhere means a run reported, whatever else still runs.
  const ended = rows ? rows.reduce((latest, row) => Math.max(latest, row.finished), 0) : null;
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (ended === null) return;
    if (before.current !== null && ended > before.current) refresh();
    before.current = ended;
  }, [ended]);
  // The soonest reset not yet read again; kept until its read runs, so a render in between doesn't drop it.
  const read = useRef(0);
  const resets = (useAccounts().agents ?? []).flatMap((agent) => agent.accounts?.list ?? []).flatMap((account) => account.check.usage ?? []);
  const next = Math.min(...resets.map((limit) => limit.resets ?? Infinity).filter((at) => at > read.current));
  useEffect(() => {
    // shortcut: setTimeout holds at most 2^31 ms (24 days), so a reset further off waits for a later load to arm it.
    if (!Number.isFinite(next) || next - Date.now() > 2 ** 31 - 2000) return;
    const timer = setTimeout(() => {
      read.current = next;
      refresh();
    }, Math.max(0, next - Date.now() + 1000));
    return () => clearTimeout(timer);
  }, [next]);
}

/** A setting of the accounts: shown at once, then the list again; on failure it goes back and throws [D30]. */
async function setAccounts(args: string[], shown: (agents: SwitchAgent[]) => Partial<State>): Promise<void> {
  const before = state;
  if (state.agents) show(shown(state.agents));
  try {
    await run(args);
  } catch (cause) {
    show({ agents: before.agents, switchAgents: before.switchAgents });
    throw cause;
  }
  void readAccounts();
}

/** Turns an agent's account switching on or off, shown at once. */
export const setAuto = (name: string, on: boolean) =>
  setAccounts(["switching", "--agent", name, "--auto", on ? "on" : "off"], (agents) => ({
    agents: agents.map((agent) => (agent.name !== name ? agent : { ...agent, accounts: agent.accounts && { ...agent.accounts, auto: on } })),
  }));

export const setAgents = (on: boolean) => setAccounts(["switching", "--agents", on ? "on" : "off"], () => ({ switchAgents: on }));

/** One agent's accounts changed at once by `change`. */
const changed = (name: string, change: (accounts: NonNullable<SwitchAgent["accounts"]>) => NonNullable<SwitchAgent["accounts"]>) => (agents: SwitchAgent[]) => ({
  agents: agents.map((agent) => (agent.name !== name || !agent.accounts ? agent : { ...agent, accounts: change(agent.accounts) })),
});

/** New sessions of `agent` start on the account `id` ("" the computer's login); sessions already made stay where they are [D2082]. */
export const startOn = (agent: string, id: string) => setAccounts(["accounts", "use", agent, id], changed(agent, (accounts) => ({ ...accounts, use: id })));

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

/** Signs an added account in again, with the setup's own sign-in in its folder [D29]. */
export async function signIn(agent: string, id: string): Promise<void> {
  await run(["setup", agent, "sign-in", "--account", id, ...SIZE]);
  void readAccounts();
}

export const closeSignIn = (agent: string, id: string) => run(["setup", agent, "close", "--account", id]).then(() => readAccounts());

/** Whether an account is signed in, its agent's accounts checked again first. */
export async function signedIn(agent: string, id: string): Promise<boolean> {
  await loadAccounts(agent);
  return state.agents?.find((each) => each.name === agent)?.accounts?.list.find((account) => account.id === id)?.check.signed_in === true;
}

/** How many chats ran on an account, which go on with this computer's login once it's removed [C40]. */
export const accountChats = (id: string) => run(["accounts", "remove", id, "--check"]).then((reply) => (reply.chats as number) ?? 0);

/** Removes an account, gone at once; Rust refuses while a chat on it is working and says why, and it comes back. */
export async function removeAccount(id: string): Promise<void> {
  const before = state.agents;
  if (before) {
    show({
      agents: before.map((agent) => (!agent.accounts ? agent : { ...agent, accounts: { ...agent.accounts, list: agent.accounts.list.filter((account) => account.id !== id) } })),
    });
  }
  try {
    await run(["accounts", "remove", id]);
  } catch (cause) {
    show({ agents: before });
    throw cause;
  }
  void readAccounts();
}

/**
 * Switches a session at its limit to `account` ("" is the computer's login); no account: a new conversation with a
 * hand-off; `auto`: wherever the automatic switch's settings allow, its Try again [D51].
 */
export const switchSession = (session: string, account?: string, auto = false) =>
  run(["switch", session, ...(account === undefined ? [] : ["--account", account]), ...(auto ? ["--auto"] : [])]);
