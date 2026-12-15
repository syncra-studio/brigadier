import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { effortLabel, type ModelChoice, type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { asGroups, choiceOf, loadModels, loginOf, type ModelRow, modelScope, modelState, pickLine, setArgs } from "../../../shared/session/model";
import { afterTurn, MODEL_WORDS } from "../../../shared/session/composer";
import { accountChoices, accountId, maskEmails, nowOn } from "../../../shared/accounts";
import type { Connections } from "../../../shared/words";
import { useAccounts } from "../accounts/api";
import type { PickerUsage } from "../accounts/usage-menu";
import { ModelPill } from "../components/composer/model-pill";
import { SwitchAgentDialog } from "../components/composer/switch-agent";
import { SwitchDivider } from "../components/thread/cards";
import { ChangeLine } from "../components/thread/line";
import { threadSource } from "../daemon";
import { useStart } from "../home/start";
import { errorText, run, store } from "../onboarding/api";
import { readRouting } from "../settings/routing";
import { SetUpAgentDialog } from "./set-up";
import { useRefusal } from "./notices";
import { newId } from "./store";

const modelLists = modelState();
export const { takesImages, levelsOf, of: listOf } = modelLists;
export { asGroups } from "../../../shared/session/model";

// The sidebar card's names before any view has read a list: one cached read of Rust's, shared by every card.
let reading: Promise<ModelGroup[] | null> | null = null;

export function useModelGroups(): ModelGroup[] | null {
  const [groups, setGroups] = useState(modelLists.last);
  useEffect(() => {
    if (groups) return;
    let live = true;
    reading ??= run(["models", "--older"]).then((reply) => {
      const list = asGroups(reply.groups);
      modelLists.keep(list);
      return list;
    }, () => (reading = null));
    void reading.then((list) => live && list && setGroups(list));
    return () => void (live = false);
  }, [groups]);
  return groups;
}

/** An agent adapter's SVG mark by provider name (e.g. "claude"), read once and shared. */
export function useProviderMark(provider?: string): string | null {
  const groups = useModelGroups();
  if (!provider) return null;
  return groups?.find((each) => each.provider === provider)?.mark ?? null;
}

/** A session's model on its sidebar card: its agent's mark, the model's name and its effort, as the picker names them. */
export function ModelLine({ row, className }: { row: object; className?: string }) {
  const groups = useModelGroups();
  // A sidebar row is Rust's whole row, its model fields included, though its type names only what the sidebar reads.
  const choice = choiceOf(row as ModelRow);
  if (!choice) return null;
  const group = groups?.find((each) => each.provider === choice.provider);
  const name = group?.models.find((each) => each.id === choice.model)?.name ?? choice.model;
  return (
    <div className={className}>
      <ProviderMark mark={group?.mark ?? null} className="size-icon-md shrink-0" />
      <span className="min-w-0 wrap-anywhere">{[name, choice.effort && effortLabel(choice.effort), choice.fast && MODEL_WORDS.fast].filter(Boolean).join(" · ")}</span>
    </div>
  );
}

/** A model's pick, by session, until Rust's line for it is in [D76]: `agent` names another agent picked. */
type Pick = { op: string; from: string | null; to: string; agent?: string; backend?: string; effort?: string | null };
const picks = store<ReadonlyMap<string, Pick>>(new Map());
const pick = (id: string, line: Pick | null) => {
  const next = new Map(picks.get());
  if (line) next.set(id, line);
  else next.delete(id);
  picks.set(next);
};

const settling = new Map<string, Promise<void>>();
export const modelSetSettled = (id: string) => settling.get(id) ?? Promise.resolve();
function trackSet(id: string, task: Promise<unknown>) {
  const prev = settling.get(id) ?? Promise.resolve();
  const next = prev.then(() => task).then(() => {}, () => {});
  settling.set(id, next);
  void next.finally(() => { if (settling.get(id) === next) settling.delete(id); });
}

export const useModelPick = (id: string) => picks.use().has(id);

/**
 * A pick Rust took: its pending line goes for good once Rust's row with its op is in the thread, so a row paged out later
 * never brings it back at the bottom [D92].
 */
function settle(id: string, op: string) {
  const has = () => threadSource.get()?.items.some((item) => "op" in item && item.op === op) === true;
  const done = () => {
    stop();
    clearTimeout(timer);
    if (picks.get().get(id)?.op === op) pick(id, null);
  };
  const stop = threadSource.subscribe(() => has() && done());
  // shortcut: a pick Rust draws no row for (no model known before it) goes after 3s; drop once `set` says whether it drew one.
  const timer = setTimeout(done, 3000);
  if (has()) done();
}

/** The divider a model pick leaves, drawn at once where the user is until Rust's row with its op takes its place [D76, D124]. */
export function PendingModelLine({ id }: { id: string }) {
  const line = picks.use().get(id);
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  if (!line || session?.id !== id || session.items.some((item) => "op" in item && item.op === line.op)) return null;
  return (
    <div className="pt-2">
      {line.agent ? (
        <SwitchDivider
          change={{ id: line.op, turnId: "", kind: "switch", state: "next", reason: "picked", from: line.from, to: line.agent, model: line.to, handoff: true, automatic: false, text: "", agent: line.agent, toBackend: line.backend, effort: line.effort }}
          logo={modelLists.last()?.find((group) => group.provider === line.backend)?.mark}
        />
      ) : (
        <ChangeLine item={{ id: line.op, turnId: "", kind: "line", reason: "model", why: "changed", from: line.from, to: line.to, live: session.turns.some((turn) => turn.status === "running") }} />
      )}
    </div>
  );
}

/** Opens a session's model picker: a notice's "Choose another model" (D487). */
export const askModel = new EventTarget();

/** The session's model, by name, and what its CLI says of its retiring, for the rail (D487); none when it says nothing. */
export type Retiring = { name: string; at: number | null; to: string | null };
const retiring = new Map<string, Retiring>();
const told = new EventTarget();
export const useRetiring = (id: string): Retiring | undefined =>
  useSyncExternalStore(
    (listener) => {
      told.addEventListener("change", listener);
      return () => told.removeEventListener("change", listener);
    },
    () => retiring.get(id),
  );

/**
 * The session's model pill [D129, D190]: the list from each agent's last check at once,
 * then fresh [D128]. A pick shows at once as pending and goes to Rust with its op id; the row's `setup_op` reaching that
 * id settles it, and a refusal puts the last value back with Rust's words [D30, D40]. Another agent's model asks
 * "Switch to {name}?" first, and the next message goes to it [D90]. Offline it can't be opened.
 */
/** `locked`: shown, never changed, as a worker's in its own tab [D293]. */
export function useSessionModel(id: string, row: ModelRow | undefined, offline: boolean, locked = false): ReactNode {
  const [chooseAsked, setChooseAsked] = useState(0);
  useEffect(() => {
    const ask = () => setChooseAsked((n) => n + 1);
    askModel.addEventListener("ask", ask);
    return () => askModel.removeEventListener("ask", ask);
  }, []);
  const starting = useStart(id)?.asking === true;
  const scope = modelScope(id, row);
  const [listed, setListed] = useState<{ scope: string; groups: ModelGroup[] } | null>(null);
  const ownGroups = listed?.scope === scope ? listed.groups : null;
  // The composer's image and Auto checks read this chat's own list.
  if (ownGroups) modelLists.keep(ownGroups, scope);
  // The last list names the model while this chat's catalogue loads.
  const groups = ownGroups ?? modelLists.last();
  const [listError, setListError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ op: string; choice: ModelChoice; account?: string } | null>(null);
  // Another login whose connections differ, asked about first [D225].
  const [asking, setAsking] = useState<{ account: string; connections: Connections; choice: ModelChoice } | null>(null);
  // A login's look on its way: said, so a slow one isn't a lost click.
  const [checking, setChecking] = useState(false);
  // The newest login pick's look; an older one's late reply is dropped.
  const looked = useRef(0);
  const allAccounts = useAccounts().agents;
  const own = allAccounts?.find((each) => each.name === row?.backend && each.accounts);
  const logins = own ? accountChoices(own) : [];
  // Explicit account selected while browsing another provider before clicking one of its models.
  const [otherAccounts, setOtherAccounts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [setUp, setSetUp] = useState<string | null>(null);
  const asked = useRef(0);

  const load = () => {
    const mine = ++asked.current;
    let refreshed = false;
    loadModels(run, id, {
      list(list, fresh) {
        if (mine !== asked.current || refreshed && !fresh) return;
        refreshed ||= fresh;
        setListed({ scope, groups: list });
        if (fresh) setListError(null);
      },
      // A new model list changes the table's lines, and the read keeps each model's name for one renamed later.
      refreshed: () => void readRouting().catch(() => {}),
      failed: (cause) => mine === asked.current && setListError(errorText(cause)),
    });
  };
  useEffect(() => {
    // Home opens this view before Rust has made the session and its worktree: until then the last list names its model.
    if (!offline && !starting) load();
    return () => { asked.current++; };
  }, [scope, offline, starting]);
  // An agent or its models changed in the Settings window: listed again at once.
  useEffect(() => {
    if (offline || starting) return;
    const changed = (event: StorageEvent) => event.key === "agentChanged" && load();
    addEventListener("storage", changed);
    return () => removeEventListener("storage", changed);
  }, [scope, offline, starting]);
  // Signed in or installed some other way meanwhile (a terminal): it shows when the window comes back, the list kept meanwhile.
  const missing = ownGroups?.some((group) => group.unavailable);
  useEffect(() => {
    if (!missing || offline || starting) return;
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [missing, scope, offline, starting]);

  // Settled once Rust's row has taken it.
  if (pending && row?.setup_op === pending.op) setPending(null);

  const picked = row?.picked;
  const shown = choiceOf(row);
  // No model Rust can name (one started on its CLI's default, which the CLI doesn't report): the pill stays, its agent's,
  // to choose one, never a guessed model [plan D74].
  const real = pending?.choice ?? shown;
  const value = real ?? (row?.backend ? { provider: row.backend, model: "", effort: null } : null);

  // What the list says of the model it runs, for the rail; another of its models names the suggested one.
  const models = groups?.find((group) => group.provider === shown?.provider)?.models;
  const current = models?.find((model) => model.id === shown?.model);
  const named = current?.retiring ? { name: current.name, at: current.retiring.at, to: models?.find((model) => model.id === current.retiring?.to)?.name ?? current.retiring.to } : undefined;
  useEffect(() => {
    const was = retiring.get(id);
    if (was?.name === named?.name && was?.at === named?.at && was?.to === named?.to) return;
    if (named) retiring.set(id, named);
    else retiring.delete(id);
    told.dispatchEvent(new Event("change"));
  });

  const login = pending?.account !== undefined && pending.choice.provider === row?.backend ? accountId(own, pending.account) : loginOf(row, own);
  const currentLogin = accountId(own, row?.account ?? "");
  const loginName = (account: string, provider = row?.backend ?? "") => {
    const target = allAccounts?.find((each) => each.name === provider && each.accounts);
    const choices = target ? accountChoices(target) : [];
    const who = choices.find((each) => each.value === accountId(target, account))?.label ?? (provider === row?.backend ? maskEmails(row?.account_label ?? "") : "");
    const label = groups?.find((group) => group.provider === provider)?.label ?? provider;
    return who ? `${who} (${label})` : label;
  };
  /** A model, or `account`, another login of the chat's agent or another provider; Rust keeps a login picked for its models [D226]. */
  const change = (choice: ModelChoice, account?: string) => {
    // Any newer pick outdates a look still on its way.
    looked.current++;
    setChecking(false);
    const chosenAccount = account ?? (choice.provider !== row?.backend ? otherAccounts[choice.provider] : undefined);
    const op = newId();
    setPending({ op, choice, account: chosenAccount });
    setError(null);
    const named = groups?.find((group) => group.provider === choice.provider)?.models.find((each) => each.id === choice.model)?.name ?? choice.model;
    // Its own login picked back only cancels the login picked, as a model pick back to its agent does.
    const back = choice.provider === row?.backend && chosenAccount !== undefined && accountId(own, chosenAccount) === currentLogin;
    const line = chosenAccount !== undefined && !back
      ? { op, from: loginName(login), to: named, agent: loginName(chosenAccount, choice.provider), backend: choice.provider, effort: choice.effort }
      : pickLine(groups, back && row ? { ...row, picked: null } : row, choice, op);
    // The same model on the same login, only its effort or Fast changed: no line, and one still on its way stays.
    const target = allAccounts?.find((each) => each.name === choice.provider && each.accounts);
    const sameLogin = chosenAccount === undefined || accountId(target, chosenAccount) === accountId(target, pending?.account ?? picked?.account ?? row?.account ?? "");
    const sameModel = sameLogin && real?.provider === choice.provider && real.model === choice.model;
    if (line && !sameModel) pick(id, line);
    trackSet(id, run(setArgs(id, choice, op, chosenAccount)).then(() => settle(id, op), (cause) => {
      // Only this pick's refusal undoes it; a newer pick stands.
      setPending((now) => (now?.op === op ? null : now));
      if (picks.get().get(id)?.op === op) pick(id, null);
      setError(errorText(cause));
    }));
  };

  const disabled = offline || starting || ownGroups === null || locked;
  /** Another login picked: one whose servers and connectors differ asks first, naming them [D225]. */
  const pickLogin = (provider: string, account: string) => {
    const baseChoice = real?.provider === provider
      ? real
      : provider === row?.backend && row?.model
        ? { provider: row.backend, model: row.model, effort: row.effort ?? null, fast: row.fast === true }
        : null;
    if (!baseChoice) return;
    const mine = ++looked.current;
    if (provider === row?.backend && account === currentLogin) return change(baseChoice, account);
    setChecking(true);
    run(setArgs(id, baseChoice, newId(), account, true)).then((reply) => {
      if (mine !== looked.current) return;
      setChecking(false);
      // What the pick runs there: that login's model, effort and Fast where this one's aren't [D226].
      const choice = (reply.choice as ModelChoice | undefined) ?? baseChoice;
      const connections = reply.connections as Connections;
      if (connections.gained.length || connections.lost.length) setAsking({ account, connections, choice });
      else change(choice, account);
    }, (cause) => mine === looked.current && (setChecking(false), setError(errorText(cause))));
  };
  // The chat's own agent's logins, or another provider's logins when switching to it [D127, D133].
  const switchable = real !== null && logins.length > 1 && !locked;
  const usageFor = (provider: string): PickerUsage => {
    if (provider === row?.backend) {
      return { account: login, accounts: switchable ? { value: login, onPick: (account) => account !== undefined && pickLogin(provider, account), disabled } : undefined };
    }
    const other = allAccounts?.find((each) => each.name === provider && each.accounts);
    const otherLogins = other ? accountChoices(other) : [];
    const active = pending?.choice.provider === provider && pending.account !== undefined
      ? accountId(other, pending.account)
      : picked?.backend === provider && picked.account != null
        ? accountId(other, picked.account)
        : otherAccounts[provider] ?? nowOn(other);
    if (otherLogins.length < 2 || locked) return { account: active };
    return {
      account: active,
      accounts: {
        value: active,
        disabled,
        onPick: (account) => {
          if (account === undefined) return;
          setOtherAccounts((was) => ({ ...was, [provider]: account }));
          if (real?.provider === provider) pickLogin(provider, account);
        },
      },
    };
  };

  useRefusal(id, "model", error ?? listError, () => (setError(null), setListError(null)));
  if (!value) return null;
  const pickedLabel = picked
    ? (picked.to_label ? maskEmails(picked.to_label) : picked.account != null ? loginName(picked.account, picked.backend) : (groups?.find((group) => group.provider === picked.backend)?.label ?? picked.backend))
    : null;
  return (
    <div className="flex min-w-0 items-center justify-end gap-1">
      {checking ? <span className="truncate text-sm text-muted-foreground">{MODEL_WORDS.checking}</span> : null}
      {pickedLabel && row?.running ? <span className="truncate text-sm text-muted-foreground">{afterTurn(pickedLabel)}</span> : null}
      <ModelPill groups={groups ?? []} value={value} onChange={(choice) => change(choice)} onSetUp={setSetUp} disabled={disabled} asked={chooseAsked} usageFor={usageFor} login={row?.backend && row.account_label ? { provider: row.backend, name: logins.find((each) => each.value === login)?.label ?? maskEmails(row.account_label) } : undefined} />
      <SwitchAgentDialog
        to={asking && loginName(asking.account, asking.choice.provider)}
        connections={asking?.connections}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) change(asking.choice, asking.account);
          setAsking(null);
        }}
      />
      <SetUpAgentDialog
        name={setUp}
        onClose={() => {
          setSetUp(null);
          load();
        }}
      />
    </div>
  );
}

