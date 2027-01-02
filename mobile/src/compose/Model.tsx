// The session's model pill and its sheet (ModelSheet.tsx), as the desktop's session/model.tsx and model-picker.tsx:
// the session's own agent's models, and the other agents set up on the Mac, whose model asks "Switch to X?" with Face
// ID first (switch-agent.tsx, rows.rs `set`); a worker's shown but fixed [D293].
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { asGroups, loadModels, type ModelChoice, type ModelGroup, type ModelRow, retiringOf, retiringWords } from "../../../app/shared/session/model";
import { signed } from "../act/act";
import { Bolt } from "../../../app/ui/src/icons";
import { color } from "../theme";
import { cached, keep, readOrder } from "../cache";
import { macNow } from "../link";
import { ProviderMark } from "./KindIcons";
import { ModelSheet } from "./ModelSheet";
import { filled, Pill } from "./Pill";
import type { Runner } from "../../../app/shared/session/run";
import { forMac, modelPicks, newId, sayProblem } from "./state";
import { effortLabel, MODEL_WORDS, switchAsk } from "../../../app/shared/session/composer";
import { Confirm } from "../act/Confirm";
import { accountChoices, maskEmails, type SwitchAgent } from "../../../app/shared/accounts";
import type { Connections } from "../../../app/shared/words";
import { refusal } from "../powers/powers";
import { store } from "../../../app/shared/store";
import { asksSwitch, choiceOn, type Picked, useModelPicks } from "../../../app/shared/session/picks";

/** Opens the open chat's model sheet: its /model, /effort and /fast [D54]. */
export const askModel = store(0);

/** A runner that fails on a refusal, as loadModels and useModelPicks want. */
const strict = (run: Runner): Runner => (args) => run(args).then((reply) => (reply.ok ? reply : Promise.reject(refusal(reply))));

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

/** The composer mounts the sheet outside its glass so a blur never unmounts it mid-show. */
export function useModelPill({ id, row, connected, open: opened = false }: { id: string; row: ModelRow | undefined; connected: boolean; /** Open at first (a sample screen). */ open?: boolean }) {
  const pk = macNow();
  const { models: lists, run } = forMac(pk);
  const [open, setOpen] = useState(opened);
  // Another agent's model, waiting on its confirm, as the desktop asks.
  const [switching, setSwitching] = useState<Picked & { connections?: Connections } | null>(null);
  // The Mac's agents and their logins, read as the sheet opens [D226].
  const [accounts, setAccounts] = useState<SwitchAgent[] | null>(null);
  const say = (cause: unknown) => sayProblem(String(cause));
  const { scope, setListed, ownGroups, groups, pending, otherAccounts, browse, shown, real, value, send, look, newer, loginOn, nameOf: loginName } =
    useModelPicks({ id, row, lists, last: () => cached<ModelGroup[]>(pk, "models"), accounts, on: modelPicks, say });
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
  // The chat's /model, /effort or /fast opens the sheet where it can open; registered before any return, as hooks must be.
  const opener = useRef<(() => void) | null>(null);
  useEffect(() => {
    const off = askModel.subscribe(() => opener.current?.());
    return () => void off();
  }, []);
  opener.current = null;
  if (!value) return { pill: null, sheet: null };
  const picked = row?.picked;

  const show = () => {
    setOpen(true);
    void run(["accounts", "--cached"]).then((reply) => (reply.error === "Not from the phone" ? run(["accounts"]) : reply)).then((reply) => reply.ok && setAccounts(reply.agents ?? []));
    loadModels(strict(run), id, {
      list: (list, fresh) => {
        if (fresh) setListed((now) => now?.scope === scope ? { scope, groups: list } : now);
      },
      failed: say,
    });
  };
  /** Another login of the chat's agent or another provider: "Switch to X?" first where the desktop asks it (`asksSwitch`) [D225, D226]. */
  const pickLogin = (provider: string, account: string, choice?: ModelChoice) => {
    const targetGroup = ownGroups?.find((each) => each.provider === provider);
    const firstModel = targetGroup?.models.find((each) => each.default && !each.legacy) ?? targetGroup?.models.find((each) => !each.legacy) ?? targetGroup?.models[0];
    const targetChoice = choice ?? choiceOn(provider, real, row)
      ?? (firstModel ? { provider, model: firstModel.id, effort: firstModel.defaultEffort ?? null } : null);
    if (!targetChoice) return;
    if (provider !== row?.backend) browse(provider, account);
    look({ op: newId(), choice: targetChoice, account }, strict(run), { ask: setSwitching, go, failed: say });
  };
  /** Sends a pick at once: one on the chat's own agent as is, another agent or login signed with no prompt [D225]. */
  const go = (to: Picked) => send(to, strict((args) => (to.choice.provider === row?.backend && to.account === undefined ? run(args) : signed(args, undefined, pk))));
  const change = (choice: ModelChoice) => {
    newer();
    const op = newId();
    if (choice.provider === row?.backend) return go({ op, choice });
    // The agent already picked, only its model, effort or Fast changed: asked once, so not again.
    const was = pending?.choice.provider === choice.provider ? pending.account : picked?.backend === choice.provider ? picked.account : null;
    const to = { op, choice, account: was ?? otherAccounts[choice.provider] };
    if (!asksSwitch(choice.provider, row?.backend, real?.provider)) return go(to);
    setOpen(false);
    setSwitching(to);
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
  const modelName = model?.name ?? (value.model || group?.label || value.provider);
  const effort = value.effort ? effortLabel(value.effort) : model && model.efforts.length > 0 ? MODEL_WORDS.defaultEffort : null;
  const fast = value.fast === true && Boolean(model?.fast);
  const retiring = retiringOf(groups, shown);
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
          description={retiring && retiringWords(retiring)}
          value={value}
          accounts={accounts}
          logins={loginsOf}
          on={loginOn}
          onLogin={pickLogin}
          onPick={change}
          onClose={() => setOpen(false)}
        />
      ) : null}
      {switching ? (
        <SwitchAsk
          to={switching}
          groups={groups}
          name={switching.account !== undefined ? loginName(switching.account, switching.choice.provider) : undefined}
          onDone={(reply) => {
            setSwitching(null);
            if (reply?.ok) go(switching);
          }}
        />
      ) : null}
    </>
  );
  return { pill, sheet };
}

/** "Switch to X?" as the desktop asks it, the agent and model named whole; confirmed, the pick goes as any other. */
/** `name`: another login's, whose connections that differ it names [D225]. */
function SwitchAsk({ to, groups, name: login, onDone }: { to: { op: string; choice: ModelChoice; account?: string; connections?: Connections }; groups: ModelGroup[] | null; name?: string; onDone: (reply: Record<string, any> | null) => void }) {
  const group = groups?.find((each) => each.provider === to.choice.provider);
  const name = login ?? group?.label ?? to.choice.provider;
  const model = group?.models.find((each) => each.id === to.choice.model)?.name ?? to.choice.model;
  const ask = switchAsk(name, false, to.connections);
  const effort = to.choice.effort ? `, ${effortLabel(to.choice.effort)}` : "";
  return <Confirm title={ask.title} body={ask.description} confirm={ask.confirm} shown={`${name} · ${model}${to.choice.fast ? ", Fast" : ""}${effort}`} onDone={onDone} />;
}

// The pill's words 15 pt.
const st = StyleSheet.create({
  pillText: { fontSize: 15, color: color.foreground, flexShrink: 1 },
  effort: { fontSize: 15, color: color.mutedForeground, flexShrink: 0 },
});
