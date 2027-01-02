// A model's pick as a line under the thread at once, until Rust's row with its op takes its place [D76, D124]: both apps'.
import { useRef, useState } from "react";
import { accountId, nowOn, type SwitchAgent } from "../accounts";
import { store } from "../store";
import type { Item, Session } from "../thread";
import type { Connections } from "../words";
import { choiceOf, loginOf, type ModelChoice, type ModelGroup, type ModelRow, modelScope, type modelState, pickLine, setArgs } from "./model";
import type { Runner } from "./run";
import { loginName, trackSet } from "./start";

export type PickLine = NonNullable<ReturnType<typeof pickLine>>;

/**
 * Session `id`'s model or level pick, shown from the tap: settled once Rust's row has its op (`taken`), or with the
 * session left. `took`, Rust's yes: it goes 3s later all the same, as another device's pick may have passed it before a
 * row landed. `undo`, its refusal: a newer pick stands.
 */
export function usePending<P extends { id: string; op: string }>(id: string, taken: string | null | undefined) {
  const [pending, setPending] = useState<P | null>(null);
  if (pending && (pending.id !== id || taken === pending.op)) setPending(null);
  const undo = (op: string) => setPending((now) => (now?.op === op ? null : now));
  return { pending, setPending, undo, took: (op: string) => void setTimeout(() => undo(op), 3000) };
}

/**
 * Whether a pick asks "Switch to X?" first: an agent that's neither the chat's (`own`) nor the one picked already
 * (`picked`), or a login whose servers and connectors differ from the chat's [D225].
 */
export const asksSwitch = (provider: string, own: string | undefined, picked: string | undefined, connections?: Connections): boolean =>
  (provider !== own && provider !== picked) || Boolean(connections?.gained.length || connections?.lost.length);

/** A pick on its way to Rust. */
type Held = { choice: ModelChoice; account?: string } | null | undefined;

/**
 * The login `provider`'s picker shows: the pick on its way's, the chat's own, the one picked, the one `browsed`, else
 * the one new work starts on [D127, D226].
 */
export function loginShown(accounts: readonly SwitchAgent[] | null | undefined, provider: string, row: ModelRow | undefined, held: Held, browsed?: string): string | undefined {
  const agent = accounts?.find((each) => each.name === provider && each.accounts);
  if (held?.account !== undefined && held.choice.provider === provider) return accountId(agent, held.account);
  if (provider === row?.backend) return loginOf(row, agent);
  const login = (row?.picked?.backend === provider ? row.picked.account : null) ?? browsed ?? nowOn(agent);
  return login === undefined ? undefined : accountId(agent, login);
}

/** What the chat runs on `provider`: its `real` choice, a pick's included, else its own model; none on an agent it isn't on. */
export const choiceOn = (provider: string, real: ModelChoice | null | undefined, row: ModelRow | undefined): ModelChoice | null =>
  real?.provider === provider ? real
    : provider === row?.backend && row.model ? { provider, model: row.model, effort: row.effort ?? null, fast: row.fast === true } : null;

/** One app's picks by session; `open`, its open thread, whose rows settle them: read when used, as its module may load after. */
export function pickState(open: (id: string) => { subscribe: (listener: () => void) => () => void; get: () => Session | null | undefined }) {
  const picks = store<ReadonlyMap<string, PickLine>>(new Map());
  const pick = (id: string, line: PickLine | null) => {
    const next = new Map(picks.get());
    if (line) next.set(id, line);
    else next.delete(id);
    picks.set(next);
  };
  /**
   * A pick Rust took: its line goes for good once Rust's row with its op is in the thread, so a row paged out later
   * never brings it back at the bottom [D92].
   */
  function settle(id: string, op: string) {
    const has = () => open(id).get()?.items.some((item) => "op" in item && item.op === op) === true;
    const done = () => {
      stop();
      clearTimeout(timer);
      if (picks.get().get(id)?.op === op) pick(id, null);
    };
    const stop = open(id).subscribe(() => has() && done());
    // shortcut: a pick Rust draws no row for (no model known before it) goes after 3s; drop once `set` says whether it drew one.
    const timer = setTimeout(done, 3000);
    if (has()) done();
  }
  return { picks, pick, settle };
}

