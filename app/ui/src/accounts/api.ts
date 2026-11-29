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

/** What Rust said: the agents and whether agents switch. */
type Seen = Pick<State, "agents" | "switchAgents">;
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
      let seen: Seen = { agents: reply.agents, switchAgents: reply.switch_agents };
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
      const switchAgents = mine > switchAt ? seen.switchAgents : base.switchAgents;
      switchAt = Math.max(switchAt, mine);
      base = { agents, switchAgents };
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
 * The last checks at once, then each agent's accounts (or only `agent`'s) checked again in its own home, every agent
 * asked apart so each shows as soon as it's checked. The last list stays while it loads.
 */
export function loadAccounts(agent?: string): Promise<void> {
  const read = readAccounts();
  const each = (names: string[]) => Promise.all(names.map((name) => ask(["accounts", "--agent", name], name))).then(() => {});
  if (agent) return each([agent]);
  // Before any list, the agents come from the last checks, read at once.
  return base.agents ? each(base.agents.map((one) => one.name)) : read.then(() => (base.agents ? each(base.agents.map((one) => one.name)) : ask(["accounts"], "*")));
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
const setAccounts = (args: string[], shown: (agents: SwitchAgent[]) => Partial<State>) =>
  changing(
    (seen) => {
      const next = shown(seen.agents ?? []);
      return { ...seen, ...next, agents: seen.agents && (next.agents ?? seen.agents) };
    },
    () => run(args),
  ).then(() => {});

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

/** Whether an account's agent, checked again first, says it isn't signed in; an error or no word is no such word. */
export async function signedOut(agent: string, id: string): Promise<boolean> {
  await loadAccounts(agent);
  return state.agents?.find((each) => each.name === agent)?.accounts?.list.find((account) => account.id === id)?.check.signed_in === false;
}

/** How many chats ran on an account, which go on with this computer's login once it's removed [C40]. */
export const accountChats = (id: string) => run(["accounts", "remove", id, "--check"]).then((reply) => (reply.chats as number) ?? 0);

/** Removes an account, gone at once; Rust refuses while a chat on it is working and says why, and it comes back. */
export const removeAccount = (id: string) =>
  changing(
    (seen) => ({
      ...seen,
      agents: seen.agents?.map((agent) => (!agent.accounts ? agent : { ...agent, accounts: { ...agent.accounts, list: agent.accounts.list.filter((account) => account.id !== id) } })),
    }),
    () => run(["accounts", "remove", id]),
  ).then(() => {});

/**
 * Switches a session at its limit to `account` ("" is the computer's login); no account: a new conversation with a
 * hand-off; `auto`: wherever the automatic switch's settings allow, its Try again [D51].
 */
export const switchSession = (session: string, account?: string, auto = false) =>
  run(["switch", session, ...(account === undefined ? [] : ["--account", account]), ...(auto ? ["--auto"] : [])]);
