// Settings › Providers, matching desktop's accounts/providers.tsx and agent-page.tsx: Auto-continue at limit fallback,
// installed agents (each opening Accounts, Installation, and Models), and agents not yet set up.
import { askText } from "../ask";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { activeLimits, activePlan, type Agent as AgentRow, type AtLimit, atLimit, atLimitArgs, inUseOf, OVERVIEW_ROWS, planName, primaryLimit, type SwitchAgent, standing, stateOf, SWITCH_ASKS, versionText } from "../../../app/shared/accounts";
import { store } from "../../../app/shared/store";
import { Reload } from "../../../app/ui/src/icons/review";
import { DialogButton } from "../Button";
import { ProviderMark } from "../compose/KindIcons";
import { cached as onDevice, keep as cache } from "../cache";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { computers } from "../mac/mac";
import { StateDot } from "../StateDot";
import { Live } from "../kit";
import { Skeleton } from "../Loader";
import { color, space } from "../theme";
import { Accounts } from "./Accounts";
import { Chevron, Choice, Page, Row, Section, shown, st, Toggle, UsageText, useChanges } from "./parts";
import { change, keepSettings, keptOf, onOff, readOrder, RECHECK_MS, settings } from "./state";
import { SetupBlock, setupArgs } from "./Setup";
import type { Go } from "./Settings";

type Read = { agents: AgentRow[] | null; accounts: SwitchAgent[]; atLimit: AtLimit; error: string | null };
const NONE: Read = { agents: null, accounts: [], atLimit: "wait", error: null };
const read = store<Read>(NONE);
/** Each computer's last read, on the device, so Providers opens on it at once and checks again in place [D87, D98]. */
const keep = (pk: string, next: Read) => {
  if (macNow() !== pk) return;
  cache(pk, "providers", { ...next, error: null });
  read.set(next);
};

/** Fallback's Switch shown at once, a read of the accounts asked before never putting it back, as `shown` [D98]. */
const showAtLimit = (value: AtLimit) => () => {
  const pk = macNow();
  readOrder(pk, "accounts")();
  return shown(pk, "atLimit", () => read.get().atLimit, (to) => read.set({ ...read.get(), atLimit: to }), value);
};
/** Agent `name`'s `field` shown at once, as `shown`. */
const showAgent = <K extends "enabled" | "models_off">(name: string, field: K, value: AgentRow[K]) => () => {
  const pk = macNow();
  readOrder(pk, "agents")();
  const agent = () => read.get().agents?.find((each) => each.name === name);
  return shown(pk, `agent:${name}:${field}`, () => agent()?.[field], (to) => read.set({ ...read.get(), agents: read.get().agents?.map((each) => (each.name === name ? { ...each, [field]: to } : each)) ?? null }), value);
};
/** The agents and accounts last read, as Settings' home shows how each stands [D122]. */
export const useProviders = () => useSyncExternalStore(read.subscribe, read.get);

/** As Settings opens, what the computer in front last said: nothing of one Mac is shown, or acted on, as another's. */
export function forget() {
  const kept = onDevice<Read & { switchAgents?: boolean }>(macNow(), "providers");
  read.set(kept ? { ...kept, atLimit: kept.atLimit ?? atLimit(kept.switchAgents) } : NONE);
  settings.set(keptOf(macNow()));
}

/** The agents and their accounts from the Mac: `agents` (saved checks first, or one agent's), and `accounts`. */
export function reload(run: ReturnType<typeof forMac>["run"], name?: string, cached = false, pk = macNow()) {
  if (macNow() !== pk) return;
  const agentsCurrent = readOrder(pk, "agents");
  const accountsCurrent = readOrder(pk, "accounts");
  keep(pk, { ...read.get(), error: null });
  void run(cached ? ["agents", "--cached"] : name ? ["agents", name] : ["agents"]).then((reply) => {
    if (!agentsCurrent()) return;
    if (!reply.ok || !Array.isArray(reply.agents)) return keep(pk, { ...read.get(), error: reply.message ?? reply.error ?? "Couldn't read your agents" });
    const fresh = reply.agents as AgentRow[];
    const had = read.get().agents ?? [];
    keep(pk, { ...read.get(), agents: name ? [...had.map((each) => fresh.find((one) => one.name === each.name) ?? each), ...fresh.filter((one) => !had.some((each) => each.name === one.name))] : fresh });
  });
  void run(cached ? ["accounts", "--cached"] : ["accounts"]).then((reply) => cached && reply.error === "Not from the phone" ? run(["accounts"]) : reply).then((reply) => {
    if (!accountsCurrent()) return;
    if (!reply.ok || !Array.isArray(reply.agents)) return keep(pk, { ...read.get(), error: reply.message ?? reply.error ?? "Couldn't read your accounts" });
    keep(pk, { ...read.get(), accounts: reply.agents, atLimit: atLimit(reply.switch_agents, reply.switch_accounts) });
  });
}

