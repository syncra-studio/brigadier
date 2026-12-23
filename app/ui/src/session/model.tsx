import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { effortLabel, type ModelChoice, type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { asGroups, choiceOf, loadModels, loginOf, type ModelRow, modelScope, modelState, type Retiring, retiringOf, setArgs } from "../../../shared/session/model";
import { loginName as nameLogin, modelSetSettled, pickedLabel as pickedName, trackSet } from "../../../shared/session/start";
import { afterTurn, MODEL_WORDS } from "../../../shared/session/composer";
import { pickedLine, pickRow, pickState } from "../../../shared/session/picks";
import { accountChoices, accountId, maskEmails, nowOn } from "../../../shared/accounts";
import type { Connections } from "../../../shared/words";
import { useAccounts } from "../accounts/api";
import type { PickerUsage } from "../accounts/usage-menu";
import { ModelPill } from "../components/composer/model-pill";
import { SwitchAgentDialog } from "../components/composer/switch-agent";
import { SwitchDivider } from "../components/thread/cards";
import { ChangeLine } from "../components/thread/line";
import { threadSource, useOnline } from "../daemon";
import { useStart } from "../home/start";
import { errorText, run } from "../onboarding/api";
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

const { picks, pick, settle } = pickState(() => threadSource);

export { modelSetSettled };

export const useModelPick = (id: string) => useSyncExternalStore(picks.subscribe, picks.get).has(id);

/** The divider a model pick leaves, drawn at once where the user is until Rust's row with its op takes its place [D76, D124]. */
export function PendingModelLine({ id }: { id: string }) {
  const line = useSyncExternalStore(picks.subscribe, picks.get).get(id);
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const item = pickRow(line, id, session);
  if (!item) return null;
  return (
    <div className="pt-2">
      {item.kind === "switch" ? <SwitchDivider change={item} logo={modelLists.last()?.find((group) => group.provider === line?.backend)?.mark} /> : item.kind === "line" && <ChangeLine item={item} />}
    </div>
  );
}

/** Opens a session's model picker: a notice's "Choose another model" (D487). */
export const askModel = new EventTarget();

/** The session's model, by name, and what its CLI says of its retiring, for the rail (D487); none when it says nothing. */
export type { Retiring };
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
  const [pending, setPending] = useState<{ id: string; op: string; choice: ModelChoice; account?: string } | null>(null);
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
  const daemon = useOnline();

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
  }, [scope, offline, daemon, starting]);
  // An agent or its models changed in Settings: listed again at once.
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

  // Settled once Rust's row has taken it (or if the component moved to another session).
  if (pending && (pending.id !== id || row?.setup_op === pending.op)) setPending(null);

  const picked = row?.picked;
  const shown = choiceOf(row);
  // No model Rust can name (one started on its CLI's default, which the CLI doesn't report): the pill stays, its agent's,
  // to choose one, never a guessed model [plan D74].
  const real = pending?.choice ?? shown;
  const value = real ?? (row?.backend ? { provider: row.backend, model: "", effort: null } : null);

  // What the list says of the model it runs, for the rail; another of its models names the suggested one.
  const named = retiringOf(groups, shown);
  useEffect(() => {
    const was = retiring.get(id);
    if (was?.name === named?.name && was?.at === named?.at && was?.to === named?.to) return;
    if (named) retiring.set(id, named);
    else retiring.delete(id);
    told.dispatchEvent(new Event("change"));
  });

  const login = pending?.account !== undefined && pending.choice.provider === row?.backend ? accountId(own, pending.account) : loginOf(row, own);
  const currentLogin = accountId(own, row?.account ?? "");
  const loginName = (account: string, provider?: string) => nameLogin(allAccounts, groups, row, account, provider);
  /** A model, or `account`, another login of the chat's agent or another provider; Rust keeps a login picked for its models [D226]. */
  const change = (choice: ModelChoice, account?: string) => {
    // Any newer pick outdates a look still on its way, and an older pick's late word.
    const mine = ++looked.current;
    setChecking(false);
    const chosenAccount = account ?? (choice.provider !== row?.backend ? otherAccounts[choice.provider] : undefined);
    const op = newId();
    setPending({ id, op, choice, account: chosenAccount });
    setError(null);
    const line = pickedLine({ groups, row, accounts: allAccounts, choice, op, account: chosenAccount, held: pending });
    if (line) pick(id, line);
    void trackSet(id, () => run(setArgs(id, choice, op, chosenAccount))).then((reply) => {
      settle(id, op);
      // Saved, but the running reply couldn't take it.
      if (reply.missed && mine === looked.current) setError(String(reply.missed));
      // If another device superseded this op before a row snapshot landed, reconcile to Rust's row.
      setTimeout(() => setPending((now) => (now?.op === op ? null : now)), 3000);
    }, (cause) => {
      // Only this pick's refusal undoes it; a newer pick stands.
      setPending((now) => (now?.op === op ? null : now));
      if (picks.get().get(id)?.op === op) pick(id, null);
      setError(errorText(cause));
    });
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
  const pickedLabel = pickedName(row, groups, loginName);
  return (
    <div className="flex min-w-0 items-center justify-end gap-1">
      {checking ? <span className="truncate text-sm text-muted-foreground">{MODEL_WORDS.checking}</span> : null}
      {pickedLabel && row?.running ? <span className="truncate text-sm text-muted-foreground">{afterTurn(pickedLabel)}</span> : null}
      <ModelPill groups={groups ?? []} value={value} currentProvider={row?.backend} onChange={(choice) => change(choice)} onSetUp={setSetUp} disabled={disabled} asked={chooseAsked} usageFor={usageFor} login={row?.backend && row.account_label ? { provider: row.backend, name: logins.find((each) => each.value === login)?.label ?? maskEmails(row.account_label) } : undefined} />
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