/** A pick's own row in the thread, still waiting: the next pick's takes its place. */
const waiting = (item: Item) => !item.hidden && ((item.kind === "line" && item.reason === "model" && item.live === true) || (item.kind === "switch" && item.state === "next"));

/** The last switch taken back: Rust alone knows whether anything ran since, and hides both when nothing did. */
const takenBack = (line: PickLine, items: readonly Item[]) => {
  const last = items.findLast((item) => !item.hidden && item.kind === "line" && item.reason === "model");
  return !line.agent && last?.kind === "line" && last.reason === "model" && last.from === line.to;
};

/** Session `id`'s pick as the row Rust will draw for it, while `session` is its open thread without that row, or one it replaces, yet. */
export function pickRow(line: PickLine | undefined, id: string, session: Session | null | undefined): Item | null {
  if (!line || session?.id !== id || session.items.some((item) => waiting(item) || ("op" in item && item.op === line.op)) || takenBack(line, session.items)) return null;
  const base = { id: line.op, turnId: "" };
  if (line.agent) return { ...base, kind: "switch", state: "next", reason: "picked", from: line.from, to: line.agent, model: line.to, handoff: true, automatic: false, text: "", agent: line.agent, toBackend: line.backend, effort: line.effort };
  return { ...base, kind: "line", reason: "model", why: "changed", from: line.from, to: line.to, live: true };
}

/**
 * The line a pick leaves [D76]: another login, a switch to it; its own login picked back cancels the login picked, as a
 * model pick back to its agent does; none for the same model on the same login, only its effort or Fast changed.
 * `held`: a pick still on its way.
 */
export function pickedLine({ groups, row, accounts, choice, op, account, held }: { groups: ModelGroup[] | null; row: ModelRow | undefined; accounts: readonly SwitchAgent[] | null | undefined; choice: ModelChoice; op: string; account?: string; held?: Held }): PickLine | null {
  const own = accounts?.find((each) => each.name === row?.backend && each.accounts);
  const target = accounts?.find((each) => each.name === choice.provider && each.accounts);
  const name = (login: string, provider?: string) => loginName(accounts, groups, row, login, provider);
  const named = groups?.find((group) => group.provider === choice.provider)?.models.find((each) => each.id === choice.model)?.name ?? choice.model;
  const login = loginShown(accounts, row?.backend ?? "", row, held) ?? "";
  const back = choice.provider === row?.backend && account !== undefined && accountId(own, account) === accountId(own, row?.account ?? "");
  const line = account !== undefined && !back
    ? { op, from: name(login), to: named, agent: name(account, choice.provider), backend: choice.provider, effort: choice.effort }
    : pickLine(groups, back && row ? { ...row, picked: null } : row, choice, op);
  const sameLogin = account === undefined || accountId(target, account) === accountId(target, held?.account ?? row?.picked?.account ?? row?.account ?? "");
  const real = held?.choice ?? choiceOf(row);
  return line && !(sameLogin && real?.provider === choice.provider && real.model === choice.model) ? line : null;
}

/** A model picked, or a login: `op`, its id until Rust's row has it. */
export type Picked = { op: string; choice: ModelChoice; account?: string };

/**
 * What both apps' model pills hold: the chat's own list, the pick on its way and the logins browsed. `last` is the list
 * that names the model while the chat's own loads, `accounts` the computer's agents, and `say` shows what went wrong.
 * Each app's runner rejects a refusal.
 */
