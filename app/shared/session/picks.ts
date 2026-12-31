// A model's pick as a line under the thread at once, until Rust's row with its op takes its place [D76, D124]: both apps'.
import { useState } from "react";
import { accountId, type SwitchAgent } from "../accounts";
import { store } from "../store";
import type { Item, Session } from "../thread";
import type { Connections } from "../words";
import { choiceOf, loginOf, type ModelChoice, type ModelGroup, type ModelRow, pickLine } from "./model";
import { loginName } from "./start";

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
export function pickedLine({ groups, row, accounts, choice, op, account, held }: { groups: ModelGroup[] | null; row: ModelRow | undefined; accounts: readonly SwitchAgent[] | null | undefined; choice: ModelChoice; op: string; account?: string; held?: { choice: ModelChoice; account?: string } | null }): PickLine | null {
  const own = accounts?.find((each) => each.name === row?.backend && each.accounts);
  const target = accounts?.find((each) => each.name === choice.provider && each.accounts);
  const name = (login: string, provider?: string) => loginName(accounts, groups, row, login, provider);
  const named = groups?.find((group) => group.provider === choice.provider)?.models.find((each) => each.id === choice.model)?.name ?? choice.model;
  const login = held?.account !== undefined && held.choice.provider === row?.backend ? accountId(own, held.account) : loginOf(row, own);
  const back = choice.provider === row?.backend && account !== undefined && accountId(own, account) === accountId(own, row?.account ?? "");
  const line = account !== undefined && !back
    ? { op, from: name(login), to: named, agent: name(account, choice.provider), backend: choice.provider, effort: choice.effort }
    : pickLine(groups, back && row ? { ...row, picked: null } : row, choice, op);
  const sameLogin = account === undefined || accountId(target, account) === accountId(target, held?.account ?? row?.picked?.account ?? row?.account ?? "");
  const real = held?.choice ?? choiceOf(row);
  return line && !(sameLogin && real?.provider === choice.provider && real.model === choice.model) ? line : null;
}