/** The Mac's agents, read when a page opens and again while a run of theirs goes. */
function useAgents(name?: string) {
  const pk = macNow();
  const { run } = forMac(pk);
  const now = useSyncExternalStore(read.subscribe, read.get);
  const stamp = useSyncExternalStore(computers.subscribe, computers.get)[pk]?.usage;
  const again = (cached = false) => {
    reload(run, name, cached, pk);
    if (keptOf(pk)) return;
    const keepReply = keepSettings(pk);
    void run(["settings"]).then((reply) => keepReply(reply) && !reply.ok && keep(pk, { ...read.get(), error: reply.message ?? reply.error }));
  };
  const kept = stamp !== undefined;
  useEffect(() => again(kept), [name, pk]);
  useEffect(() => {
    if (kept) return reload(run, name, true, pk);
    const every = setInterval(() => reload(run, name, false, pk), 5 * 60_000);
    return () => clearInterval(every);
  }, [stamp, name, pk]);
  const running = (now.agents ?? []).some((each) => each.setup?.running) || now.accounts.some((each) => each.accounts?.list.some((account) => account.sign_in?.running));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => reload(run, name, false, pk), RECHECK_MS);
    return () => clearInterval(timer);
  }, [running, name, pk]);
  return { ...now, reload: () => again() };
}

const isMissing = (agent: AgentRow) => {
  const stNow = stateOf(agent);
  return stNow === "install" || (stNow === "running" && !agent.path);
};

const CONTINUE_SCOPE = [
  { value: "accounts" as const, label: "Same agent", hint: "Use another signed-in account for the same agent." },
  { value: "switch" as const, label: "Any agent", hint: "Try other accounts first, then move to the next agent in Routing." },
];