export function useModelPicks({ id, row, lists, last, accounts, on, say }: { id: string; row: ModelRow | undefined; lists: ReturnType<typeof modelState>; last?: () => ModelGroup[] | null; accounts: readonly SwitchAgent[] | null | undefined; on: ReturnType<typeof pickState>; say: (cause: unknown) => void }) {
  const scope = modelScope(id, row);
  const [listed, setListed] = useState<{ scope: string; groups: ModelGroup[] } | null>(null);
  const ownGroups = listed?.scope === scope ? listed.groups : null;
  // The composer's image and Auto checks read this chat's own list.
  if (ownGroups) lists.keep(ownGroups, scope);
  const groups = ownGroups ?? lists.last() ?? last?.() ?? null;
  const { pending, setPending, undo, took } = usePending<Picked & { id: string }>(id, row?.setup_op);
  // Explicit account selected while browsing another provider before picking one of its models.
  const [otherAccounts, setOtherAccounts] = useState<Record<string, string>>({});
  // The newest pick; an older one's late reply is dropped.
  const looked = useRef(0);
  const shown = choiceOf(row);
  // No model Rust can name (one started on its CLI's default, which the CLI doesn't report): the pill stays, its agent's,
  // to choose one, never a guessed model [plan D74].
  const real = pending?.choice ?? shown;
  const value = real ?? (row?.backend ? { provider: row.backend, model: "", effort: null } : null);
  const own = accounts?.find((each) => each.name === row?.backend && each.accounts);

  /** Sends a pick, drawn at once: its line under the thread and its pill, put back when Rust refuses [D30, D40, D76]. */
  const send = (to: Picked, run: Runner) => {
    const mine = looked.current;
    setPending({ ...to, id });
    const line = pickedLine({ groups, row, accounts, choice: to.choice, op: to.op, account: to.account, held: pending });
    if (line) on.pick(id, line);
    void trackSet(id, () => run(setArgs(id, to.choice, to.op, to.account))).then((reply) => {
      on.settle(id, to.op);
      // Saved, but the running reply couldn't take it.
      if (reply.missed && mine === looked.current) say(String(reply.missed));
      took(to.op);
    }, (cause) => {
      undo(to.op);
      if (on.picks.get().get(id)?.op === to.op) on.pick(id, null);
      say(cause);
    });
  };
  /**
   * Another login picked: Rust looks first, and one whose servers and connectors differ is asked about, naming them
   * [D225]. The chat's own picked back only cancels the login picked, so it goes as it is.
   */
  const look = (to: Picked & { account: string }, run: Runner, then: { ask: (to: Picked & { account: string; connections: Connections }) => void; go: (to: Picked) => void; failed: (cause: unknown) => void }) => {
    const mine = ++looked.current;
    const { provider } = to.choice;
    if (provider === row?.backend && accountId(own, to.account) === accountId(own, row?.account ?? "")) return then.go(to);
    void run(setArgs(id, to.choice, to.op, to.account, true)).then((reply) => {
      if (mine !== looked.current) return;
      // What the pick runs there: that login's model, effort and Fast where this one's aren't [D226].
      const found = { ...to, choice: (reply.choice as ModelChoice | undefined) ?? to.choice };
      const connections = reply.connections as Connections;
      if (asksSwitch(provider, row?.backend, real?.provider, connections)) then.ask({ ...found, connections });
      else then.go(found);
    }, (cause) => mine === looked.current && then.failed(cause));
  };
  return {
    scope, setListed, ownGroups, groups, pending, otherAccounts, shown, real, value, own, send, look,
    browse: (provider: string, account: string) => setOtherAccounts((was) => ({ ...was, [provider]: account })),
    /** A newer pick: any look still on its way is dropped. */
    newer: () => void looked.current++,
    loginOn: (provider: string) => loginShown(accounts, provider, row, pending, otherAccounts[provider]),
    nameOf: (account: string, provider?: string) => loginName(accounts, groups, row, account, provider),
  };
}
