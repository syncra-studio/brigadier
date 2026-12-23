// The session's model pill and its sheet (ModelSheet.tsx), as the desktop's session/model.tsx and model-picker.tsx:
// the session's own agent's models, and the other agents set up on the Mac, whose model asks "Switch to X?" with Face
// ID first (switch-agent.tsx, rows.rs `set`); a worker's shown but fixed [D293].
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { asGroups, choiceOf, loadModels, loginOf, type ModelChoice, type ModelGroup, type ModelRow, modelScope, retiringOf, retiringWords, setArgs } from "../../../app/shared/session/model";
import { loginName as nameLogin, modelSetSettled, pickedLabel as pickedName, trackSet } from "../../../app/shared/session/start";
import { signed } from "../act/act";
import { Bolt } from "../../../app/ui/src/icons";
import { color, text } from "../theme";
import { cached, keep, readOrder } from "../cache";
import { macNow } from "../link";
import { Spinning } from "../Loader";
import { ProviderMark } from "./KindIcons";
import { ModelSheet } from "./ModelSheet";
import { filled, Pill } from "./Pill";
import type { Runner } from "../../../app/shared/session/run";
import { forMac, modelPicks, newId } from "./state";
import { afterTurn, effortLabel, MODEL_WORDS, switchAsk } from "../../../app/shared/session/composer";
import { Confirm } from "../act/Confirm";
import { accountChoices, accountId, effectiveAccount, maskEmails, type SwitchAgent } from "../../../app/shared/accounts";
import type { Connections } from "../../../app/shared/words";
import { refusal } from "../powers/powers";
import { store } from "../../../app/shared/store";
import { pickedLine } from "../../../app/shared/session/picks";

export { modelSetSettled };

/** Opens the open chat's model sheet: its /model, /effort and /fast [D54]. */
export const askModel = store(0);

/** A runner that fails on a refusal, as loadModels wants. */
const strict = (run: Runner) => (args: string[]) => run(args).then((reply) => (reply.ok ? reply : Promise.reject(refusal(reply))));

/** The cached list is ready before a model picker opens after sign-in. */
export function warmModels(pk: string) {
  const { run, models } = forMac(pk);
  const current = readOrder(pk, "models", false);
  void run(["models", "--older"]).then((reply) => {
    if (!reply.ok || !current()) return;
    const groups = asGroups(reply.groups);
    models.keep(groups);
    keep(pk, "models", groups);
  });
}

/**
 * The session's model: its pill for the footer; its notes for above the footer, as "Loading models…" and "‹Agent› after
 * this turn" while another agent waits for the turn's end [D98]; and its sheet, which the composer mounts outside its
 * glass and its one-line look, so a blur never unmounts it mid-show.
 */
