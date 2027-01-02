import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { effortLabel, type ModelChoice, type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { asGroups, choiceOf, loadModels, type ModelRow, modelState, type Retiring, retiringOf } from "../../../shared/session/model";
import { modelSetSettled, pickedLabel as pickedName } from "../../../shared/session/start";
import { takesOver, MODEL_WORDS } from "../../../shared/session/composer";
import { choiceOn, type Picked, pickRow, pickState, useModelPicks } from "../../../shared/session/picks";
import { accountChoices, maskEmails } from "../../../shared/accounts";
import type { Connections } from "../../../shared/words";
import { useAccounts } from "../accounts/api";
import type { PickerUsage } from "../accounts/usage-menu";
import { ModelPill } from "../components/composer/model-pill";
import { SwitchAgentDialog } from "../components/composer/switch-agent";
import { SwitchDivider } from "../components/thread/cards";
import { ChangeLine } from "../components/thread/line";
import { threadOf, useOnline, useResting } from "../daemon";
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

const modelPicks = pickState(threadOf);
const { picks } = modelPicks;

export { modelSetSettled };

export const useModelPick = (id: string) => useSyncExternalStore(picks.subscribe, picks.get).has(id);

/** The divider a model pick leaves, drawn at once where the user is until Rust's row with its op takes its place [D76, D124]. */
export function PendingModelLine({ id }: { id: string }) {
  const line = useSyncExternalStore(picks.subscribe, picks.get).get(id);
  const session = useSyncExternalStore(threadOf(id).subscribe, threadOf(id).get);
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
 * "Switch to {name}?" first; it takes over in the middle of the work, else with the next message [D90]. Offline it can't be opened.
 */
/** `locked`: shown, never changed, as a worker's in its own tab [D293]. */
export function useSessionModel(id: string, row: ModelRow | undefined, offline: boolean, locked = false): ReactNode {
  const [chooseAsked, setChooseAsked] = useState(0);
  const resting = useResting();
  useEffect(() => {
    if (resting) return;
    const ask = () => setChooseAsked((n) => n + 1);
    askModel.addEventListener("ask", ask);
    return () => askModel.removeEventListener("ask", ask);
  }, [resting]);
  const starting = useStart(id)?.asking === true;
  const [listError, setListError] = useState<string | null>(null);
  // Another login whose connections differ, asked about first [D225].
  const [asking, setAsking] = useState<Picked & { account: string; connections: Connections } | null>(null);
  // A login's look on its way: said, so a slow one isn't a lost click.
  const [checking, setChecking] = useState(false);
  const allAccounts = useAccounts().agents;
  const [error, setError] = useState<string | null>(null);
  const { scope, setListed, ownGroups, groups, otherAccounts, browse, shown, real, value, own, send, look, newer, loginOn, nameOf: loginName } =
    useModelPicks({ id, row, lists: modelLists, accounts: allAccounts, on: modelPicks, say: (cause) => setError(errorText(cause)) });
  const logins = own ? accountChoices(own) : [];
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

  // What the list says of the model it runs, for the rail; another of its models names the suggested one.
  const named = retiringOf(groups, shown);
  useEffect(() => {
    const was = retiring.get(id);
    if (was?.name === named?.name && was?.at === named?.at && was?.to === named?.to) return;
    if (named) retiring.set(id, named);
    else retiring.delete(id);
    told.dispatchEvent(new Event("change"));
  });

  const login = loginOn(row?.backend ?? "");
  const go = (to: Picked) => {
    // Any newer pick outdates a look still on its way, and an older pick's late word.
    newer();
    setChecking(false);
    setError(null);
    send(to, run);
  };
  /** A model; Rust keeps a login picked for its models [D226]. */
  const change = (choice: ModelChoice) => go({ op: newId(), choice, account: choice.provider !== row?.backend ? otherAccounts[choice.provider] : undefined });

  const disabled = offline || starting || ownGroups === null || locked;
  /** A login of the chat's agent, or of another provider. */
  const pickLogin = (provider: string, account: string) => {
    const choice = choiceOn(provider, real, row);
    if (!choice) return;
    setChecking(true);
    look({ op: newId(), choice, account }, run, {
      ask: (to) => (setChecking(false), setAsking(to)),
      go,
      failed: (cause) => (setChecking(false), setError(errorText(cause))),
    });
  };
  // The chat's own agent's logins, or another provider's logins when switching to it [D127, D133].
  const switchable = real !== null && logins.length > 1 && !locked;
  const usageFor = (provider: string): PickerUsage => {
    if (provider === row?.backend) {
      return { account: login, accounts: switchable ? { value: login, onPick: (account) => account !== undefined && account !== login && pickLogin(provider, account), disabled } : undefined };
    }
    const other = allAccounts?.find((each) => each.name === provider && each.accounts);
    const otherLogins = other ? accountChoices(other) : [];
    const active = loginOn(provider);
    if (otherLogins.length < 2 || locked) return { account: active };
    return {
      account: active,
      accounts: {
        value: active,
        disabled,
        onPick: (account) => {
          if (account === undefined) return;
          // Also the one shown already: until picked it's only where new work would start, which Rust may refuse.
          browse(provider, account);
          if (real?.provider === provider && account !== active) pickLogin(provider, account);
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
      {pickedLabel && row?.running ? <span className="truncate text-sm text-muted-foreground">{takesOver(pickedLabel)}</span> : null}
      <ModelPill groups={groups ?? []} value={value} currentProvider={row?.backend} onChange={change} onSetUp={setSetUp} disabled={disabled} asked={chooseAsked} usageFor={usageFor} login={row?.backend && row.account_label ? { provider: row.backend, name: logins.find((each) => each.value === login)?.label ?? maskEmails(row.account_label) } : undefined} />
      <SwitchAgentDialog
        to={asking && loginName(asking.account, asking.choice.provider)}
        connections={asking?.connections}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) go(asking);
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