export function Providers({ go }: { go: Go }) {
  const { agents, accounts, atLimit: value, error, reload: again } = useAgents();
  const now = useSyncExternalStore(settings.subscribe, settings.get);
  const changes = useChanges();
  const { ask, failed, sheet } = changes;
  const list = agents ?? [];
  const setUp = list.filter((each) => !isMissing(each));
  const notSetUp = list.filter(isMissing);
  const signedInAgent = (each: AgentRow) => {
    const mine = accounts.find((a) => a.name === each.name);
    if (mine?.accounts) return mine.accounts.list.some((acc) => acc.check.signed_in === true && acc.check.kept_apart !== false);
    return each.signed_in === true || (each.logins?.length ?? 0) > 0;
  };
  const others = (name?: string) => setUp.filter((each) => each.name !== name && each.enabled && signedInAgent(each)).map((each) => each.label);
  const autoContinue = value !== "wait";
  const nowMs = Date.now();
  return (
    <Page title="Providers" line="The coding agents Brigadier runs, the accounts you use with them, and which models do what." hero={list.length ? { art: <View style={look.marks}>{list.map((each) => <View key={each.name} style={isMissing(each) && { opacity: 0.35 }}><ProviderMark mark={each.mark} size={40} /></View>)}</View> } : {}} actions={<DialogButton title="Check again" Icon={Reload} variant="soft" size="sm" onPress={again} />}>
      {error ? <Row label={error}><DialogButton title="Try again" variant="soft" size="sm" onPress={again} /></Row> : null}
      <Section title="Fallback">
        {!now ? <Checking /> : (
          <>
            <Row
              label="Auto-continue at limit"
              line={autoContinue ? "Keep working automatically when an account runs out." : "Pause and wait for the limit to reset."}
              error={failed.agents}
            >
              <Toggle
                label="Auto-continue at limit"
                on={autoContinue}
                onChange={(on) => {
                  const next: AtLimit = on ? "accounts" : "wait";
                  ask("agents", change("Auto-continue at limit", onOff(on), atLimitArgs(next)), again, showAtLimit(next));
                }}
              />
            </Row>
            {autoContinue ? (
              <Row
                label="Continue using"
                line={value === "switch" ? "Try other accounts first, then move to the next agent in Routing." : "Use another signed-in account for the same agent."}
              >
                <Choice
                  label="Continue using"
                  value={value === "switch" ? "switch" : "accounts"}
                  options={CONTINUE_SCOPE}
                  onChange={(next) => {
                    if (next === "switch") return ask("agents", { title: SWITCH_ASKS.agentsTitle, body: SWITCH_ASKS.agents(others()), shown: "Continue using: Any agent", args: atLimitArgs("switch"), confirm: "Turn on" }, again);
                    ask("agents", change("Continue using", "Same agent", atLimitArgs("accounts")), again, showAtLimit("accounts"));
                  }}
                />
              </Row>
            ) : null}
          </>
        )}
      </Section>
      <Section title="Agents">
        {agents === null ? <Checking /> : setUp.length === 0 ? <Row label="No agent is installed yet." /> : null}
        {setUp.map((agent) => {
          const mine = accounts.find((each) => each.name === agent.name);
          const { tone, line } = standing(agent, mine);
          const inUse = inUseOf(mine);
          const plan = activePlan(agent, mine);
          const rawUsage = inUse?.check.signed_in ? inUse.check.usage : mine?.usage;
          const limit = primaryLimit(activeLimits(rawUsage, nowMs), nowMs);
          const atCap = Boolean(inUse?.limited_until && nowMs < inUse.limited_until);
          const summary = [line, plan ? `${planName(plan)} plan` : null, atCap ? "At limit" : null].filter(Boolean).join(" · ");
          return (
            <Pressable key={agent.name} accessibilityRole="button" accessibilityLabel={`${agent.label}, ${summary}`} onPress={() => go({ page: "agent", name: agent.name })} style={({ pressed }) => pressed && st.pressed}>
              <Row
                label={agent.label}
                icon={<View style={[st.tile, { backgroundColor: color.fill }]}><ProviderMark mark={agent.mark} size={18} /></View>}
                error={failed[agent.name]}
                below={
                  <>
                    <View style={look.line}>
                      <StateDot tone={agent.enabled ? tone : "off"} />
                      <Text style={[st.rowLine, { flex: 1 }]}>{summary}</Text>
                    </View>
                    {agent.enabled && limit ? <UsageText limit={limit} suffix=" · in use" /> : null}
                  </>
                }
              >
                <Chevron />
              </Row>
            </Pressable>
          );
        })}
      </Section>
      {notSetUp.length > 0 && (
        <Section title="Not set up" aside={OVERVIEW_ROWS.notSetUp}>
          {notSetUp.map((agent) => (
            <Row key={agent.name} label={agent.label} line="Not installed" below={<SetupBlock agent={agent} run={agent.setup} changes={changes} onChanged={again} />}>
              <DialogButton title="Set up" variant="soft" size="sm" disabled={!agent.install || agent.setup?.running} onPress={() => ask(`setup:${agent.name}`, { title: `Install ${agent.label} on your computer?`, body: `Its own installer runs on your computer.`, shown: agent.label, args: setupArgs(agent.name, "install") }, again)} />
            </Row>
          ))}
        </Section>
      )}
      {sheet}
    </Page>
  );
}