export function useModelPill({ id, row, connected, open: opened = false }: { id: string; row: ModelRow | undefined; connected: boolean; /** Open at first (a sample screen). */ open?: boolean }) {
  const pk = macNow();
  const { models: lists, run } = forMac(pk);
  const scope = modelScope(id, row);
  const [listed, setListed] = useState<{ scope: string; groups: ModelGroup[] } | null>(null);
  const ownGroups = listed?.scope === scope ? listed.groups : null;
  // The composer's image and Auto checks read this chat's own list.
  if (ownGroups) lists.keep(ownGroups, scope);
  const groups = ownGroups ?? lists.last() ?? cached<ModelGroup[]>(pk, "models");
  const [pending, setPending] = useState<{ id: string; op: string; choice: ModelChoice; account?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(opened);
  // Another agent's model, waiting on its confirm, as the desktop asks.
  const [switching, setSwitching] = useState<{ op: string; choice: ModelChoice; account?: string; connections?: Connections } | null>(null);
  // The Mac's agents and their logins, read as the sheet opens [D226].
  const [accounts, setAccounts] = useState<SwitchAgent[] | null>(null);
  // Explicit account selected while browsing another provider before tapping one of its models.
  const [otherAccounts, setOtherAccounts] = useState<Record<string, string>>({});
  // A login's look on its way: said, so a slow one isn't a lost tap.
  const [checking, setChecking] = useState(false);
  // A chat just sent isn't the computer's yet: asked then, it refuses.
  const there = row !== undefined;
  useEffect(() => {
    if (!connected || !there) return;
    let live = true;
    void run(["models", "--session", id, "--older"]).then((reply) => {
      // Nobody asked for it, and a chat just started may not be there to ask about yet: its sheet reads it again.
      if (live && reply.ok) setListed({ scope, groups: asGroups(reply.groups) });
    });
    return () => { live = false; };
  }, [scope, connected, there]);
  // Settled once Rust's row has taken it (or if the component moved to another session).
  if (pending && (pending.id !== id || row?.setup_op === pending.op)) setPending(null);
  const shown = choiceOf(row);
  // No model Rust can name (one started on its CLI's default): the pill stays, its agent's, to choose one [plan D74].
  const real = pending?.choice ?? shown;
  const value = real ?? (row?.backend ? { provider: row.backend, model: "", effort: null } : null);
  // The chat's /model, /effort or /fast opens the sheet where it can open; registered before any return, as hooks must be.
  const opener = useRef<(() => void) | null>(null);
  // The newest pick's look; an older one's late reply is dropped.
  const looked = useRef(0);
  useEffect(() => {
    const off = askModel.subscribe(() => opener.current?.());
    return () => void off();
  }, []);
  opener.current = null;
  if (!value) return { pill: null, notes: null, sheet: null };
  const picked = row?.picked;

  const show = () => {
    setOpen(true);
    void run(["accounts", "--cached"]).then((reply) => (reply.error === "Not from the phone" ? run(["accounts"]) : reply)).then((reply) => reply.ok && setAccounts(reply.agents ?? []));
    loadModels(strict(run), id, {
      list: (list, fresh) => {
        if (fresh) setListed((now) => now?.scope === scope ? { scope, groups: list } : now);
      },
      failed: (cause) => setError(String(cause)),
    });
  };
  /** Another login of the chat's agent or another provider: what its connections change, then "Switch to X?" signed [D225, D226]. */
  const pickLogin = (provider: string, account: string, choice?: ModelChoice) => {
    const targetGroup = ownGroups?.find((each) => each.provider === provider);
    const firstModel = targetGroup?.models.find((each) => each.default && !each.legacy) ?? targetGroup?.models.find((each) => !each.legacy) ?? targetGroup?.models[0];
    const targetChoice = choice ?? (real?.provider === provider
      ? real
      : provider === row?.backend && row?.model
        ? { provider: row.backend, model: row.model, effort: row.effort ?? null, fast: row.fast === true }
        : firstModel
          ? { provider, model: firstModel.id, effort: firstModel.defaultEffort ?? null }
          : null);
    if (!targetChoice) return;
    if (provider !== row?.backend) setOtherAccounts((was) => ({ ...was, [provider]: account }));
    const op = newId();
    const mine = ++looked.current;
    // Its own login picked back only cancels the login picked: no "Switch to X?" for it.
    if (provider === row?.backend && accountId(own, account) === accountId(own, row?.account ?? "")) return (setChecking(false), go({ op, choice: targetChoice, account }));
    setChecking(true);
    void run(setArgs(id, targetChoice, op, account, true)).then((reply) => {
      if (mine !== looked.current) return;
      setChecking(false);
      if (reply.ok) setSwitching({ op, choice: reply.choice ?? targetChoice, account, connections: reply.connections });
      else setError(refusal(reply));
    });
  };
  /** Its line under the thread at once, as the desktop's [D76]. */
  const drawPick = (to: { op: string; choice: ModelChoice; account?: string }) => {
    const line = pickedLine({ groups, row, accounts, choice: to.choice, op: to.op, account: to.account, held: pending });
    if (line) modelPicks.pick(id, line);
  };
  /** Sends a pick at once: one on the chat's own agent as is, another agent or login signed with no prompt [D225]. */
  const go = (to: { op: string; choice: ModelChoice; account?: string }) => {
    drawPick(to);
    setPending({ ...to, id });
    setError(null);
    const args = setArgs(id, to.choice, to.op, to.account);
    const mac = pk;
    const mine = looked.current;
    void trackSet(id, () => (to.choice.provider === row?.backend && to.account === undefined ? run(args) : signed(args, undefined, mac))).then((reply) => {
      if (reply.ok) {
        modelPicks.settle(id, to.op);
        // Saved, but the running reply couldn't take it.
        if (reply.missed && mine === looked.current) setError(String(reply.missed));
        setTimeout(() => setPending((now) => (now?.op === to.op ? null : now)), 3000);
        return;
      }
      // Only this pick's refusal undoes it; a newer pick stands.
      setPending((now) => (now?.op === to.op ? null : now));
      if (modelPicks.picks.get().get(id)?.op === to.op) modelPicks.pick(id, null);
      setError(refusal(reply));
    });
  };
  const change = (choice: ModelChoice) => {
    looked.current++;
    setChecking(false);
    const op = newId();
    if (choice.provider === row?.backend) return go({ op, choice });
    // The agent already picked, only its model, effort or Fast changed: asked once, so not again.
    const was = pending?.choice.provider === choice.provider ? pending.account : picked?.backend === choice.provider ? (picked.account ?? undefined) : null;
    if (was !== null) return go({ op, choice, account: was ?? otherAccounts[choice.provider] });
    setOpen(false);
    setSwitching({ op, choice, account: otherAccounts[choice.provider] });
  };
  if (connected && ownGroups && !row?.worker) opener.current = show;
  const group = groups?.find((each) => each.provider === value.provider);
  const model = group?.models.find((each) => each.id === value.model);
  const own = accounts?.find((each) => each.name === row?.backend && each.accounts);
  const loginsOf = (provider: string) => {
    const agent = accounts?.find((each) => each.name === provider && each.accounts);
    const list = agent ? accountChoices(agent) : [];
    return list.length > 1 ? list : [];
  };
  const loginName = (account: string, provider?: string) => nameLogin(accounts, groups, row, account, provider);
  const modelName = model?.name ?? (value.model || group?.label || value.provider);
  const effort = value.effort ? effortLabel(value.effort) : model && model.efforts.length > 0 ? MODEL_WORDS.defaultEffort : null;
  const fast = value.fast === true && Boolean(model?.fast);
  const pickedLabel = pickedName(row, groups, loginName);
  const retiring = retiringOf(groups, shown);
  const notes = (
    <>
      {connected && !ownGroups && !error ? <Spinning words="Loading models…" /> : null}
      {error ? <Text style={st.error} numberOfLines={2}>{error}</Text> : null}
      {checking ? <Text style={st.muted} numberOfLines={1}>{MODEL_WORDS.checking}</Text> : null}
      {retiring ? <Text style={st.muted} numberOfLines={2}>{retiringWords(retiring)}</Text> : null}
      {pickedLabel && row?.running ? <Text style={st.muted} numberOfLines={1}>{afterTurn(pickedLabel)}</Text> : null}
    </>
  );
  const pill = (
    <Pill label={`Model: ${modelName}${fast ? ", Fast" : ""}${effort ? `, ${effort}` : ""}`} open={open} disabled={!connected || !ownGroups || Boolean(row?.worker)} onPress={show} style={filled}>
      <ProviderMark mark={group?.mark} />
      <Text style={st.pillText} numberOfLines={1}>{modelName}</Text>
      {fast ? <Bolt width={13} height={13} color={color.glyph5} /> : null}
      {effort ? <Text style={st.effort} numberOfLines={1}>{effort}</Text> : null}
    </Pill>
  );
  const sheet = (
    <>
      {open && ownGroups ? (
        <ModelSheet
          groups={ownGroups}
          value={value}
          accounts={accounts}
          logins={loginsOf}
          on={(provider) => {
            const agent = accounts?.find((each) => each.name === provider && each.accounts);
            if (provider === row?.backend) return pending?.account !== undefined && pending.choice.provider === provider ? accountId(agent, pending.account) : loginOf(row, own);
            if (pending?.account !== undefined && pending.choice.provider === provider) return accountId(agent, pending.account);
            if (picked?.backend === provider && picked.account != null) return accountId(agent, picked.account);
            return otherAccounts[provider] ?? (agent ? accountId(agent, effectiveAccount(agent) ?? "") : undefined);
          }}
          onLogin={pickLogin}
          onPick={change}
          onClose={() => setOpen(false)}
        />
      ) : null}
      {switching ? (
        <SwitchAsk
          id={id}
          mac={pk}
          to={switching}
          groups={groups}
          name={switching.account !== undefined ? loginName(switching.account, switching.choice.provider) : undefined}
          onDone={(reply) => {
            setSwitching(null);
            if (reply?.ok) {
              drawPick(switching);
              setPending({ ...switching, id });
              modelPicks.settle(id, switching.op);
              setTimeout(() => setPending((now) => (now?.op === switching.op ? null : now)), 3000);
            } else if (reply) setError(refusal(reply));
          }}
        />
      ) : null}
    </>
  );
  return { pill, notes, sheet };
}

/** "Switch to X?" as the desktop asks it, the agent and model named whole, then signed. */
/** `name`: another login's, whose connections that differ it names [D225]. */
function SwitchAsk({ id, mac, to, groups, name: login, onDone }: { id: string; mac: string; to: { op: string; choice: ModelChoice; account?: string; connections?: Connections }; groups: ModelGroup[] | null; name?: string; onDone: (reply: Record<string, any> | null) => void }) {
  const group = groups?.find((each) => each.provider === to.choice.provider);
  const name = login ?? group?.label ?? to.choice.provider;
  const model = group?.models.find((each) => each.id === to.choice.model)?.name ?? to.choice.model;
  const ask = switchAsk(name, false, to.connections);
  const effort = to.choice.effort ? `, ${effortLabel(to.choice.effort)}` : "";
  return <Confirm title={ask.title} body={ask.description} confirm={ask.confirm} shown={`${name} · ${model}${to.choice.fast ? ", Fast" : ""}${effort}`} args={setArgs(id, to.choice, to.op, to.account)} mac={mac} onDone={onDone} />;
}

// The pill's words 15 pt; the notes small.
const st = StyleSheet.create({
  pillText: { fontSize: 15, color: color.foreground, flexShrink: 1 },
  effort: { fontSize: 15, color: color.mutedForeground, flexShrink: 0 },
  muted: { ...text.sm, color: color.mutedForeground, flexShrink: 1 },
  error: { ...text.xs, color: color.destructive, flexShrink: 1 },
});