/** An agent's page: Enabled, Accounts, Installation, then Models (with collapsible Older models). */
export function Agent({ name }: { name: string }) {
  const { agents, accounts, error, reload: again } = useAgents(name);
  const changes = useChanges();
  const { ask, failed, sheet } = changes;
  const [showOlder, setShowOlder] = useState(false);
  const agent = agents?.find((each) => each.name === name);
  if (!agent) return <Page title={name} line={error ?? undefined}>{error ? <DialogButton title="Try again" variant="soft" size="sm" onPress={again} /> : <Skeleton words="Checking your computer…" />}</Page>;
  const mine = accounts.find((each) => each.name === name);
  const { tone, line } = standing(agent, mine, true);
  const run = agent.setup;
  const state = stateOf(agent);
  const action: { title: string; does: "install" | "update" } | null =
    state === "install" ? { title: "Install", does: "install" } : agent.update && agent.outdated ? { title: "Update", does: "update" } : null;
  const freshness = agent.outdated && agent.latest ? `v${agent.latest} is out` : agent.latest ? "up to date" : null;
  const version = !agent.path ? "Not installed" : [versionText(agent), freshness].filter(Boolean).join(" · ");
  const begin = (does: "install" | "sign-in" | "update", title: string) =>
    ask(`setup:${name}`, { title: `${title} on your computer?`, body: does === "sign-in" ? `${agent.label}'s sign-in opens on your computer; where it gives a code, it shows here.` : `${agent.label}'s own ${does === "install" ? "installer" : "updater"} runs on your computer.`, shown: agent.label, args: setupArgs(name, does) }, again);
  const changePath = () =>
    askText(`Run ${agent.label} from another program`, agent.path ?? "", { message: "Its full path on your computer." }).then((path) => {
      if (path === null) return;
      if (path?.trim()) ask("path", { title: `Run ${agent.label} from this program?`, body: `Your computer runs it with --version to check it is ${agent.label}, then for every ${agent.label} session.`, shown: path.trim(), args: ["settings", "agent-path", name, path.trim()] }, again);
    });
  const allModels = agent.models ?? [];
  const models = [...allModels.filter((each) => !each.legacy)].sort((a, b) => Number(Boolean(b.default)) - Number(Boolean(a.default)));
  const older = allModels.filter((each) => each.legacy);
  const enabledCount = models.filter((each) => !agent.models_off.includes(each.id)).length;
  const modelsAside = [`${enabledCount} of ${models.length} on`, older.length ? `${older.length} older` : null].filter(Boolean).join(" · ");
  const modelRow = (model: NonNullable<AgentRow["models"]>[number]) => {
    const tags = [model.default ? "Default" : null, model.local ? "Local" : null, model.fast ? "Fast" : null, model.retiring ? "Retiring" : null].filter(Boolean);
    const sub = [model.id, ...tags].join(" · ");
    return (
      <Row key={model.id} label={model.name ?? model.id} line={sub} error={failed[`model:${model.id}`]}>
        <Toggle label={model.name ?? model.id} on={!agent.models_off.includes(model.id)} onChange={(on) => ask(`model:${model.id}`, change(`${agent.label} model ${model.name ?? model.id}`, onOff(on), ["settings", "model", name, model.id, on ? "on" : "off"]), again, showAgent(name, "models_off", on ? agent.models_off.filter((each) => each !== model.id) : [...agent.models_off, model.id]))} />
      </Row>
    );
  };
  return (
    <Page title={agent.label} line={error ?? undefined} hero={{ art: <ProviderMark mark={agent.mark} size={56} />, title: agent.label, live: <Live center tone={tone} words={line} /> }} actions={<DialogButton title="Check again" Icon={Reload} variant="soft" size="sm" onPress={again} />}>
      <Section>
        <Row label="Enabled" error={failed.enabled} below={<View style={look.line}><ProviderMark mark={agent.mark} /><StateDot tone={tone} /><Text style={st.rowLine}>{agent.label}</Text></View>}>
          <Toggle label={`Use ${agent.label}`} on={agent.enabled} onChange={(on) => ask("enabled", change(`Use ${agent.label}`, onOff(on), ["settings", "agent", name, on ? "on" : "off"]), again, showAgent(name, "enabled", on))} />
        </Row>
      </Section>
      <Accounts agent={agent} mine={mine} changes={changes} onChanged={again} onSignIn={() => begin("sign-in", agent.sign_in ?? "Sign in")} />
      <Section title="Installation">
        <Row label={agent.label} line={version} below={run && run.action !== "sign-in" ? <SetupBlock agent={agent} run={run} changes={changes} onChanged={again} onRetry={() => begin(run.action, "Try again")} /> : null}>
          {action && !run?.running ? <DialogButton title={action.title} variant="soft" size="sm" onPress={() => begin(action.does, action.title)} /> : null}
        </Row>
        {agent.path ? (
          <Row label="Location" error={failed.path} below={<Text selectable style={st.mono}>{agent.path}</Text>}>
            <DialogButton title="Change" variant="soft" size="sm" onPress={changePath} />
          </Row>
        ) : null}
      </Section>
      {agent.enabled && (models.length > 0 || older.length > 0) && (
        <Section title="Models" aside={modelsAside}>
          {models.map(modelRow)}
          {older.length > 0 ? (
            <Pressable accessibilityRole="button" onPress={() => setShowOlder((was) => !was)} style={({ pressed }) => pressed && st.pressed}>
              <Row label={`Older models · ${older.length}`} line={showOlder ? "Tap to hide" : "Tap to show"} />
            </Pressable>
          ) : null}
          {showOlder ? older.map(modelRow) : null}
        </Section>
      )}
      {sheet}
    </Page>
  );
}

/** A first read still on its way: soft bars, not an empty page [B10]. */
const Checking = () => <Skeleton rows={1} words="Checking your computer…" />;

const look = { line: { flexDirection: "row", alignItems: "center", gap: space(2) }, marks: { flexDirection: "row", gap: space(5) } } as const;
